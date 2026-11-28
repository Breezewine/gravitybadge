import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startCancelWatcher } from '../daemon/cancel-watcher.mjs';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('startCancelWatcher detects appended cancel lines and handles truncation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-cancel-'));
  const logPath = path.join(tmpDir, 'language_server.log');
  fs.writeFileSync(logPath, 'initial startup line\n', 'utf8');

  const events = [];
  const stop = startCancelWatcher(logPath, (ev) => events.push(ev), 20);

  await sleep(40);
  fs.appendFileSync(
    logPath,
    'Cancel requested for cascade 5190bb3e-fb60-4115-8897-df8bb864a11f (kill_background_tasks=true)\n',
    'utf8',
  );
  await sleep(70);

  // Simulate truncation / log rotation with partial line then completion
  fs.writeFileSync(logPath, 'Cancel requested for cascade aaaaaaaa-bbbb-cccc-dddd-', 'utf8');
  await sleep(50);
  fs.appendFileSync(logPath, 'eeeeeeeeeeee (kill_background_tasks=false)\n', 'utf8');
  await sleep(70);

  stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });

  assert.deepEqual(events, [
    {
      conversationId: '5190bb3e-fb60-4115-8897-df8bb864a11f',
      killBackgroundTasks: true,
    },
    {
      conversationId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      killBackgroundTasks: false,
    },
  ]);
});
