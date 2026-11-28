import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeShortcutArguments,
  removeInspectFromArguments,
  buildRelaunchArguments,
} from '../daemon/win32-persistence.mjs';

test('mergeShortcutArguments appends --inspect without disturbing existing flags', () => {
  assert.equal(mergeShortcutArguments('', '127.0.0.1', 9239), '--inspect=127.0.0.1:9239');
  assert.equal(
    mergeShortcutArguments('--remote-debugging-port=0', '127.0.0.1', 9239),
    '--remote-debugging-port=0 --inspect=127.0.0.1:9239',
  );
  assert.equal(
    mergeShortcutArguments('--remote-debugging-port=0 --inspect=127.0.0.1:9239', '127.0.0.1', 9239),
    '--remote-debugging-port=0 --inspect=127.0.0.1:9239',
  );
});

test('removeInspectFromArguments strips only --inspect while preserving other flags', () => {
  assert.equal(
    removeInspectFromArguments('--remote-debugging-port=0 --inspect=127.0.0.1:9239 --proxy-server=http://127.0.0.1:7890'),
    '--remote-debugging-port=0 --proxy-server=http://127.0.0.1:7890',
  );
  assert.equal(removeInspectFromArguments('--inspect=127.0.0.1:9239'), '');
});

test('buildRelaunchArguments preserves user flags and strips transient Chromium and sidecar flags', () => {
  const cmdLine =
    '"C:\\Users\\demo\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe" --import=file:///C:/Users/demo/.gemini/antigravity/lib/node_modules/sidecar_sdk/register_loader.js main.mjs --remote-debugging-port=0 --updated --proxy-server=127.0.0.1:7890 --field-trial-handle=123';
  const args = buildRelaunchArguments(cmdLine, '127.0.0.1', 9239);
  assert.deepEqual(args, [
    '--remote-debugging-port=0',
    '--proxy-server=127.0.0.1:7890',
    '--inspect=127.0.0.1:9239',
  ]);
});

test('buildRelaunchArguments merges shortcut extraArgs like --remote-debugging-port=0 without duplicating', () => {
  const sidecarOnlyCmd =
    'C:\\Users\\demo\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe --import=file:///C:/Users/demo/.gemini/antigravity/lib/node_modules/sidecar_sdk/register_loader.js main.mjs --inspect=127.0.0.1:9239';
  const args = buildRelaunchArguments(
    sidecarOnlyCmd,
    '127.0.0.1',
    9239,
    ['--remote-debugging-port=0', '--inspect=127.0.0.1:9239'],
  );
  assert.deepEqual(args, [
    '--inspect=127.0.0.1:9239',
    '--remote-debugging-port=0',
  ]);
});
