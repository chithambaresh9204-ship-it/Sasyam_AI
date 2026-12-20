const { WebSocket, WebSocketServer } = require('ws');
const { validateRealtimeSession, checkRealtimeRateLimit } = require('./realtime-auth');

const STREAM_PATH = '/api/voice/realtime';
const MAX_CLIENT_MESSAGE_BYTES = 24 * 1024;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_CONCURRENT_PER_USER = 3;
const AGRICULTURE_KEYTERMS = ['irrigation', 'soil moisture', 'sugarcane', 'paddy', 'cotton', 'pump', 'motor'];

function getSarvamUrl() {
  const baseUrl = new URL(process.env.SARVAM_BASE_URL || 'https://api.sarvam.ai/v1');
  baseUrl.protocol = baseUrl.protocol === 'http:' ? 'ws:' : 'wss:';
  baseUrl.pathname = `${baseUrl.pathname.replace(/\/v1\/?$/, '').replace(/\/+$/, '')}/speech-to-text-realtime/ws`;
  baseUrl.search = new URLSearchParams({
    language_code: 'auto',
    model: 'saaras:v4',
    stream_type: 'fast',
    mode: 'transcribe',
    encoding: 'linear16',
    sample_rate: '16000',
    keyterms: JSON.stringify(AGRICULTURE_KEYTERMS),
  }).toString();
  return baseUrl;
}

function rejectUpgrade(socket, statusCode, message, extraHeaders = {}) {
  if (socket.destroyed || !socket.writable) return;
  const headerLines = Object.entries(extraHeaders)
    .map(([k, v]) => `${k}: ${v}\r\n`)
    .join('');
  socket.write(`HTTP/1.1 ${statusCode} ${message}\r\n${headerLines}Connection: close\r\n\r\n`);
  socket.destroy();
}

function getMaxConcurrentPerUser(overrideMax) {
  if (Number.isFinite(overrideMax) && overrideMax > 0) return Math.floor(overrideMax);
  const envVal = Number(process.env.SARVAM_REALTIME_MAX_CONCURRENT_PER_USER);
  return Number.isFinite(envVal) && envVal > 0 ? Math.floor(envVal) : DEFAULT_MAX_CONCURRENT_PER_USER;
}

function closeUpstreamSafely(upstream, code = 1000, reason = 'Client disconnected') {
  if (!upstream) return;
  try {
    if (upstream.readyState === WebSocket.OPEN) {
      upstream.close(code, reason);
    } else if (upstream.readyState === WebSocket.CONNECTING) {
      upstream.terminate();
    }
  } catch {
    // Ignore already-closing socket errors
  }
}

function attachSarvamRealtimeProxy(
  server,
  {
    allowedOrigins = [],
    authenticateUpgrade = validateRealtimeSession,
    checkRateLimit = checkRealtimeRateLimit,
    maxConcurrentPerUser,
    upstreamTimeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS,
  } = {}
) {
  const clients = new WebSocketServer({ noServer: true, maxPayload: MAX_CLIENT_MESSAGE_BYTES });
  const activeConnectionsByFarmer = new Map();

  server.on('upgrade', async (request, socket, head) => {
    let requestUrl;
    try {
      requestUrl = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    if (requestUrl.pathname !== STREAM_PATH) return;

    const origin = request.headers.origin;
    if (origin) {
      try {
        const allowed = allowedOrigins.length
          ? allowedOrigins.includes(origin)
          : new URL(origin).host === request.headers.host;
        if (!allowed) {
          rejectUpgrade(socket, 403, 'Forbidden');
          return;
        }
      } catch {
        rejectUpgrade(socket, 403, 'Forbidden');
        return;
      }
    }

    let authSession = null;
    try {
      authSession = await authenticateUpgrade(request);
    } catch {
      rejectUpgrade(socket, 500, 'Internal Server Error');
      return;
    }

    if (socket.destroyed || !socket.writable) return;

    if (!authSession || !authSession.farmerId) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }

    let rateLimit;
    try {
      rateLimit = await checkRateLimit(authSession.farmerId);
    } catch {
      rejectUpgrade(socket, 500, 'Internal Server Error');
      return;
    }

    if (socket.destroyed || !socket.writable) return;

    if (!rateLimit || !rateLimit.allowed) {
      const retryAfter = Math.max(1, Number(rateLimit?.retryAfterSeconds) || 1);
      rejectUpgrade(socket, 429, 'Too Many Requests', { 'Retry-After': String(retryAfter) });
      return;
    }

    const maxConcurrent = getMaxConcurrentPerUser(maxConcurrentPerUser);
    const currentActive = activeConnectionsByFarmer.get(authSession.farmerId) || 0;
    if (currentActive >= maxConcurrent) {
      rejectUpgrade(socket, 429, 'Too Many Requests', { 'Retry-After': '5' });
      return;
    }

    if (!(process.env.SARVAM_API_KEY || '').trim()) {
      rejectUpgrade(socket, 503, 'Speech Service Not Configured');
      return;
    }

    activeConnectionsByFarmer.set(authSession.farmerId, currentActive + 1);
    let slotReleased = false;
    const releaseSlot = () => {
      if (slotReleased) return;
      slotReleased = true;
      const cur = activeConnectionsByFarmer.get(authSession.farmerId) || 0;
      if (cur <= 1) activeConnectionsByFarmer.delete(authSession.farmerId);
      else activeConnectionsByFarmer.set(authSession.farmerId, cur - 1);
    };

    socket.once('close', releaseSlot);

    try {
      clients.handleUpgrade(request, socket, head, (client) => {
        client.farmerId = authSession.farmerId;
        client.once('close', releaseSlot);
        clients.emit('connection', client, request);
      });
    } catch {
      releaseSlot();
      rejectUpgrade(socket, 500, 'Internal Server Error');
    }
  });

  clients.on('connection', (client) => {
    let upstream;
    let connectTimer = null;
    try {
      upstream = new WebSocket(getSarvamUrl(), {
        headers: { 'api-subscription-key': process.env.SARVAM_API_KEY.trim() },
        maxPayload: MAX_CLIENT_MESSAGE_BYTES,
      });
    } catch {
      client.close(1011, 'Unable to start transcription');
      console.error('[Sarvam realtime STT] Could not create provider connection.');
      return;
    }

    let providerReady = false;
    const sendClientError = (message) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(JSON.stringify({ event: 'error', message }));
      }
    };

    connectTimer = setTimeout(() => {
      if (!providerReady) {
        sendClientError('Speech transcription service timed out.');
        closeUpstreamSafely(upstream, 1000, 'Upstream connection timeout');
        if (client.readyState === WebSocket.OPEN) {
          client.close(1011, 'Transcription service timeout');
        }
      }
    }, upstreamTimeoutMs);

    upstream.on('open', () => {
      providerReady = true;
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      if (client.readyState === WebSocket.OPEN) {
        client.send(JSON.stringify({ event: 'ready' }));
      } else {
        closeUpstreamSafely(upstream, 1000, 'Client already closed');
      }
    });

    upstream.on('message', (data, isBinary) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(data, { binary: isBinary });
      }
    });

    upstream.on('error', (error) => {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      console.error('[Sarvam realtime STT] Provider connection failed:', error?.message || 'unknown error');
      sendClientError('Could not connect to the speech transcription service.');
      if (client.readyState === WebSocket.OPEN) client.close(1011, 'Transcription service unavailable');
    });

    upstream.on('close', (code) => {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      if (client.readyState === WebSocket.OPEN) {
        if (code !== 1000) sendClientError('Speech transcription service ended unexpectedly.');
        client.close(code === 1000 ? 1000 : 1011, 'Transcription session ended');
      }
    });

    client.on('message', (rawMessage) => {
      if (!providerReady || upstream.readyState !== WebSocket.OPEN) {
        sendClientError('Speech transcription service is still connecting.');
        client.close(1011, 'Provider is not ready');
        return;
      }

      let message;
      try {
        message = JSON.parse(rawMessage.toString());
      } catch {
        sendClientError('Invalid audio stream message.');
        client.close(1008, 'Invalid message');
        return;
      }

      if (
        message.event === 'audio_input' &&
        typeof message.audio === 'string' &&
        message.audio.length <= MAX_CLIENT_MESSAGE_BYTES
      ) {
        upstream.send(JSON.stringify(message));
      } else if (message.event === 'end' || message.event === 'ping') {
        upstream.send(JSON.stringify({ event: message.event }));
      } else {
        sendClientError('Unsupported or oversized audio stream message.');
        client.close(1008, 'Invalid message');
      }
    });

    client.on('close', () => {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      closeUpstreamSafely(upstream, 1000, 'Client disconnected');
    });

    client.on('error', (error) => {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      console.warn('[Sarvam realtime STT] Client connection ended:', error?.message || 'unknown error');
      closeUpstreamSafely(upstream, 1000, 'Client connection ended');
    });
  });

  return clients;
}

module.exports = { attachSarvamRealtimeProxy };
