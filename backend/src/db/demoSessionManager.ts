import crypto from 'crypto';
import { WebSocket } from 'ws';
import { createDatabase, DbInstance } from './schema.ts';
import { seedDemoDatabase } from './seed.ts';
import { DigitalTwinEngine } from '../engines/digitalTwinEngine.ts';
import { ForecastingEngine } from '../engines/forecastingEngine.ts';
import { MatchingEngine } from '../engines/matchingEngine.ts';
import { ProcurementEngine } from '../engines/procurementEngine.ts';
import { LogisticsEngine } from '../engines/logisticsEngine.ts';

export interface EnvironmentContext {
  env: 'official' | 'demo';
  demoSessionId?: string;
  db: DbInstance;
  twinEngine: DigitalTwinEngine;
  forecastingEngine: ForecastingEngine;
  matchingEngine: MatchingEngine;
  procurementEngine: ProcurementEngine;
  logisticsEngine: LogisticsEngine;
}

export interface DemoSession extends EnvironmentContext {
  env: 'demo';
  sessionId: string;
  demoSessionId: string;
  createdAt: number;
  lastAccessedAt: number;
  expiresAt: number;
  sockets: Set<WebSocket>;
}

export function createEnvironmentEngines(
  db: DbInstance,
  broadcaster: (event: Parameters<NonNullable<ConstructorParameters<typeof DigitalTwinEngine>[1]>>[0]) => void,
  excludeSynthetic: boolean
) {
  const twinEngine = new DigitalTwinEngine(db, broadcaster, excludeSynthetic);
  const forecastingEngine = new ForecastingEngine(db, twinEngine);
  const matchingEngine = new MatchingEngine(db, excludeSynthetic);
  const procurementEngine = new ProcurementEngine(db, matchingEngine);
  const logisticsEngine = new LogisticsEngine(db, twinEngine);
  return {
    twinEngine,
    forecastingEngine,
    matchingEngine,
    procurementEngine,
    logisticsEngine,
  };
}

export class DemoSessionManager {
  private sessions = new Map<string, DemoSession>();
  private ttlMs: number;
  private maxSessions: number;
  private cleanupTimer: ReturnType<typeof setInterval>;

  constructor(options?: { ttlMs?: number; maxSessions?: number; cleanupIntervalMs?: number }) {
    this.ttlMs = options?.ttlMs ?? 2 * 60 * 60 * 1000; // 2 hours default
    this.maxSessions = options?.maxSessions ?? 100;
    const cleanupIntervalMs = options?.cleanupIntervalMs ?? 60_000;

    this.cleanupTimer = setInterval(() => {
      this.cleanupExpired();
    }, cleanupIntervalMs);
    if (typeof this.cleanupTimer.unref === 'function') {
      this.cleanupTimer.unref();
    }
  }

  public createSession(): DemoSession {
    this.cleanupExpired();

    if (this.sessions.size >= this.maxSessions) {
      // Evict the oldest least-recently-accessed session to prevent unbounded memory growth
      let oldestId: string | null = null;
      let oldestAccess = Infinity;
      for (const [id, sess] of this.sessions.entries()) {
        if (sess.lastAccessedAt < oldestAccess) {
          oldestAccess = sess.lastAccessedAt;
          oldestId = id;
        }
      }
      if (oldestId) {
        this.destroySession(oldestId);
      }
    }

    const sessionId = crypto.randomUUID();
    const db = createDatabase(':memory:');
    seedDemoDatabase(db);

    const sockets = new Set<WebSocket>();
    const engines = createEnvironmentEngines(
      db,
      (event) => {
        const serialized = JSON.stringify(event);
        for (const client of sockets) {
          if (client.readyState === WebSocket.OPEN) {
            client.send(serialized);
          }
        }
      },
      false
    );

    const now = Date.now();
    const session: DemoSession = {
      env: 'demo',
      sessionId,
      demoSessionId: sessionId,
      db,
      ...engines,
      createdAt: now,
      lastAccessedAt: now,
      expiresAt: now + this.ttlMs,
      sockets,
    };

    this.sessions.set(sessionId, session);
    return session;
  }

  public getSession(sessionId: string): DemoSession | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const now = Date.now();
    if (now > session.expiresAt) {
      this.destroySession(sessionId);
      return null;
    }
    session.lastAccessedAt = now;
    session.expiresAt = now + this.ttlMs;
    return session;
  }

  public destroySession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    this.sessions.delete(sessionId);

    for (const ws of session.sockets) {
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(4008, 'Demo session ended');
        }
      } catch {
        // ignore close errors
      }
    }
    session.sockets.clear();

    try {
      session.db.close();
    } catch {
      // ignore close errors
    }
    return true;
  }

  public cleanupExpired(): number {
    const now = Date.now();
    let removed = 0;
    for (const [id, session] of this.sessions.entries()) {
      if (now > session.expiresAt) {
        this.destroySession(id);
        removed += 1;
      }
    }
    return removed;
  }

  public getActiveCount(): number {
    return this.sessions.size;
  }

  public destroyAll(): void {
    clearInterval(this.cleanupTimer);
    for (const id of Array.from(this.sessions.keys())) {
      this.destroySession(id);
    }
  }
}
