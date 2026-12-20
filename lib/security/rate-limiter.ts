/**
 * Sasyam AI — Database-Backed Per-User API Rate Limiter
 *
 * Uses the shared PostgreSQL / SQLite database (`api_rate_limits`) so rate-limit
 * state is consistent across multiple server instances and keyed strictly by
 * authenticated `farmerId` + `operation` (never by client-supplied IP alone).
 */

import { NextResponse } from 'next/server';
import { db } from '@/lib/db';

export type SarvamRateLimitOperation =
  | 'sarvam_chat'
  | 'sarvam_translate'
  | 'sarvam_tts'
  | 'sarvam_stt'
  | 'sarvam_stt_log'
  | 'sarvam_realtime';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

const DEFAULT_WINDOW_MS = 60_000;

const DEFAULT_OPERATION_LIMITS: Record<SarvamRateLimitOperation, number> = {
  sarvam_chat: 20,
  sarvam_translate: 30,
  sarvam_tts: 30,
  sarvam_stt: 15,
  sarvam_stt_log: 30,
  sarvam_realtime: 10,
};

const ENV_LIMIT_KEYS: Record<SarvamRateLimitOperation, string> = {
  sarvam_chat: 'SARVAM_RATE_LIMIT_CHAT_MAX',
  sarvam_translate: 'SARVAM_RATE_LIMIT_TRANSLATE_MAX',
  sarvam_tts: 'SARVAM_RATE_LIMIT_TTS_MAX',
  sarvam_stt: 'SARVAM_RATE_LIMIT_STT_MAX',
  sarvam_stt_log: 'SARVAM_RATE_LIMIT_STT_LOG_MAX',
  sarvam_realtime: 'SARVAM_RATE_LIMIT_REALTIME_MAX',
};

let ensuredTable = false;

async function ensureApiRateLimitsTable(): Promise<void> {
  if (ensuredTable) return;
  await db.exec(`
    CREATE TABLE IF NOT EXISTS api_rate_limits (
      rate_key VARCHAR(191) PRIMARY KEY,
      window_start_ms BIGINT NOT NULL,
      request_count INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  ensuredTable = true;
}

function getConfiguredWindowMs(overrideMs?: number): number {
  if (overrideMs && Number.isFinite(overrideMs) && overrideMs > 0) {
    return Math.floor(overrideMs);
  }
  const envVal = Number(process.env.SARVAM_RATE_LIMIT_WINDOW_MS);
  if (Number.isFinite(envVal) && envVal > 0) {
    return Math.floor(envVal);
  }
  return DEFAULT_WINDOW_MS;
}

function getConfiguredMax(operation: SarvamRateLimitOperation, overrideMax?: number): number {
  if (overrideMax !== undefined && Number.isFinite(overrideMax) && overrideMax > 0) {
    return Math.floor(overrideMax);
  }
  const envKey = ENV_LIMIT_KEYS[operation];
  const envVal = Number(process.env[envKey]);
  if (Number.isFinite(envVal) && envVal > 0) {
    return Math.floor(envVal);
  }
  return DEFAULT_OPERATION_LIMITS[operation];
}

/**
 * Atomically checks and increments the per-authenticated-user fixed-window counter.
 */
export async function checkUserRateLimit(params: {
  farmerId: string;
  operation: SarvamRateLimitOperation;
  maxRequests?: number;
  windowMs?: number;
  nowMs?: number;
}): Promise<RateLimitResult> {
  const { farmerId, operation } = params;
  const max = getConfiguredMax(operation, params.maxRequests);
  const windowMs = getConfiguredWindowMs(params.windowMs);
  const nowMs = params.nowMs ?? Date.now();
  const rateKey = `${operation}:${farmerId}`;

  await ensureApiRateLimitsTable();

  return db.transaction(async (tx) => {
    const selectSql = db.isPostgres()
      ? 'SELECT window_start_ms, request_count FROM api_rate_limits WHERE rate_key = ? FOR UPDATE'
      : 'SELECT window_start_ms, request_count FROM api_rate_limits WHERE rate_key = ?';

    const existing = await tx.get<{ window_start_ms: number; request_count: number }>(selectSql, [rateKey]);

    if (!existing || nowMs - Number(existing.window_start_ms) >= windowMs) {
      await tx.run(
        `INSERT INTO api_rate_limits (rate_key, window_start_ms, request_count, updated_at)
         VALUES (?, ?, 1, CURRENT_TIMESTAMP)
         ON CONFLICT(rate_key) DO UPDATE SET
           window_start_ms = excluded.window_start_ms,
           request_count = 1,
           updated_at = CURRENT_TIMESTAMP`,
        [rateKey, nowMs]
      );
      return {
        allowed: true,
        limit: max,
        remaining: Math.max(0, max - 1),
        retryAfterSeconds: 0,
      };
    }

    const currentCount = Number(existing.request_count);
    if (currentCount >= max) {
      const retryAfterMs = Number(existing.window_start_ms) + windowMs - nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
      return {
        allowed: false,
        limit: max,
        remaining: 0,
        retryAfterSeconds,
      };
    }

    const nextCount = currentCount + 1;
    await tx.run(
      `UPDATE api_rate_limits
       SET request_count = ?, updated_at = CURRENT_TIMESTAMP
       WHERE rate_key = ?`,
      [nextCount, rateKey]
    );

    return {
      allowed: true,
      limit: max,
      remaining: Math.max(0, max - nextCount),
      retryAfterSeconds: 0,
    };
  });
}

/**
 * Builds a standardized HTTP 429 response with Retry-After and rate-limit headers.
 */
export function buildRateLimitExceededResponse(result: RateLimitResult): NextResponse {
  return NextResponse.json(
    {
      success: false,
      error: 'Too many requests. Please wait before trying again.',
    },
    {
      status: 429,
      headers: {
        'Retry-After': String(result.retryAfterSeconds),
        'X-RateLimit-Limit': String(result.limit),
        'X-RateLimit-Remaining': '0',
        'Cache-Control': 'private, no-store',
      },
    }
  );
}
