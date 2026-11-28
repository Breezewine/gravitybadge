import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createIpcServer } from '../daemon/ipc-server.mjs';
import { InspectBridge, findInspectTarget } from '../daemon/inspect-bridge.mjs';
import { findInstalledAntigravityExe } from '../daemon/win32-persistence.mjs';

const INSPECT_HOST = '127.0.0.1';
const INSPECT_PORT = 9241;
const USER_DATA_DIR = path.resolve('tests', '.tmp-e2e-user-data');
const PIPE_NAME = `\\\\.\\pipe\\gravitybadge-e2e-${process.pid}-${Date.now()}`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function killIsolatedTree(pid) {
  if (!pid) return;
  try {
    process.kill(pid, 0);
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
  } catch {}
}

async function cleanupDir(dir) {
  for (let i = 0; i < 8; i++) {
    if (!fs.existsSync(dir)) return true;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return true;
    } catch {
      await sleep(300);
    }
  }
  return !fs.existsSync(dir);
}

async function main() {
  const exePath = findInstalledAntigravityExe('auto');
  assert.ok(exePath, 'Antigravity.exe must be installed to run E2E inspect bridge test');

  await cleanupDir(USER_DATA_DIR);
  fs.mkdirSync(USER_DATA_DIR, { recursive: true });

  const windowStates = [];
  const ipc = createIpcServer({
    pipeName: PIPE_NAME,
    onWindowState(msg) {
      windowStates.push(msg);
    },
  });
  await ipc.start();

  const bridge = new InspectBridge({
    inspectHost: INSPECT_HOST,
    inspectPort: INSPECT_PORT,
    pipeName: PIPE_NAME,
    onLog: () => {},
  });

  let child = null;
  try {
    child = spawn(
      exePath,
      [`--user-data-dir=${USER_DATA_DIR}`, `--inspect=${INSPECT_HOST}:${INSPECT_PORT}`],
      { stdio: 'ignore', windowsHide: false },
    );

    let target = null;
    for (let i = 0; i < 40; i++) {
      target = await findInspectTarget(INSPECT_HOST, INSPECT_PORT, 500);
      if (target) break;
      await sleep(300);
    }
    assert.ok(target, 'Isolated Antigravity inspector target did not open');

    bridge.start();
    for (let i = 0; i < 30; i++) {
      if (bridge.bridgeInstalled && bridge.lastRemoteStatus?.windowCount > 0) break;
      await sleep(250);
    }
    assert.equal(bridge.bridgeInstalled, true, 'InspectBridge should be installed in main process');

    // Wait for window to appear if BaseWindow opened slightly after inspector
    for (let i = 0; i < 30; i++) {
      const st = await bridge.refreshRemoteStatus();
      if ((st.remoteStatus?.windowCount || 0) > 0) break;
      await sleep(250);
    }
    assert.ok((bridge.lastRemoteStatus?.windowCount || 0) >= 1, 'Expected at least 1 Antigravity BaseWindow');

    // Test top-left 1, top-left 2, overlay 9+, and clear 0
    const res1 = await bridge.applyBadge(1, 'top-left');
    assert.equal(res1.ok, true);
    assert.equal(res1.label, '1');

    const res2 = await bridge.applyBadge(2, 'top-left');
    assert.equal(res2.ok, true);
    assert.equal(res2.label, '2');

    const res9 = await bridge.applyBadge(10, 'overlay');
    assert.equal(res9.ok, true);
    assert.equal(res9.label, '9+');

    const res0 = await bridge.applyBadge(0, 'top-left');
    assert.equal(res0.ok, true);

    await sleep(300);
    assert.ok(windowStates.length >= 1, 'Expected at least 1 window-state push over Named Pipe');

    const disposed = await bridge.disposeRemote();
    assert.equal(disposed.ok, true);

    console.log(
      JSON.stringify(
        {
          ok: true,
          windowCount: bridge.lastRemoteStatus?.windowCount,
          windowStatesReceived: windowStates.length,
          res1,
          res2,
          res9,
          res0,
        },
        null,
        2,
      ),
    );
  } finally {
    await bridge.stop({ restoreRemote: false });
    await ipc.stop();
    killIsolatedTree(child?.pid);
    await sleep(400);
    await cleanupDir(USER_DATA_DIR);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
