import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { createDatabase } from './db/schema.ts';
import { initializeOfficialDatabase } from './db/seed.ts';
import {
  createEnvironmentEngines,
  DemoSessionManager,
  EnvironmentContext,
} from './db/demoSessionManager.ts';
import { createApiRouter } from './routes/api.ts';
import { verifySessionToken } from './auth/crypto.ts';
import { OFFICIAL_COOKIE_NAME, parseCookies } from './auth/middleware.ts';
import type { GeocodingService } from './services/geocoding.ts';

function getAllowedOrigins(): Set<string> {
  const configured = process.env.CORS_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173';
  const list = configured
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return new Set(list);
}

export async function createAppServer(options?: {
  dbPath?: string;
  demoOptions?: { ttlMs?: number; maxSessions?: number; cleanupIntervalMs?: number };
  services?: { geocodingService?: GeocodingService };
}) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '5mb' }));

  const allowedOrigins = getAllowedOrigins();

  // Strict allowlist CORS middleware (no wildcard '*' on authenticated endpoints)
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (typeof origin === 'string' && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type,Authorization,X-Requested-With,X-HSC-Env,x-maintenance-key'
      );
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const db = createDatabase(options?.dbPath);
  initializeOfficialDatabase(db);

  const demoManager = new DemoSessionManager(options?.demoOptions);
  const officialSockets = new Set<WebSocket>();

  const officialEngines = createEnvironmentEngines(
    db,
    (event) => {
      const serialized = JSON.stringify(event);
      for (const client of officialSockets) {
        if (client.readyState === WebSocket.OPEN) {
          client.send(serialized);
        }
      }
    },
    true
  );

  const officialCtx: EnvironmentContext = {
    env: 'official',
    db,
    ...officialEngines,
  };

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws/digital-twin' });

  wss.on('connection', (ws, req) => {
    try {
      const origin = req.headers.origin;
      const host = req.headers.host;
      if (typeof origin === 'string') {
        const sameHost =
          typeof host === 'string' && (origin === `http://${host}` || origin === `https://${host}`);
        if (!sameHost && !allowedOrigins.has(origin)) {
          ws.close(4003, 'Origin not allowed');
          return;
        }
      }

      const url = new URL(req.url || '/', 'http://localhost');
      const queryToken = url.searchParams.get('token');
      const cookies = parseCookies(req.headers.cookie);
      const token = queryToken || cookies[OFFICIAL_COOKIE_NAME];
      const payload = token ? verifySessionToken(token) : null;

      if (!payload) {
        ws.close(4001, 'Authentication required');
        return;
      }

      if (payload.env === 'demo') {
        if (!payload.demoSessionId) {
          ws.close(4001, 'Invalid demo session');
          return;
        }
        const demoSession = demoManager.getSession(payload.demoSessionId);
        if (!demoSession) {
          ws.close(4001, 'Demo session expired or invalidated');
          return;
        }

        const row = demoSession.db
          .prepare(`
            SELECT u.is_active, o.verification_status, o.is_synthetic
            FROM users u
            JOIN organizations o ON o.id = u.organization_id
            WHERE u.id = ? AND o.id = ?
          `)
          .get(payload.userId, payload.orgId) as
          | { is_active: number; verification_status: string; is_synthetic: number }
          | undefined;

        if (!row || row.is_active !== 1 || row.verification_status !== 'verified' || row.is_synthetic !== 1) {
          ws.close(4003, 'Demo organization not authorized');
          return;
        }

        demoSession.sockets.add(ws);
        ws.send(
          JSON.stringify({
            type: 'twin:connected',
            env: 'demo',
            demoSessionId: demoSession.sessionId,
            organizationId: payload.orgId,
            timestamp: new Date().toISOString(),
          })
        );

        ws.on('close', () => {
          demoSession.sockets.delete(ws);
        });
        return;
      }

      // Official WebSocket connection
      const orgRow = db
        .prepare(`
          SELECT u.is_active, o.verification_status, o.is_synthetic
          FROM users u
          JOIN organizations o ON o.id = u.organization_id
          WHERE u.id = ? AND o.id = ?
        `)
        .get(payload.userId, payload.orgId) as
        | { is_active: number; verification_status: string; is_synthetic: number }
        | undefined;

      if (!orgRow || orgRow.is_active !== 1 || orgRow.verification_status !== 'verified' || orgRow.is_synthetic === 1) {
        ws.close(4003, 'Organization not verified or unauthorized');
        return;
      }

      officialSockets.add(ws);
      ws.send(
        JSON.stringify({
          type: 'twin:connected',
          env: 'official',
          organizationId: payload.orgId,
          timestamp: new Date().toISOString(),
        })
      );

      ws.on('close', () => {
        officialSockets.delete(ws);
      });
    } catch {
      ws.close(4000, 'Connection error');
    }
  });

  app.get('/', (_req: Request, res: Response) => {
    res.json({
      service: 'Healthcare Supply Chain Digital Twin API',
      status: 'ok',
      apiBase: '/api',
      wsPath: '/ws/digital-twin',
    });
  });

  app.use('/api', createApiRouter(officialCtx, demoManager, options?.services));

  return {
    app,
    server,
    db,
    twinEngine: officialEngines.twinEngine,
    demoManager,
    close: () => {
      demoManager.destroyAll();
      db.close();
    },
  };
}

const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.js'));

if (isDirectRun) {
  const port = Number(process.env.PORT || 3000);
  createAppServer()
    .then(({ server, close }) => {
      server.listen(port, '0.0.0.0', () => {
        console.log(`Healthcare Supply Chain Digital Twin Backend API running on http://0.0.0.0:${port}`);
      });

      let shuttingDown = false;
      const shutdown = (signal: string) => {
        if (shuttingDown) return;
        shuttingDown = true;
        console.log(`Received ${signal}; closing HTTP/WebSocket server and SQLite database...`);
        const forceTimer = setTimeout(() => process.exit(1), 10_000);
        if (typeof forceTimer.unref === 'function') forceTimer.unref();
        server.close(() => {
          close();
          process.exit(0);
        });
      };

      process.on('SIGTERM', () => shutdown('SIGTERM'));
      process.on('SIGINT', () => shutdown('SIGINT'));
    })
    .catch((err) => {
      console.error('Failed to start backend server:', err);
      process.exit(1);
    });
}
