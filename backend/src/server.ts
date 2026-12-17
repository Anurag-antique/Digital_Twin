import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { createDatabase } from './db/schema.ts';
import { seedDatabase } from './db/seed.ts';
import { DigitalTwinEngine } from './engines/digitalTwinEngine.ts';
import { createApiRouter } from './routes/api.ts';
import { verifySessionToken } from './auth/crypto.ts';
import { parseCookies, SESSION_COOKIE_NAME } from './auth/middleware.ts';

function getAllowedOrigins(): Set<string> {
  const configured = process.env.CORS_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173';
  const list = configured
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return new Set(list);
}

export async function createAppServer(options?: { dbPath?: string }) {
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
        'Content-Type,Authorization,X-Requested-With,x-maintenance-key'
      );
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const db = createDatabase(options?.dbPath);
  seedDatabase(db);

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws/digital-twin' });

  const authenticatedSockets = new Set<WebSocket>();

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
      const token = queryToken || cookies[SESSION_COOKIE_NAME];
      const payload = token ? verifySessionToken(token) : null;

      if (!payload) {
        ws.close(4001, 'Authentication required');
        return;
      }

      const orgRow = db
        .prepare(`SELECT verification_status FROM organizations WHERE id = ?`)
        .get(payload.orgId) as { verification_status: string } | undefined;
      if (!orgRow || orgRow.verification_status !== 'verified') {
        ws.close(4003, 'Organization not verified');
        return;
      }

      authenticatedSockets.add(ws);
      ws.send(
        JSON.stringify({
          type: 'twin:connected',
          organizationId: payload.orgId,
          timestamp: new Date().toISOString(),
        })
      );

      ws.on('close', () => {
        authenticatedSockets.delete(ws);
      });
    } catch {
      ws.close(4000, 'Connection error');
    }
  });

  const twinEngine = new DigitalTwinEngine(db, (event) => {
    const serialized = JSON.stringify(event);
    for (const client of authenticatedSockets) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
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

  app.use('/api', createApiRouter(db, twinEngine));

  return { app, server, db, twinEngine };
}

const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.js'));

if (isDirectRun) {
  const port = Number(process.env.PORT || 3000);
  createAppServer()
    .then(({ server }) => {
      server.listen(port, '0.0.0.0', () => {
        console.log(`Healthcare Supply Chain Digital Twin Backend API running on http://0.0.0.0:${port}`);
      });
    })
    .catch((err) => {
      console.error('Failed to start backend server:', err);
      process.exit(1);
    });
}
