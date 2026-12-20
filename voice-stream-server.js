const http = require('http');
const { loadEnvConfig } = require('@next/env');
const { attachSarvamRealtimeProxy } = require('./lib/voice/realtime-proxy');

loadEnvConfig(process.cwd());

const port = Number(process.env.VOICE_STREAM_PORT || 3010);
const appPort = Number(process.env.PORT || 3000);
const host = process.env.VOICE_STREAM_HOST || '127.0.0.1';
const allowedOrigins = (
  process.env.VOICE_STREAM_ALLOWED_ORIGINS ||
  `http://localhost:${appPort},http://127.0.0.1:${appPort}`
)
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const server = http.createServer((_request, response) => {
  response.writeHead(404);
  response.end('Not Found');
});

attachSarvamRealtimeProxy(server, { allowedOrigins });
server.listen(port, host, () => {
  console.log(`> Voice streaming relay listening on ws://${host}:${port}`);
});

server.on('error', (error) => {
  console.error('Failed to start the voice streaming relay:', error);
  process.exitCode = 1;
});
