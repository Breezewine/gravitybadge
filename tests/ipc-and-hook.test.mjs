import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createIpcServer, sendPipeCommand } from '../daemon/ipc-server.mjs';
import { UnreadStateMachine } from '../daemon/state-machine.mjs';

const EMIT_SCRIPT = path.resolve('plugin', 'bin', 'emit-event.mjs');

test('emit-event.mjs fails open cleanly when daemon pipe is offline', () => {
  const offlinePipe = `\\\\.\\pipe\\gravitybadge-offline-${process.pid}-${Date.now()}`;
  const start = Date.now();
  const res = spawnSync(process.execPath, [EMIT_SCRIPT], {
    input: JSON.stringify({
      hookEventName: 'Stop',
      conversationId: 'offline-conv',
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
    }),
    env: { ...process.env, GRAVITYBADGE_PIPE: offlinePipe },
    encoding: 'utf8',
    windowsHide: true,
  });
  const elapsed = Date.now() - start;

  assert.equal(res.status, 0);
  assert.deepEqual(JSON.parse(res.stdout.trim()), { decision: 'allow' });
  assert.ok(elapsed < 1500, `Expected fast fail-open exit, took ${elapsed}ms`);
});

test('IPC server receives Stop and PreInvocation from emit-event.mjs and updates state machine', async () => {
  const pipeName = `\\\\.\\pipe\\gravitybadge-test-${process.pid}-${Date.now()}`;
  const sm = new UnreadStateMachine();

  const ipc = createIpcServer({
    pipeName,
    onHookEvent(msg) {
      if (msg.hookEventName === 'PreInvocation') {
        sm.handlePreInvocation(msg.payload);
      } else {
        sm.handleStop(msg.payload);
      }
    },
    onWindowState(msg) {
      sm.handleWindowFocus(msg);
    },
    onCommand(msg) {
      if (msg.action === 'status') {
        return { ok: true, state: sm.getSnapshot() };
      }
      if (msg.action === 'clear') {
        sm.clearAll();
        return { ok: true, state: sm.getSnapshot() };
      }
      return { ok: false };
    },
  });

  await ipc.start();
  try {
    const stopRes = spawnSync(process.execPath, [EMIT_SCRIPT], {
      input: JSON.stringify({
        hookEventName: 'Stop',
        conversationId: 'pipe-conv-1',
        terminationReason: 'NO_TOOL_CALL',
        fullyIdle: true,
      }),
      env: { ...process.env, GRAVITYBADGE_PIPE: pipeName },
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(stopRes.status, 0);
    assert.deepEqual(JSON.parse(stopRes.stdout.trim()), { decision: 'allow' });

    const status1 = await sendPipeCommand(pipeName, { type: 'cmd', action: 'status' });
    assert.equal(status1.ok, true);
    assert.equal(status1.state.count, 1);

    const preRes = spawnSync(process.execPath, [EMIT_SCRIPT], {
      input: JSON.stringify({
        hookEventName: 'PreInvocation',
        conversationId: 'pipe-conv-1',
      }),
      env: { ...process.env, GRAVITYBADGE_PIPE: pipeName },
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(preRes.status, 0);
    assert.deepEqual(JSON.parse(preRes.stdout.trim()), {});

    const status2 = await sendPipeCommand(pipeName, { type: 'cmd', action: 'status' });
    assert.equal(status2.state.count, 0);
  } finally {
    await ipc.stop();
  }
});

test('authenticated IPC rejects unauthorized commands and accepts the token', async () => {
  const pipeName = `\\\\.\\pipe\\gravitybadge-auth-${process.pid}-${Date.now()}`;
  const authToken = 'a'.repeat(43);
  const ipc = createIpcServer({
    pipeName,
    authToken,
    onCommand(msg) {
      return { ok: msg.action === 'ping' };
    },
  });

  await ipc.start();
  try {
    const unauthorized = await sendPipeCommand(pipeName, { type: 'cmd', action: 'ping' });
    assert.deepEqual(unauthorized, { ok: false, error: 'unauthorized' });

    const authorized = await sendPipeCommand(pipeName, { type: 'cmd', action: 'ping' }, 1500, authToken);
    assert.deepEqual(authorized, { ok: true });
  } finally {
    await ipc.stop();
  }
});
