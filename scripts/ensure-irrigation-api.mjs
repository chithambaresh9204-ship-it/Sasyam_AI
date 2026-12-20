import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';

const host = process.env.SMART_IRRIGATION_API_HOST || '127.0.0.1';
const probeHost = host === '0.0.0.0' ? '127.0.0.1' : host;
const port = Number(process.env.SMART_IRRIGATION_API_PORT || 8000);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('[api] SMART_IRRIGATION_API_PORT must be an integer from 1 to 65535.');
  process.exit(1);
}

async function isHealthyApi() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1500);
  try {
    const response = await fetch(`http://${probeHost}:${port}/health`, {
      signal: controller.signal,
    });
    if (!response.ok) return false;
    const health = await response.json();
    return health.service === 'Smart Irrigation API' && health.status === 'healthy';
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

function isPortOccupied() {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: probeHost, port });
    socket.setTimeout(800);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

if (await isHealthyApi()) {
  console.log(`[api] Reusing healthy Smart Irrigation API at http://${probeHost}:${port}.`);
  process.exit(0);
}

if (await isPortOccupied()) {
  console.error(
    `[api] Port ${port} is occupied by a service that did not identify itself as the healthy Smart Irrigation API. ` +
    'It was left untouched. Inspect the listener, or set SMART_IRRIGATION_API_PORT and update both API base URLs.'
  );
  process.exit(1);
}

const pythonProbe = 'import fastapi, uvicorn, sys; print(sys.executable); print(f"{sys.version_info.major}.{sys.version_info.minor}")';

function probePython(command, prefixArgs = []) {
  const result = spawnSync(command, [...prefixArgs, '-c', pythonProbe], {
    cwd: process.cwd(),
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.status !== 0) return null;
  const [executable, version] = result.stdout.trim().split(/\r?\n/);
  if (version !== '3.13') return null;
  return { command, prefixArgs, executable, version };
}

function resolvePython() {
  if (process.env.PYTHON) {
    const configured = probePython(process.env.PYTHON);
    if (configured) return configured;
    throw new Error(
      `PYTHON="${process.env.PYTHON}" must be Python 3.13 with FastAPI and Uvicorn installed. ` +
      'Install the project requirements in that interpreter or unset PYTHON.'
    );
  }

  const venvPython = process.platform === 'win32'
    ? path.join(process.cwd(), '.venv', 'Scripts', 'python.exe')
    : path.join(process.cwd(), '.venv', 'bin', 'python');
  const venv = probePython(venvPython);
  if (venv) return venv;

  if (process.platform === 'win32') {
    const python313 = probePython('py', ['-3.13']);
    if (python313) {
      console.warn(
        `[api] Project venv is not Python 3.13 with FastAPI/Uvicorn; using Python 3.13 at ${python313.executable}.`
      );
      return python313;
    }
  }

  for (const command of process.platform === 'win32' ? ['python'] : ['python3', 'python']) {
    const candidate = probePython(command);
    if (candidate) return candidate;
  }

  throw new Error(
    'No Python interpreter with FastAPI and Uvicorn was found. ' +
    'Create the documented Python 3.13 venv and install requirements.txt.'
  );
}

let python;
try {
  python = resolvePython();
} catch (error) {
  console.error(`[api] ${error.message}`);
  process.exit(1);
}

const server = spawn(
  python.command,
  [...python.prefixArgs, '-m', 'uvicorn', 'smart_irrigation_api:app', '--host', host, '--port', String(port)],
  { cwd: process.cwd(), stdio: 'inherit' }
);

console.log(`[api] Starting with ${python.executable}.`);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (!server.killed) server.kill(signal);
  });
}

server.once('error', (error) => {
  console.error(`[api] Could not start Uvicorn with "${python}": ${error.message}`);
  process.exitCode = 1;
});

server.once('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exitCode = code ?? 1;
});
