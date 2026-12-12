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

async function lookupConversationParent(conversationId, timeoutMs = 120) {
  const id = typeof conversationId === 'string' ? conversationId.trim() : '';
  const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS || '';
  const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN || '';
  if (!id || !lsAddress || !csrfToken) return null;

  try {
    const baseUrl = /^https?:\/\//i.test(lsAddress) ? lsAddress : `http://${lsAddress}`;
    const res = await fetch(`${baseUrl}/product.v1.ConversationService/GetConversation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrfToken,
      },
      body: JSON.stringify({ conversationId: id }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;

    const data = await res.json();
    const meta = data && typeof data.metadata === 'object' ? data.metadata : null;
    if (!meta) return null;

    const parentConversationId =
      typeof meta.parentConversationId === 'string' ? meta.parentConversationId.trim() : '';
    const rootConversationId =
      typeof meta.rootConversationId === 'string' ? meta.rootConversationId.trim() : '';
    const isSubagent = Boolean(
      (parentConversationId && parentConversationId !== id) ||
        (rootConversationId && rootConversationId !== id),
    );

    return {
      parentConversationId: parentConversationId || null,
      rootConversationId: rootConversationId || null,
      isSubagent,
    };
  } catch {
    // Strictly fail open: never delay or break Antigravity's Stop hook.
    return null;
  }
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
    if (
      hookEventName === 'Stop' &&
      typeof payload.conversationId === 'string' &&
      payload.conversationId.trim() &&
      payload.terminationReason !== 'USER_CANCELED' &&
      payload.fullyIdle !== false
    ) {
      const parentInfo = await lookupConversationParent(payload.conversationId);
      if (parentInfo) {
        if (parentInfo.parentConversationId) {
          payload.parentConversationId = parentInfo.parentConversationId;
        }
        if (parentInfo.rootConversationId) {
          payload.rootConversationId = parentInfo.rootConversationId;
        }
        if (parentInfo.isSubagent) {
          payload.isSubagent = true;
        }
      }
    }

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
