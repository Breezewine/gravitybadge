import net from 'node:net';

export const MAX_IPC_LINE_BYTES = 256 * 1024;
export const MAX_IPC_BUFFER_BYTES = 512 * 1024;

export function sendPipeCommand(pipeName, message, timeoutMs = 1500, authToken = '') {
  return new Promise((resolve, reject) => {
    let settled = false;
    let buffer = '';

    const finish = (err, data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {}
      if (err) reject(err);
      else resolve(data);
    };

    const socket = net.createConnection(pipeName, () => {
      const payload = authToken ? { ...message, authToken } : message;
      const line = `${JSON.stringify(payload)}\n`;
      if (Buffer.byteLength(line, 'utf8') > MAX_IPC_LINE_BYTES) {
        finish(new Error('IPC message too large'));
        return;
      }
      socket.write(line, 'utf8');
    });

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const nlIdx = buffer.indexOf('\n');
      if (nlIdx !== -1) {
        const line = buffer.slice(0, nlIdx).trim();
        try {
          finish(null, line ? JSON.parse(line) : { ok: true });
        } catch (err) {
          finish(err);
        }
      }
    });

    socket.on('end', () => {
      if (!settled) {
        const trimmed = buffer.trim();
        if (trimmed) {
          try {
            finish(null, JSON.parse(trimmed));
          } catch (err) {
            finish(err);
          }
        } else {
          finish(null, { ok: true });
        }
      }
    });

    socket.on('error', (err) => finish(err));

    const timer = setTimeout(() => {
      finish(new Error(`Pipe command timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
}

export function createIpcServer({
  pipeName,
  authToken = '',
  onHookEvent,
  onWindowState,
  onCommand,
  onError,
}) {
  const server = net.createServer((socket) => {
    let buffer = '';
    let closed = false;
    socket.setTimeout(5000, () => socket.destroy());

    socket.on('data', async (chunk) => {
      if (closed) return;
      if (Buffer.byteLength(buffer, 'utf8') + chunk.length > MAX_IPC_BUFFER_BYTES) {
        closed = true;
        socket.destroy();
        return;
      }
      buffer += chunk.toString('utf8');
      let nlIdx;
      while ((nlIdx = buffer.indexOf('\n')) !== -1) {
        const rawLine = buffer.slice(0, nlIdx).trim();
        buffer = buffer.slice(nlIdx + 1);
        if (!rawLine) continue;
        if (Buffer.byteLength(rawLine, 'utf8') > MAX_IPC_LINE_BYTES) {
          socket.write(`${JSON.stringify({ ok: false, error: 'message_too_large' })}\n`);
          closed = true;
          socket.destroy();
          return;
        }

        let msg;
        try {
          msg = JSON.parse(rawLine);
        } catch {
          socket.write(`${JSON.stringify({ ok: false, error: 'invalid_json' })}\n`);
          continue;
        }

        if (authToken && msg.authToken !== authToken) {
          socket.write(`${JSON.stringify({ ok: false, error: 'unauthorized' })}\n`);
          closed = true;
          socket.destroy();
          return;
        }
        if (authToken && Object.prototype.hasOwnProperty.call(msg, 'authToken')) {
          delete msg.authToken;
        }

        try {
          if (msg.type === 'hook-event') {
            if (onHookEvent) await onHookEvent(msg);
          } else if (msg.type === 'window-state') {
            if (onWindowState) await onWindowState(msg);
          } else if (msg.type === 'cmd') {
            const resp = onCommand ? await onCommand(msg) : { ok: true };
            socket.write(`${JSON.stringify(resp ?? { ok: true })}\n`);
          } else {
            socket.write(`${JSON.stringify({ ok: false, error: 'unknown_message_type' })}\n`);
          }
        } catch (err) {
          if (onError) onError(err);
          if (msg.type === 'cmd') {
            socket.write(`${JSON.stringify({ ok: false, error: String(err) })}\n`);
          }
        }
      }
    });

    socket.on('error', () => {
      // Ignore client disconnects
    });
  });

  return {
    server,
    start() {
      return new Promise((resolve, reject) => {
        const onErr = (err) => {
          server.off('listening', onListen);
          reject(err);
        };
        const onListen = () => {
          server.off('error', onErr);
          resolve();
        };
        server.once('error', onErr);
        server.once('listening', onListen);
        server.listen(pipeName);
      });
    },
    stop() {
      return new Promise((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
