import type { UnifiedProcessDeliveriesSummary } from '@/lib/notifications/delivery-worker';

export const DEFAULT_EVALUATE_INTERVAL_MS = 60_000;
export const DEFAULT_DELIVERY_INTERVAL_MS = 15_000;
export const DEFAULT_INITIAL_DELAY_MS = 5_000;
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const MIN_SCHEDULER_INTERVAL_MS = 5_000;
export const MAX_SCHEDULER_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const MAX_INITIAL_DELAY_MS = 5 * 60 * 1000;
export const MIN_REQUEST_TIMEOUT_MS = 1_000;
export const MAX_REQUEST_TIMEOUT_MS = 120_000;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export interface LocalSchedulerLogger {
  info: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
}

export type LocalSchedulerFetch = (
  input: string,
  init: RequestInit
) => Promise<Response>;

export interface LocalSchedulerConfig {
  enabled: boolean;
  reason?: string;
  baseUrl: string;
  evaluateIntervalMs: number;
  deliveryIntervalMs: number;
  initialDelayMs: number;
  requestTimeoutMs: number;
}

export interface EndpointInvokeOutcome {
  endpoint: '/api/alerts/evaluate' | '/api/notifications/deliveries/process';
  ok: boolean;
  statusCode: number | null;
  durationMs: number;
  summaryText: string;
  errorMessage?: string;
}

export interface CycleExecutionResult {
  skipped: boolean;
  reason?: 'ALREADY_RUNNING' | 'STOPPED' | 'DISABLED';
  kind?: 'EVALUATE_AND_DELIVER' | 'DELIVERY_ONLY';
  evaluate?: EndpointInvokeOutcome;
  deliveries?: EndpointInvokeOutcome;
}

export interface LocalNotificationSchedulerHandle {
  started: boolean;
  alreadyRunning: boolean;
  reason?: string;
  triggerNow: (kind?: 'EVALUATE_AND_DELIVER' | 'DELIVERY_ONLY') => Promise<CycleExecutionResult>;
  stop: () => Promise<void>;
  getSnapshot: () => LocalSchedulerSnapshot;
}

export interface LocalSchedulerSnapshot {
  running: boolean;
  stopped: boolean;
  inFlight: boolean;
  cycleCount: number;
  baseUrl: string;
  evaluateIntervalMs: number;
  deliveryIntervalMs: number;
  lastRunAt: string | null;
  lastCycleKind: 'EVALUATE_AND_DELIVER' | 'DELIVERY_ONLY' | null;
  lastError: string | null;
}

interface InternalSchedulerState {
  id: string;
  config: LocalSchedulerConfig;
  cronSecret: string;
  fetchImpl: LocalSchedulerFetch;
  logger: LocalSchedulerLogger;
  allowShutdownSignals: boolean;
  stopped: boolean;
  inFlight: boolean;
  cycleCount: number;
  nextEvaluateAt: number;
  nextDeliveryAt: number;
  lastRunAt: string | null;
  lastCycleKind: 'EVALUATE_AND_DELIVER' | 'DELIVERY_ONLY' | null;
  lastError: string | null;
  timer: ReturnType<typeof setTimeout> | null;
  activeAbortController: AbortController | null;
  activeRunPromise: Promise<CycleExecutionResult> | null;
  signalCleanup: (() => void) | null;
}

declare global {
  // eslint-disable-next-line no-var
  var __sasyam_local_notification_scheduler__: InternalSchedulerState | undefined;
}

const defaultLogger: LocalSchedulerLogger = {
  info: (msg) => console.info(msg),
  warn: (msg) => console.warn(msg),
  error: (msg) => console.error(msg),
};

function sanitizeLogError(raw: unknown): string {
  const msg = raw instanceof Error ? raw.message : String(raw || 'Unknown error');
  const clean = msg.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > 220 ? `${clean.slice(0, 219).trimEnd()}…` : clean;
}

function parseBoundedInt(
  rawValue: string | undefined,
  defaultValue: number,
  minValue: number,
  maxValue: number,
  envName: string,
  logger: LocalSchedulerLogger,
  enforceBounds: boolean = true
): number {
  const trimmed = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (!trimmed) return defaultValue;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    logger.warn(
      `[LocalScheduler] Invalid ${envName} value; falling back to default (${defaultValue}ms).`
    );
    return defaultValue;
  }
  if (enforceBounds && (parsed < minValue || parsed > maxValue)) {
    const clamped = Math.min(Math.max(parsed, minValue), maxValue);
    logger.warn(
      `[LocalScheduler] Clamped ${envName} (${parsed}ms) to safe bounds [${minValue}, ${maxValue}] -> ${clamped}ms.`
    );
    return clamped;
  }
  return Math.max(0, parsed);
}

/**
 * Strictly allows activation ONLY when NODE_ENV === 'development'
 * AND ENABLE_LOCAL_NOTIFICATION_SCHEDULER === 'true'.
 */
export function isLocalNotificationSchedulerEnabled(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return (
    env.NODE_ENV === 'development' &&
    env.ENABLE_LOCAL_NOTIFICATION_SCHEDULER?.trim() === 'true'
  );
}

function readCliPortArg(): string | null {
  const argv = process.argv || [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-p' || arg === '--port') {
      const next = argv[i + 1];
      if (next && /^\d+$/.test(next)) return next;
    } else if (arg.startsWith('--port=')) {
      const val = arg.slice('--port='.length);
      if (/^\d+$/.test(val)) return val;
    }
  }
  return null;
}

/**
 * Resolves a strictly loopback-only origin for local scheduler HTTP requests
 * so CRON_SECRET is never sent outside localhost/127.0.0.1.
 */
export function resolveLocalSchedulerBaseUrl(
  env: NodeJS.ProcessEnv = process.env
): { ok: true; baseUrl: string } | { ok: false; reason: string } {
  const explicitBase = env.LOCAL_NOTIFICATION_SCHEDULER_BASE_URL?.trim() || '';
  if (explicitBase) {
    try {
      const parsed = new URL(explicitBase);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return {
          ok: false,
          reason: 'LOCAL_NOTIFICATION_SCHEDULER_BASE_URL must use http: or https:.',
        };
      }
      if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
        return {
          ok: false,
          reason: 'LOCAL_NOTIFICATION_SCHEDULER_BASE_URL must target a loopback host (127.0.0.1, localhost, or ::1).',
        };
      }
      return { ok: true, baseUrl: parsed.origin };
    } catch {
      return {
        ok: false,
        reason: 'LOCAL_NOTIFICATION_SCHEDULER_BASE_URL is not a valid URL.',
      };
    }
  }

  const rawPort =
    env.LOCAL_NOTIFICATION_SCHEDULER_PORT?.trim() ||
    env.PORT?.trim() ||
    readCliPortArg() ||
    '3000';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      ok: false,
      reason: 'Invalid local port for notification scheduler (expected 1..65535).',
    };
  }
  return { ok: true, baseUrl: `http://127.0.0.1:${port}` };
}

export function parseLocalSchedulerConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: { logger?: LocalSchedulerLogger; enforceMinIntervals?: boolean } = {}
): LocalSchedulerConfig {
  const logger = options.logger ?? defaultLogger;
  const enforceBounds = options.enforceMinIntervals !== false;

  const baseResult = resolveLocalSchedulerBaseUrl(env);
  const evaluateIntervalMs = parseBoundedInt(
    env.LOCAL_NOTIFICATION_EVALUATE_INTERVAL_MS,
    DEFAULT_EVALUATE_INTERVAL_MS,
    MIN_SCHEDULER_INTERVAL_MS,
    MAX_SCHEDULER_INTERVAL_MS,
    'LOCAL_NOTIFICATION_EVALUATE_INTERVAL_MS',
    logger,
    enforceBounds
  );
  const deliveryIntervalMs = parseBoundedInt(
    env.LOCAL_NOTIFICATION_DELIVERY_INTERVAL_MS,
    DEFAULT_DELIVERY_INTERVAL_MS,
    MIN_SCHEDULER_INTERVAL_MS,
    MAX_SCHEDULER_INTERVAL_MS,
    'LOCAL_NOTIFICATION_DELIVERY_INTERVAL_MS',
    logger,
    enforceBounds
  );
  const initialDelayMs = parseBoundedInt(
    env.LOCAL_NOTIFICATION_INITIAL_DELAY_MS,
    DEFAULT_INITIAL_DELAY_MS,
    0,
    MAX_INITIAL_DELAY_MS,
    'LOCAL_NOTIFICATION_INITIAL_DELAY_MS',
    logger,
    true
  );
  const requestTimeoutMs = parseBoundedInt(
    env.LOCAL_NOTIFICATION_REQUEST_TIMEOUT_MS,
    DEFAULT_REQUEST_TIMEOUT_MS,
    MIN_REQUEST_TIMEOUT_MS,
    MAX_REQUEST_TIMEOUT_MS,
    'LOCAL_NOTIFICATION_REQUEST_TIMEOUT_MS',
    logger,
    true
  );

  if (!isLocalNotificationSchedulerEnabled(env)) {
    return {
      enabled: false,
      reason:
        env.NODE_ENV !== 'development'
          ? 'Disabled outside development environment.'
          : 'ENABLE_LOCAL_NOTIFICATION_SCHEDULER is not set to true.',
      baseUrl: baseResult.ok ? baseResult.baseUrl : 'http://127.0.0.1:3000',
      evaluateIntervalMs,
      deliveryIntervalMs,
      initialDelayMs,
      requestTimeoutMs,
    };
  }

  const cronSecret = env.CRON_SECRET?.trim() || '';
  if (!cronSecret) {
    return {
      enabled: false,
      reason: 'CRON_SECRET is missing or empty; failing closed.',
      baseUrl: baseResult.ok ? baseResult.baseUrl : 'http://127.0.0.1:3000',
      evaluateIntervalMs,
      deliveryIntervalMs,
      initialDelayMs,
      requestTimeoutMs,
    };
  }

  if (!baseResult.ok) {
    return {
      enabled: false,
      reason: baseResult.reason,
      baseUrl: 'http://127.0.0.1:3000',
      evaluateIntervalMs,
      deliveryIntervalMs,
      initialDelayMs,
      requestTimeoutMs,
    };
  }

  return {
    enabled: true,
    baseUrl: baseResult.baseUrl,
    evaluateIntervalMs,
    deliveryIntervalMs,
    initialDelayMs,
    requestTimeoutMs,
  };
}

function formatEvaluateSummary(payload: Record<string, unknown>, statusCode: number): string {
  const created = Number(payload.createdCount ?? 0);
  const deduplicated = Number(payload.deduplicatedCount ?? 0);
  return `HTTP ${statusCode} created=${Number.isFinite(created) ? created : 0} deduplicated=${
    Number.isFinite(deduplicated) ? deduplicated : 0
  }`;
}

function formatDeliverySummary(payload: Record<string, unknown>, statusCode: number): string {
  const summary = payload.summary as Partial<UnifiedProcessDeliveriesSummary> | undefined;
  if (!summary || typeof summary !== 'object') {
    return `HTTP ${statusCode}`;
  }
  return (
    `HTTP ${statusCode} claimed=${summary.claimedCount ?? 0} sent=${summary.sentCount ?? 0} ` +
    `deferred=${summary.deferredQuietHoursCount ?? 0} retry=${summary.retryScheduledCount ?? 0} ` +
    `unknown=${summary.submissionUnknownCount ?? 0} failed=${summary.failedCount ?? 0} ` +
    `cancelled=${summary.cancelledCount ?? 0} recovered=${summary.recoveredCount ?? 0}`
  );
}

async function invokeSchedulerEndpoint(
  state: InternalSchedulerState,
  endpoint: '/api/alerts/evaluate' | '/api/notifications/deliveries/process'
): Promise<EndpointInvokeOutcome> {
  const startedAt = Date.now();
  const controller = new AbortController();
  state.activeAbortController = controller;
  const timeoutHandle = setTimeout(() => controller.abort(new Error('Request timeout')), state.config.requestTimeoutMs);
  timeoutHandle.unref?.();

  try {
    const res = await state.fetchImpl(`${state.config.baseUrl}${endpoint}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-cron-secret': state.cronSecret,
      },
      body: '{}',
      redirect: 'error',
      cache: 'no-store',
      signal: controller.signal,
    });

    const durationMs = Date.now() - startedAt;
    let payload: Record<string, unknown> = {};
    try {
      const text = await res.text();
      if (text) {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      }
    } catch {
      payload = {};
    }

    if (res.ok) {
      const summaryText =
        endpoint === '/api/alerts/evaluate'
          ? formatEvaluateSummary(payload, res.status)
          : formatDeliverySummary(payload, res.status);
      return {
        endpoint,
        ok: true,
        statusCode: res.status,
        durationMs,
        summaryText,
      };
    }

    const safeError = sanitizeLogError(
      typeof payload.error === 'string' && payload.error.trim()
        ? payload.error
        : `Endpoint returned HTTP ${res.status}`
    );

    return {
      endpoint,
      ok: false,
      statusCode: res.status,
      durationMs,
      summaryText: `HTTP ${res.status}`,
      errorMessage: safeError,
    };
  } catch (err) {
    return {
      endpoint,
      ok: false,
      statusCode: null,
      durationMs: Date.now() - startedAt,
      summaryText: 'NETWORK_ERROR',
      errorMessage: sanitizeLogError(err),
    };
  } finally {
    clearTimeout(timeoutHandle);
    if (state.activeAbortController === controller) {
      state.activeAbortController = null;
    }
  }
}

async function executeSchedulerCycle(
  state: InternalSchedulerState,
  kind: 'EVALUATE_AND_DELIVER' | 'DELIVERY_ONLY'
): Promise<CycleExecutionResult> {
  if (state.stopped) {
    return { skipped: true, reason: 'STOPPED' };
  }
  if (state.inFlight) {
    state.logger.warn('[LocalScheduler] Skipping overlapping cycle while previous run is still in progress.');
    return { skipped: true, reason: 'ALREADY_RUNNING' };
  }

  state.inFlight = true;
  state.lastCycleKind = kind;

  const runPromise = (async (): Promise<CycleExecutionResult> => {
    let evaluateOutcome: EndpointInvokeOutcome | undefined;
    let deliveryOutcome: EndpointInvokeOutcome | undefined;

    if (kind === 'EVALUATE_AND_DELIVER') {
      evaluateOutcome = await invokeSchedulerEndpoint(state, '/api/alerts/evaluate');
      if (evaluateOutcome.ok) {
        state.logger.info(
          `[LocalScheduler] Alert evaluation completed (${evaluateOutcome.summaryText}, durationMs=${evaluateOutcome.durationMs}).`
        );
      } else if (!state.stopped) {
        state.lastError = `evaluate: ${evaluateOutcome.errorMessage || evaluateOutcome.summaryText}`;
        state.logger.error(
          `[LocalScheduler] Alert evaluation failed (${evaluateOutcome.summaryText}, durationMs=${evaluateOutcome.durationMs}): ${
            evaluateOutcome.errorMessage || 'Unknown error'
          }`
        );
      }
    }

    if (!state.stopped) {
      deliveryOutcome = await invokeSchedulerEndpoint(state, '/api/notifications/deliveries/process');
      if (deliveryOutcome.ok) {
        state.logger.info(
          `[LocalScheduler] Delivery processing completed (${deliveryOutcome.summaryText}, durationMs=${deliveryOutcome.durationMs}).`
        );
      } else if (deliveryOutcome.statusCode === 503) {
        state.logger.warn(
          `[LocalScheduler] Delivery processing skipped (${deliveryOutcome.summaryText}, durationMs=${deliveryOutcome.durationMs}): ${
            deliveryOutcome.errorMessage || 'No notification delivery channels configured.'
          }`
        );
      } else if (!state.stopped) {
        state.lastError = `deliveries: ${deliveryOutcome.errorMessage || deliveryOutcome.summaryText}`;
        state.logger.error(
          `[LocalScheduler] Delivery processing failed (${deliveryOutcome.summaryText}, durationMs=${deliveryOutcome.durationMs}): ${
            deliveryOutcome.errorMessage || 'Unknown error'
          }`
        );
      }
    }

    state.cycleCount += 1;
    state.lastRunAt = new Date().toISOString();
    if (
      (!evaluateOutcome || evaluateOutcome.ok) &&
      (!deliveryOutcome || deliveryOutcome.ok || deliveryOutcome.statusCode === 503)
    ) {
      state.lastError = null;
    }

    return {
      skipped: false,
      kind,
      evaluate: evaluateOutcome,
      deliveries: deliveryOutcome,
    };
  })();

  state.activeRunPromise = runPromise;
  try {
    return await runPromise;
  } finally {
    state.inFlight = false;
    if (state.activeRunPromise === runPromise) {
      state.activeRunPromise = null;
    }
  }
}

function scheduleNextTick(state: InternalSchedulerState, delayOverrideMs?: number): void {
  if (state.stopped) return;
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }

  const now = Date.now();
  const nextAt = Math.min(state.nextEvaluateAt, state.nextDeliveryAt);
  const delayMs =
    delayOverrideMs !== undefined ? Math.max(0, delayOverrideMs) : Math.max(0, nextAt - now);

  state.timer = setTimeout(async () => {
    state.timer = null;
    if (state.stopped) return;

    const tickNow = Date.now();
    // 20ms tolerance avoids Windows/Node timer 1-2ms early wakeup splitting evaluate vs delivery ticks
    const shouldEvaluate = tickNow + 20 >= state.nextEvaluateAt;
    const cycleKind: 'EVALUATE_AND_DELIVER' | 'DELIVERY_ONLY' = shouldEvaluate
      ? 'EVALUATE_AND_DELIVER'
      : 'DELIVERY_ONLY';

    try {
      await executeSchedulerCycle(state, cycleKind);
    } finally {
      if (!state.stopped) {
        const after = Date.now();
        if (cycleKind === 'EVALUATE_AND_DELIVER') {
          state.nextEvaluateAt = after + state.config.evaluateIntervalMs;
          state.nextDeliveryAt = after + state.config.deliveryIntervalMs;
        } else {
          state.nextDeliveryAt = after + state.config.deliveryIntervalMs;
        }
        scheduleNextTick(state);
      }
    }
  }, delayMs);

  state.timer.unref?.();
}

function registerShutdownHandlers(state: InternalSchedulerState): void {
  if (!state.allowShutdownSignals || state.signalCleanup) return;

  const onSignal = (signalName: string) => {
    state.logger.info(`[LocalScheduler] Received ${signalName}; stopping local notification scheduler.`);
    void stopSchedulerState(state);
  };
  const onSigInt = () => onSignal('SIGINT');
  const onSigTerm = () => onSignal('SIGTERM');
  const onBeforeExit = () => {
    void stopSchedulerState(state);
  };

  process.on('SIGINT', onSigInt);
  process.on('SIGTERM', onSigTerm);
  process.on('beforeExit', onBeforeExit);

  state.signalCleanup = () => {
    process.off('SIGINT', onSigInt);
    process.off('SIGTERM', onSigTerm);
    process.off('beforeExit', onBeforeExit);
    state.signalCleanup = null;
  };
}

async function stopSchedulerState(state: InternalSchedulerState): Promise<void> {
  if (state.stopped && !state.activeRunPromise) {
    state.signalCleanup?.();
    return;
  }

  state.stopped = true;
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }

  if (state.activeAbortController) {
    state.activeAbortController.abort(new Error('Scheduler shutdown'));
  }

  if (state.activeRunPromise) {
    try {
      await state.activeRunPromise;
    } catch {
      // Ignore cancellation errors on shutdown
    }
  }

  state.signalCleanup?.();

  if (globalThis.__sasyam_local_notification_scheduler__ === state) {
    globalThis.__sasyam_local_notification_scheduler__ = undefined;
  }
}

function buildSnapshot(state: InternalSchedulerState): LocalSchedulerSnapshot {
  return {
    running: !state.stopped,
    stopped: state.stopped,
    inFlight: state.inFlight,
    cycleCount: state.cycleCount,
    baseUrl: state.config.baseUrl,
    evaluateIntervalMs: state.config.evaluateIntervalMs,
    deliveryIntervalMs: state.config.deliveryIntervalMs,
    lastRunAt: state.lastRunAt,
    lastCycleKind: state.lastCycleKind,
    lastError: state.lastError,
  };
}

function buildHandle(
  state: InternalSchedulerState,
  alreadyRunning: boolean
): LocalNotificationSchedulerHandle {
  return {
    started: true,
    alreadyRunning,
    triggerNow: (kind = 'EVALUATE_AND_DELIVER') => executeSchedulerCycle(state, kind),
    stop: () => stopSchedulerState(state),
    getSnapshot: () => buildSnapshot(state),
  };
}

/**
 * Starts the server-only local development notification scheduler once per Node.js process.
 * Guards against:
 * - Production / non-development execution (`NODE_ENV !== 'development'`)
 * - Missing `ENABLE_LOCAL_NOTIFICATION_SCHEDULER=true`
 * - Missing `CRON_SECRET`
 * - Duplicate instances across Next.js hot reloads (via `globalThis` singleton)
 */
export function startLocalNotificationSchedulerIfEnabled(options: {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: LocalSchedulerFetch;
  logger?: LocalSchedulerLogger;
  allowShutdownSignals?: boolean;
  enforceMinIntervals?: boolean;
} = {}): LocalNotificationSchedulerHandle {
  const env = options.env ?? process.env;
  const logger = options.logger ?? defaultLogger;

  const existing = globalThis.__sasyam_local_notification_scheduler__;
  if (existing && !existing.stopped) {
    return buildHandle(existing, true);
  }

  const config = parseLocalSchedulerConfig(env, {
    logger,
    enforceMinIntervals: options.enforceMinIntervals,
  });

  if (!config.enabled) {
    if (isLocalNotificationSchedulerEnabled(env) && config.reason) {
      logger.warn(`[LocalScheduler] Not started: ${config.reason}`);
    }
    return {
      started: false,
      alreadyRunning: false,
      reason: config.reason,
      triggerNow: async () => ({ skipped: true, reason: 'DISABLED' }),
      stop: async () => {},
      getSnapshot: () => ({
        running: false,
        stopped: true,
        inFlight: false,
        cycleCount: 0,
        baseUrl: config.baseUrl,
        evaluateIntervalMs: config.evaluateIntervalMs,
        deliveryIntervalMs: config.deliveryIntervalMs,
        lastRunAt: null,
        lastCycleKind: null,
        lastError: null,
      }),
    };
  }

  const cronSecret = env.CRON_SECRET!.trim();
  const now = Date.now();
  const state: InternalSchedulerState = {
    id: `local-sched-${now}`,
    config,
    cronSecret,
    fetchImpl: options.fetchImpl ?? ((url, init) => fetch(url, init)),
    logger,
    allowShutdownSignals: options.allowShutdownSignals !== false,
    stopped: false,
    inFlight: false,
    cycleCount: 0,
    nextEvaluateAt: now + config.initialDelayMs,
    nextDeliveryAt: now + config.initialDelayMs,
    lastRunAt: null,
    lastCycleKind: null,
    lastError: null,
    timer: null,
    activeAbortController: null,
    activeRunPromise: null,
    signalCleanup: null,
  };

  globalThis.__sasyam_local_notification_scheduler__ = state;
  registerShutdownHandlers(state);

  logger.info(
    `[LocalScheduler] Enabled for development (${config.baseUrl}, evaluateEvery=${config.evaluateIntervalMs}ms, deliverEvery=${config.deliveryIntervalMs}ms, initialDelay=${config.initialDelayMs}ms).`
  );

  scheduleNextTick(state, config.initialDelayMs);
  return buildHandle(state, false);
}

export async function stopLocalNotificationScheduler(): Promise<void> {
  const existing = globalThis.__sasyam_local_notification_scheduler__;
  if (existing) {
    await stopSchedulerState(existing);
  }
}

export function getLocalNotificationSchedulerSnapshot(): LocalSchedulerSnapshot | null {
  const existing = globalThis.__sasyam_local_notification_scheduler__;
  return existing ? buildSnapshot(existing) : null;
}
