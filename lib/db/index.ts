/**
 * Sasyam AI - Unified Database Layer: PostgreSQL & SQLite Dual Engine
 * Supports real PostgreSQL connection with automatic fallback to high-concurrency SQLite.
 */
import type sqlite3 from 'sqlite3';
import { Pool, types } from 'pg';
import path from 'path';
import fs from 'fs';
import { CONFIG } from '../config';

// Parse PostgreSQL NUMERIC (OID 1700) and INT8/BIGINT (OID 20) as JavaScript numbers instead of strings
types.setTypeParser(1700, (val: string) => (val === null ? null : parseFloat(val)));
types.setTypeParser(20, (val: string) => (val === null ? null : parseInt(val, 10)));

// Global singletons to prevent connection leaks across Next.js reloads
declare global {
  // eslint-disable-next-line no-var
  var __sasyam_sqlite_db__: sqlite3.Database | undefined;
  // eslint-disable-next-line no-var
  var __sasyam_pg_pool__: Pool | undefined;
  // eslint-disable-next-line no-var
  var __sasyam_pg_healthy__: boolean | undefined;
}

const postgresConnectionErrorCodes = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'EPIPE',
  'ETIMEDOUT',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  '57P01',
  '57P02',
  '57P03',
]);

function isPostgresConnectionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' &&
    (code.startsWith('08') || postgresConnectionErrorCodes.has(code));
}

// 1. Determine PostgreSQL configuration
const pgConnectionString =
  process.env.DATABASE_URL ||
  (process.env.PGHOST
    ? `postgres://${process.env.PGUSER || 'postgres'}:${process.env.PGPASSWORD || 'postgres'}@${process.env.PGHOST || 'localhost'}:${process.env.PGPORT || '5432'}/${process.env.PGDATABASE || 'postgres'}`
    : null);

let pgPool: Pool | null = null;
if (pgConnectionString) {
  if (global.__sasyam_pg_pool__) {
    pgPool = global.__sasyam_pg_pool__;
  } else {
    try {
      pgPool = new Pool({
        connectionString: pgConnectionString,
        max: 15,
        connectionTimeoutMillis: 10000,
        idleTimeoutMillis: 30000,
      });
      global.__sasyam_pg_pool__ = pgPool;
      // Immediate ping check with fast 1s timeout
      pgPool
        .query('SELECT 1 as ping')
        .then(() => {
          console.log('[DB] Connected to PostgreSQL successfully at:', pgConnectionString.replace(/:[^:@]*@/, ':****@'));
          global.__sasyam_pg_healthy__ = true;
        })
        .catch((err) => {
          if (isPostgresConnectionError(err)) {
            console.warn('[DB] PostgreSQL is unreachable; using the configured SQLite fallback:', err.message);
            global.__sasyam_pg_healthy__ = false;
          } else {
            console.error('[DB] PostgreSQL responded with an error; refusing to switch databases:', err.message);
            global.__sasyam_pg_healthy__ = true;
          }
        });
    } catch (err: any) {
      console.warn('[DB] PostgreSQL pool creation warning:', err.message);
    }
  }
}

// 2. Lazy SQLite Fallback / Local Storage (only opened if PostgreSQL is not active)
const dbPath = path.resolve(process.cwd(), CONFIG.DB_FILE);

function getSqliteDatabase(): sqlite3.Database {
  if (global.__sasyam_sqlite_db__) {
    return global.__sasyam_sqlite_db__;
  }

  const dbDir = path.dirname(dbPath);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const sqlite3Mod = require('sqlite3') as typeof sqlite3;
  const sqliteDb = new sqlite3Mod.Database(dbPath, (err) => {
    if (err) {
      console.error('[DB] Failed to connect to SQLite:', err.message);
    } else {
      sqliteDb.run('PRAGMA journal_mode = WAL;');
      sqliteDb.run('PRAGMA synchronous = NORMAL;');
      sqliteDb.run('PRAGMA foreign_keys = ON;');
    }
  });

  global.__sasyam_sqlite_db__ = sqliteDb;
  return sqliteDb;
}

/**
 * Converts `?` positional placeholders in SQLite SQL queries to PostgreSQL `$1, $2, ...`
 * Also adapts SQLite specific function datetime('now') to CURRENT_TIMESTAMP
 */
function convertToPostgresSql(sql: string): string {
  let paramIndex = 1;
  let pgSql = sql.replace(/\?/g, () => `$${paramIndex++}`);
  pgSql = pgSql.replace(/datetime\('now'\)/gi, 'CURRENT_TIMESTAMP');
  pgSql = pgSql.replace(/datetime\(([^)]+)\)/gi, '($1)::timestamptz');
  return pgSql;
}

export interface DatabaseTransaction {
  get<T = any>(sql: string, params?: any[]): Promise<T | undefined>;
  all<T = any>(sql: string, params?: any[]): Promise<T[]>;
  run(sql: string, params?: any[]): Promise<{ lastID: number; changes: number }>;
  exec(sql: string): Promise<void>;
}

export const db = {
  isPostgres(): boolean {
    return Boolean(pgConnectionString);
  },

  toBool(value: boolean): boolean | number {
    return pgConnectionString ? Boolean(value) : (value ? 1 : 0);
  },

  getDbEngine(): 'postgres' | 'sqlite' {
    return this.isPostgres() ? 'postgres' : 'sqlite';
  },

  async get<T = any>(sql: string, params: any[] = []): Promise<T | undefined> {
    if (this.isPostgres()) {
      if (!pgPool) throw new Error('PostgreSQL is configured, but its connection pool is unavailable.');
      try {
        const pgSql = convertToPostgresSql(sql);
        const result = await pgPool.query(pgSql, params);
        return (result.rows[0] as T) || undefined;
      } catch (err: any) {
        if (isPostgresConnectionError(err)) global.__sasyam_pg_healthy__ = false;
        throw err;
      }
    }

    return new Promise((resolve, reject) => {
      getSqliteDatabase().get(sql, params, (err, row) => {
        if (err) reject(err);
        else resolve(row as T | undefined);
      });
    });
  },

  async all<T = any>(sql: string, params: any[] = []): Promise<T[]> {
    if (this.isPostgres()) {
      if (!pgPool) throw new Error('PostgreSQL is configured, but its connection pool is unavailable.');
      try {
        const pgSql = convertToPostgresSql(sql);
        const result = await pgPool.query(pgSql, params);
        return (result.rows || []) as T[];
      } catch (err: any) {
        if (isPostgresConnectionError(err)) global.__sasyam_pg_healthy__ = false;
        throw err;
      }
    }

    return new Promise((resolve, reject) => {
      getSqliteDatabase().all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve((rows || []) as T[]);
      });
    });
  },

  async run(sql: string, params: any[] = []): Promise<{ lastID: number; changes: number }> {
    if (this.isPostgres()) {
      if (!pgPool) throw new Error('PostgreSQL is configured, but its connection pool is unavailable.');
      try {
        const pgSql = convertToPostgresSql(sql);
        const result = await pgPool.query(pgSql, params);
        return {
          lastID: 0,
          changes: result.rowCount || 0,
        };
      } catch (err: any) {
        if (isPostgresConnectionError(err)) global.__sasyam_pg_healthy__ = false;
        throw err;
      }
    }

    return new Promise((resolve, reject) => {
      getSqliteDatabase().run(sql, params, function (err) {
        if (err) reject(err);
        else resolve({ lastID: this.lastID, changes: this.changes });
      });
    });
  },

  async exec(sql: string): Promise<void> {
    if (this.isPostgres()) {
      if (!pgPool) throw new Error('PostgreSQL is configured, but its connection pool is unavailable.');
      try {
        await pgPool.query(convertToPostgresSql(sql));
        return;
      } catch (err: any) {
        if (isPostgresConnectionError(err)) global.__sasyam_pg_healthy__ = false;
        throw err;
      }
    }

    return new Promise((resolve, reject) => {
      getSqliteDatabase().exec(sql, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  },

  async transaction<T>(callback: (transaction: DatabaseTransaction) => Promise<T>): Promise<T> {
    if (this.isPostgres()) {
      if (!pgPool) throw new Error('PostgreSQL is configured, but its connection pool is unavailable.');
      const client = await pgPool.connect();
      const transaction: DatabaseTransaction = {
        async get<R = any>(sql: string, params: any[] = []) {
          const result = await client.query(convertToPostgresSql(sql), params);
          return (result.rows[0] as R) || undefined;
        },
        async all<R = any>(sql: string, params: any[] = []) {
          const result = await client.query(convertToPostgresSql(sql), params);
          return (result.rows || []) as R[];
        },
        async run(sql: string, params: any[] = []) {
          const result = await client.query(convertToPostgresSql(sql), params);
          return { lastID: 0, changes: result.rowCount || 0 };
        },
        async exec(sql: string) {
          await client.query(convertToPostgresSql(sql));
        },
      };

      try {
        await client.query('BEGIN');
        const result = await callback(transaction);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          console.error('[DB] PostgreSQL transaction rollback failed:', rollbackError);
        }
        throw error;
      } finally {
        client.release();
      }
    }

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const sqlite3Mod = require('sqlite3') as typeof sqlite3;
    const connection = new sqlite3Mod.Database(dbPath);
    const transaction: DatabaseTransaction = {
      get<T = any>(sql: string, params: any[] = []): Promise<T | undefined> {
        return new Promise<T | undefined>((resolve, reject) => {
          connection.get(sql, params, (error, row) => {
            if (error) reject(error);
            else resolve(row as T | undefined);
          });
        });
      },
      all<T = any>(sql: string, params: any[] = []): Promise<T[]> {
        return new Promise<T[]>((resolve, reject) => {
          connection.all(sql, params, (error, rows) => {
            if (error) reject(error);
            else resolve((rows || []) as T[]);
          });
        });
      },
      run(sql: string, params: any[] = []) {
        return new Promise((resolve, reject) => {
          connection.run(sql, params, function (error) {
            if (error) reject(error);
            else resolve({ lastID: this.lastID, changes: this.changes });
          });
        });
      },
      exec(sql: string) {
        return new Promise((resolve, reject) => {
          connection.exec(sql, (error) => {
            if (error) reject(error);
            else resolve();
          });
        });
      },
    };

    const closeConnection = () =>
      new Promise<void>((resolve, reject) => {
        connection.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });

    try {
      await transaction.exec('PRAGMA foreign_keys = ON');
      await transaction.exec('PRAGMA busy_timeout = 5000');
      await transaction.exec('BEGIN IMMEDIATE');
      const result = await callback(transaction);
      await transaction.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        await transaction.exec('ROLLBACK');
      } catch (rollbackError) {
        console.error('[DB] SQLite transaction rollback failed:', rollbackError);
      }
      throw error;
    } finally {
      await closeConnection();
    }
  },
};
