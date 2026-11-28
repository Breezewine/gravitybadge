import fs from 'node:fs';
import net from 'node:net';

const DEFAULT_PIPE = '\\\\.\\pipe\\gravitybadge-ipc';
const CONNECT_TIMEOUT_MS = 150;

function getArgValue(flag, fallback = '') {
  const index = process.argv.indexOf(flag);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : fallback;
}

function readToken() {
  const tokenPath = getArgValue('--token-file', process.env.GRAVITYBADGE_TOKEN_FILE);
  if (!tokenPath) return '';
  try {
    const token = fs.readFileSync(tokenPath, 'utf8').trim();
    return /^[A-Za-z0-9_-]{43,128}$/.test(token) ? token : '';
  } catch {
    return '';
  }
}

function readStdinSyncSafe() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function sendHookEvent(message, pipeName, authToken) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {}
      resolve();
    };

    const socket = net.createConnection(pipeName, () => {
      try {
      socket.write(`${JSON.stringify({ ...message, authToken })}\n`, 'utf8', finish);
      } catch {
        finish();
      }
    });

    const timer = setTimeout(finish, CONNECT_TIMEOUT_MS);
    socket.on('error', finish);
  });
}

async function main() {
  const pipeName = getArgValue('--pipe', process.env.GRAVITYBADGE_PIPE || DEFAULT_PIPE);
  const authToken = readToken();
  const raw = readStdinSyncSafe();
  let payload = {};
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }
  }

  const hookEventName = payload.hookEventName || 'Stop';

  if (payload && typeof payload === 'object' && Object.keys(payload).length > 0) {
    await sendHookEvent({
      type: 'hook-event',
      hookEventName,
      payload,
      sentAt: new Date().toISOString(),
    }, pipeName, authToken);
  }

  if (hookEventName === 'PreInvocation') {
    process.stdout.write('{}\n');
  } else {
    process.stdout.write('{"decision":"allow"}\n');
  }
}

main().catch(() => {
  process.stdout.write('{"decision":"allow"}\n');
});
