import fs from 'node:fs';

const CANCEL_PATTERN =
  /Cancel requested for cascade ([0-9a-f-]+) \(kill_background_tasks=(true|false)\)/i;

export function startCancelWatcher(logPath, onCancel, intervalMs = 300) {
  let offset = 0;
  let pending = '';
  let fileIdentity = '';
  let stopped = false;

  function getFileIdentity(stat) {
    return `${stat.dev}:${stat.ino}`;
  }

  function readNewLines() {
    if (stopped || !logPath || !fs.existsSync(logPath)) {
      return;
    }

    let stat;
    try {
      stat = fs.statSync(logPath);
    } catch {
      return;
    }

    const nextIdentity = getFileIdentity(stat);
    if (fileIdentity === '') {
      // First attach: start tailing from current EOF
      offset = stat.size;
      pending = '';
      fileIdentity = nextIdentity;
      return;
    }

    if (nextIdentity !== fileIdentity || stat.size < offset) {
      // File rotated or truncated: read from beginning
      offset = 0;
      pending = '';
      fileIdentity = nextIdentity;
    }

    if (stat.size === offset) {
      return;
    }

    let chunk = '';
    try {
      const handle = fs.openSync(logPath, 'r');
      try {
        const buffer = Buffer.alloc(stat.size - offset);
        const bytesRead = fs.readSync(handle, buffer, 0, buffer.length, offset);
        chunk = buffer.subarray(0, bytesRead).toString('utf8');
        offset += bytesRead;
      } finally {
        fs.closeSync(handle);
      }
    } catch {
      return;
    }

    const lines = `${pending}${chunk}`.split(/\r?\n/);
    pending = lines.pop() || '';

    for (const line of lines) {
      const match = line.match(CANCEL_PATTERN);
      if (match) {
        onCancel({
          conversationId: match[1],
          killBackgroundTasks: match[2].toLowerCase() === 'true',
        });
      }
    }
  }

  readNewLines();
  const timer = setInterval(readNewLines, intervalMs);
  timer.unref();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
