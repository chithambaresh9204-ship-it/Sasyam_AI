const path = require('node:path');
const sqlite3 = require('sqlite3');
const { Pool } = require('pg');

const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_REALTIME_MAX = 10;

const pgPools = new Map();
const sqliteDbs = new Map();

function getPgConnectionString() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  if (process.env.PGHOST) {
    const user = process.env.PGUSER || 'postgres';
    const pass = process.env.PGPASSWORD || 'postgres';
    const host = process.env.PGHOST || 'localhost';
    const port = process.env.PGPORT || '5432';
    const dbName = process.env.PGDATABASE || 'postgres';
    return `postgres://${user}:${pass}@${host}:${port}/${dbName}`;
  }
  return null;
}

function getPgPool(connStr) {
  if (!pgPools.has(connStr)) {
    pgPools.set(
      connStr,
      new Pool({
        connectionString: connStr,
        max: 10,
        connectionTimeoutMillis: 10_000,
        idleTimeoutMillis: 30_000,
      })
    );
  }
  return pgPools.get(connStr);
}

function getSqliteDb() {
  const dbFile = path.resolve(process.cwd(), process.env.DATABASE_FILE || './sasyam_ai.db');
  if (!sqliteDbs.has(dbFile)) {
    const instance = new sqlite3.Database(dbFile);
    instance.configure('busyTimeout', 3000);
    sqliteDbs.set(dbFile, instance);
  }
  return sqliteDbs.get(dbFile);
}

function sqliteGet(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row || null);
    });
  });
}

function sqliteRun(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function sqliteExec(db, sql) {
  return new Promise((resolve, reject) => {
    db.exec(sql, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

/**
 * Extracts the session token strictly from the `sasyam_session` cookie or
 * `Authorization: Bearer <token>` header. Never trusts client farmerId params.
 */
function extractSessionToken(request) {
  const cookieHeader = request?.headers?.cookie;
  if (typeof cookieHeader === 'string' && cookieHeader.trim()) {
    const pairs = cookieHeader.split(';');
    for (const pair of pairs) {
      const idx = pair.indexOf('=');
      if (idx === -1) continue;
      const key = pair.slice(0, idx).trim();
      if (key === 'sasyam_session') {
        const rawVal = pair.slice(idx + 1).trim();
        if (!rawVal) return null;
        try {
          const decoded = decodeURIComponent(rawVal).trim();
          if (decoded && decoded.length <= 256 && !/\s/.test(decoded)) {
            return decoded;
          }
          return null;
        } catch {
          return null;
        }
      }
    }
  }

  const authHeader = request?.headers?.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer && bearer.length <= 256 && !/\s/.test(bearer)) {
      return bearer;
    }
  }

  return null;
}

/**
 * Validates the WebSocket upgrade session against the shared `sessions` and `farmers` tables.
 * Fails closed on missing, invalid, expired, or revoked sessions. Never uses demo fallback.
 */
async function validateRealtimeSession(request) {
  const token = extractSessionToken(request);
  if (!token) return null;

  const sql = `
    SELECT s.farmer_id, s.expires_at, f.username, f.name
    FROM sessions s
    JOIN farmers f ON s.farmer_id = f.id
    WHERE s.token = ?
  `;

  const pgConn = getPgConnectionString();
  let session = null;

  if (pgConn) {
    const pool = getPgPool(pgConn);
    const pgSql = sql.replace('?', '$1');
    const result = await pool.query(pgSql, [token]);
    session = result.rows[0] || null;
  } else {
    const db = getSqliteDb();
    session = await sqliteGet(db, sql, [token]);
  }

  if (!session || !session.farmer_id || !session.expires_at) {
    return null;
  }

  const expiresMs = Date.parse(session.expires_at);
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    return null;
  }

  return {
    farmerId: String(session.farmer_id),
    username: String(session.username || ''),
    name: String(session.name || ''),
  };
}

function getConfiguredWindowMs() {
  const envVal = Number(process.env.SARVAM_RATE_LIMIT_WINDOW_MS);
  return Number.isFinite(envVal) && envVal > 0 ? Math.floor(envVal) : DEFAULT_WINDOW_MS;
}

function getConfiguredRealtimeMax() {
  const envVal = Number(process.env.SARVAM_RATE_LIMIT_REALTIME_MAX);
  return Number.isFinite(envVal) && envVal > 0 ? Math.floor(envVal) : DEFAULT_REALTIME_MAX;
}

/**
 * Enforces a DB-backed per-authenticated-user fixed-window rate limit in `api_rate_limits`.
 */
async function checkRealtimeRateLimit(farmerId, { maxRequests, windowMs, nowMs } = {}) {
  const max = maxRequests && maxRequests > 0 ? Math.floor(maxRequests) : getConfiguredRealtimeMax();
  const winMs = windowMs && windowMs > 0 ? Math.floor(windowMs) : getConfiguredWindowMs();
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const rateKey = `sarvam_realtime:${farmerId}`;

  const createTableSql = `
    CREATE TABLE IF NOT EXISTS api_rate_limits (
      rate_key VARCHAR(191) PRIMARY KEY,
      window_start_ms BIGINT NOT NULL,
      request_count INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;

  const pgConn = getPgConnectionString();
  if (pgConn) {
    const pool = getPgPool(pgConn);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(createTableSql);
      const existingRes = await client.query(
        'SELECT window_start_ms, request_count FROM api_rate_limits WHERE rate_key = $1 FOR UPDATE',
        [rateKey]
      );
      const existing = existingRes.rows[0];
      if (!existing || now - Number(existing.window_start_ms) >= winMs) {
        await client.query(
          `INSERT INTO api_rate_limits (rate_key, window_start_ms, request_count, updated_at)
           VALUES ($1, $2, 1, CURRENT_TIMESTAMP)
           ON CONFLICT(rate_key) DO UPDATE SET
             window_start_ms = excluded.window_start_ms,
             request_count = 1,
             updated_at = CURRENT_TIMESTAMP`,
          [rateKey, now]
        );
        await client.query('COMMIT');
        return { allowed: true, limit: max, remaining: Math.max(0, max - 1), retryAfterSeconds: 0 };
      }

      const currentCount = Number(existing.request_count);
      if (currentCount >= max) {
        await client.query('COMMIT');
        const retryAfterSeconds = Math.max(1, Math.ceil((Number(existing.window_start_ms) + winMs - now) / 1000));
        return { allowed: false, limit: max, remaining: 0, retryAfterSeconds };
      }

      const nextCount = currentCount + 1;
      await client.query(
        'UPDATE api_rate_limits SET request_count = $1, updated_at = CURRENT_TIMESTAMP WHERE rate_key = $2',
        [nextCount, rateKey]
      );
      await client.query('COMMIT');
      return { allowed: true, limit: max, remaining: Math.max(0, max - nextCount), retryAfterSeconds: 0 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  const db = getSqliteDb();
  await sqliteExec(db, createTableSql);
  await sqliteExec(db, 'BEGIN IMMEDIATE');
  try {
    const existing = await sqliteGet(
      db,
      'SELECT window_start_ms, request_count FROM api_rate_limits WHERE rate_key = ?',
      [rateKey]
    );
    if (!existing || now - Number(existing.window_start_ms) >= winMs) {
      await sqliteRun(
        db,
        `INSERT INTO api_rate_limits (rate_key, window_start_ms, request_count, updated_at)
         VALUES (?, ?, 1, CURRENT_TIMESTAMP)
         ON CONFLICT(rate_key) DO UPDATE SET
           window_start_ms = excluded.window_start_ms,
           request_count = 1,
           updated_at = CURRENT_TIMESTAMP`,
        [rateKey, now]
      );
      await sqliteExec(db, 'COMMIT');
      return { allowed: true, limit: max, remaining: Math.max(0, max - 1), retryAfterSeconds: 0 };
    }

    const currentCount = Number(existing.request_count);
    if (currentCount >= max) {
      await sqliteExec(db, 'COMMIT');
      const retryAfterSeconds = Math.max(1, Math.ceil((Number(existing.window_start_ms) + winMs - now) / 1000));
      return { allowed: false, limit: max, remaining: 0, retryAfterSeconds };
    }

    const nextCount = currentCount + 1;
    await sqliteRun(
      db,
      'UPDATE api_rate_limits SET request_count = ?, updated_at = CURRENT_TIMESTAMP WHERE rate_key = ?',
      [nextCount, rateKey]
    );
    await sqliteExec(db, 'COMMIT');
    return { allowed: true, limit: max, remaining: Math.max(0, max - nextCount), retryAfterSeconds: 0 };
  } catch (err) {
    await sqliteExec(db, 'ROLLBACK').catch(() => {});
    throw err;
  }
}

async function closeRealtimeAuthConnections() {
  for (const [, db] of sqliteDbs.entries()) {
    await new Promise((resolve) => db.close(() => resolve()));
  }
  sqliteDbs.clear();
  for (const [, pool] of pgPools.entries()) {
    await pool.end().catch(() => {});
  }
  pgPools.clear();
}

module.exports = {
  extractSessionToken,
  validateRealtimeSession,
  checkRealtimeRateLimit,
  closeRealtimeAuthConnections,
};
