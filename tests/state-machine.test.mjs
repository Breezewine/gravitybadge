import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UnreadStateMachine } from '../daemon/state-machine.mjs';
import { extractConversationIdFromUrl } from '../daemon/inspect-bridge.mjs';

test('extractConversationIdFromUrl matches /c/<uuid> and ignores project-only Home URLs', () => {
  assert.equal(
    extractConversationIdFromUrl(
      'https://127.0.0.1:58830/c/a4159ede-8993-4b7d-8a94-3faf7002e712?project=964e669a-5ea6-4631-b927-b99cbbf48271',
    ),
    'a4159ede-8993-4b7d-8a94-3faf7002e712',
  );
  assert.equal(
    extractConversationIdFromUrl(
      'https://127.0.0.1:58830/?project=964e669a-5ea6-4631-b927-b99cbbf48271',
    ),
    null,
  );
  assert.equal(extractConversationIdFromUrl('https://127.0.0.1:58830/settings'), null);
});

test('UnreadStateMachine enforces +1 per task, exact one-time -1 on entry, and no change on user pause/cancel', () => {
  const sm = new UnreadStateMachine({ clearMode: 'conversation' });

  // User is currently focused on Home (activeConversationId = null) or Conv C
  sm.handleWindowFocus({ focused: true, activeConversationId: null });
  assert.equal(
    sm.handleStop({ conversationId: 'conv-a', terminationReason: 'NO_TOOL_CALL', fullyIdle: true }),
    true,
  );
  assert.equal(sm.getCount(), 1);

  sm.handleWindowFocus({ focused: true, activeConversationId: 'conv-c' });
  assert.equal(
    sm.handleStop({ conversationId: 'conv-b', terminationReason: 'NO_TOOL_CALL', fullyIdle: true }),
    true,
  );
  assert.equal(sm.getCount(), 2);

  // User cancels Conv X mid-task -> count must remain 2
  assert.equal(
    sm.handleStop({ conversationId: 'conv-x', terminationReason: 'USER_CANCELED', fullyIdle: true }),
    false,
  );
  assert.equal(sm.getCount(), 2);

  // Cancel log arrives before or after a stray Stop on Conv X -> suppressed/rolled back, count stays 2
  assert.equal(sm.handleCancel({ conversationId: 'conv-x' }), false);
  assert.equal(
    sm.handleStop({ conversationId: 'conv-x', terminationReason: 'NO_TOOL_CALL', fullyIdle: true }),
    false,
  );
  assert.equal(sm.getCount(), 2);

  assert.equal(
    sm.handleStop({ conversationId: 'conv-y', terminationReason: 'NO_TOOL_CALL', fullyIdle: true }),
    true,
  );
  assert.equal(sm.getCount(), 3);
  assert.equal(sm.handleCancel({ conversationId: 'conv-y' }), true); // immediate rollback
  assert.equal(sm.getCount(), 2);

  // Clicking into Conv A (1st time) -> 2 -> 1
  assert.equal(sm.handleWindowFocus({ focused: true, activeConversationId: 'conv-a' }), true);
  assert.equal(sm.getCount(), 1);

  // Clicking into Conv C then back into Conv A (2nd and 3rd times) -> MUST stay 1
  assert.equal(sm.handleWindowFocus({ focused: true, activeConversationId: 'conv-c' }), false);
  assert.equal(sm.handleWindowFocus({ focused: true, activeConversationId: 'conv-a' }), false);
  assert.equal(sm.handleWindowFocus({ focused: true, activeConversationId: 'conv-c' }), false);
  assert.equal(sm.handleWindowFocus({ focused: true, activeConversationId: 'conv-a' }), false);
  assert.equal(sm.getCount(), 1);

  // Visiting Home (null) -> MUST stay 1 (Conv B still unread)
  assert.equal(sm.handleWindowFocus({ focused: true, activeConversationId: null }), false);
  assert.equal(sm.getCount(), 1);

  // Clicking into Conv B (1st time) -> 1 -> 0; 2nd time stays 0
  assert.equal(sm.handleWindowFocus({ focused: true, activeConversationId: 'conv-b' }), true);
  assert.equal(sm.getCount(), 0);
  assert.equal(sm.handleWindowFocus({ focused: true, activeConversationId: 'conv-b' }), false);
  assert.equal(sm.getCount(), 0);

  // After Conv A finishes a NEW task while user is in Conv C -> 0 -> 1 again
  sm.handleWindowFocus({ focused: true, activeConversationId: 'conv-c' });
  assert.equal(
    sm.handleStop({ conversationId: 'conv-a', terminationReason: 'NO_TOOL_CALL', fullyIdle: true }),
    true,
  );
  assert.equal(sm.getCount(), 1);

  // After a fresh PreInvocation on Conv X, a real completion counts +1 -> 2
  sm.handlePreInvocation({ conversationId: 'conv-x' });
  assert.equal(
    sm.handleStop({ conversationId: 'conv-x', terminationReason: 'NO_TOOL_CALL', fullyIdle: true }),
    true,
  );
  assert.equal(sm.getCount(), 2);
});

test('UnreadStateMachine suppresses badge when staying on active conversation and clears on refocus', () => {
  const sm = new UnreadStateMachine({ clearMode: 'conversation' });

  // Case A: User is focused and staying on Conv A when Conv A finishes -> badge stays 0
  sm.handleWindowFocus({ focused: true, activeConversationId: 'conv-a' });
  assert.equal(
    sm.handleStop({ conversationId: 'conv-a', terminationReason: 'NO_TOOL_CALL', fullyIdle: true }),
    false,
  );
  assert.equal(sm.getCount(), 0);

  // Case B: User was on Conv A, switched to another app (focused: false), Conv A finishes -> badge becomes 1
  sm.handleWindowFocus({ focused: false, activeConversationId: 'conv-a' });
  assert.equal(
    sm.handleStop({ conversationId: 'conv-a', terminationReason: 'NO_TOOL_CALL', fullyIdle: true }),
    true,
  );
  assert.equal(sm.getCount(), 1);

  // User clicks back to Antigravity (still on Conv A, no need to leave & re-enter) -> badge immediately clears to 0
  assert.equal(
    sm.handleWindowFocus({ focused: true, activeConversationId: 'conv-a' }),
    true,
  );
  assert.equal(sm.getCount(), 0);
});

test('UnreadStateMachine handles all 4 Stop hook scenarios and dedup', () => {
  const sm = new UnreadStateMachine({ clearMode: 'conversation' });

  // 1. normal_completion -> 0 -> 1
  assert.equal(
    sm.handleStop({
      conversationId: 'conv-a',
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
    }),
    true,
  );
  assert.equal(sm.getCount(), 1);
  assert.equal(sm.getBadgeText(), '1');

  // 2. cancelled -> never adds, clears existing
  assert.equal(
    sm.handleStop({
      conversationId: 'conv-cancel',
      terminationReason: 'USER_CANCELED',
      fullyIdle: true,
    }),
    false,
  );
  assert.equal(sm.getCount(), 1);

  sm.unreadMap.set('conv-to-cancel', { firstSeenAt: 'x', lastSeenAt: 'x', addedAtMs: Date.now(), terminationReason: 'NO_TOOL_CALL' });
  assert.equal(sm.getCount(), 2);
  assert.equal(sm.handleCancel({ conversationId: 'conv-to-cancel' }), true);
  assert.equal(sm.getCount(), 1);

  // 3. background_running (fullyIdle=false) -> ignored
  assert.equal(
    sm.handleStop({
      conversationId: 'conv-bg',
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: false,
    }),
    false,
  );
  assert.equal(sm.getCount(), 1);

  // 4. rerun_same_conversation -> deduplicated at 1
  assert.equal(
    sm.handleStop({
      conversationId: 'conv-a',
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
    }),
    false,
  );
  assert.equal(sm.getCount(), 1);

  // Second conversation -> 2; PreInvocation on conv-a clears only conv-a -> 1
  sm.handleStop({
    conversationId: 'conv-b',
    terminationReason: 'NO_TOOL_CALL',
    fullyIdle: true,
  });
  assert.equal(sm.getCount(), 2);
  assert.equal(sm.handlePreInvocation({ conversationId: 'conv-a' }), true);
  assert.equal(sm.getCount(), 1);
  assert.equal(sm.getSnapshot().unreadSessions[0].conversationId, 'conv-b');
});

test('UnreadStateMachine replays live captured Stop events accurately', (t) => {
  const liveLogPath = path.resolve('probe', 'stop-hook', 'antigravitytest-live.jsonl');
  if (!fs.existsSync(liveLogPath)) {
    t.skip('probe fixture not bundled');
    return;
  }
  const lines = fs
    .readFileSync(liveLogPath, 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => JSON.parse(l.replace(/^\uFEFF/, '')));

  const sm = new UnreadStateMachine();
  sm.handleStop(lines[0]);
  assert.equal(sm.getCount(), 1);
  sm.handleStop(lines[1]); // duplicate conversationId
  assert.equal(sm.getCount(), 1);
  sm.handleStop(lines[2]); // second conversationId
  assert.equal(sm.getCount(), 2);
});

test('UnreadStateMachine handles focus clearing, foreground suppression, 9+, and disk persistence', () => {
  const sm = new UnreadStateMachine({ clearMode: 'conversation' });
  sm.handleStop({ conversationId: 'conv-1', terminationReason: 'NO_TOOL_CALL', fullyIdle: true });
  sm.handleStop({ conversationId: 'conv-2', terminationReason: 'NO_TOOL_CALL', fullyIdle: true });
  assert.equal(sm.getCount(), 2);

  // Focusing Antigravity on conv-1 clears only conv-1
  sm.handleWindowFocus({ focused: true, activeConversationId: 'conv-1' });
  assert.equal(sm.getCount(), 1);
  assert.equal(sm.getSnapshot().unreadSessions[0].conversationId, 'conv-2');

  // Stop on currently focused active conversation is suppressed
  sm.handleStop({ conversationId: 'conv-1', terminationReason: 'NO_TOOL_CALL', fullyIdle: true });
  assert.equal(sm.getCount(), 1);

  // Unfocus and push past 9
  sm.handleWindowFocus({ focused: false, activeConversationId: null });
  for (let i = 3; i <= 11; i++) {
    sm.handleStop({ conversationId: `conv-${i}`, terminationReason: 'NO_TOOL_CALL', fullyIdle: true });
  }
  assert.equal(sm.getCount(), 10);
  assert.equal(sm.getBadgeText(), '9+');

  // Persist & reload without prompts/contents
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-sm-'));
  const statePath = path.join(tmpDir, 'state.json');
  assert.equal(sm.saveToDisk(statePath), true);

  const smReloaded = new UnreadStateMachine();
  assert.equal(smReloaded.loadFromDisk(statePath), true);
  assert.equal(smReloaded.getCount(), 10);
  assert.equal(smReloaded.getBadgeText(), '9+');

  // window-focus mode clears all on focus
  smReloaded.updateConfig({ clearMode: 'window-focus' });
  smReloaded.handleWindowFocus({ focused: true, activeConversationId: null });
  assert.equal(smReloaded.getCount(), 0);
  assert.equal(smReloaded.getBadgeText(), '');

  // test-badge count persists across window focus until explicitly cleared
  smReloaded.setTestCount(3);
  assert.equal(smReloaded.getCount(), 3);
  smReloaded.handleWindowFocus({ focused: true, activeConversationId: 'conv-1' });
  assert.equal(smReloaded.getCount(), 3);
  smReloaded.clearAll();
  assert.equal(smReloaded.getCount(), 0);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('subagents and Nano Banana child calls never inflate badge count or leave stuck unread items', () => {
  const sm = new UnreadStateMachine();
  sm.handleWindowFocus({ focused: false, activeConversationId: null });

  const convA = 'e8188ff8-859a-48da-8192-152efd5d4329';
  const nanoChild1 = 'a39b9aeb-b776-4744-8417-89a38987a293';
  const nanoChild2 = '816cb60d-24c4-46d4-98be-0c7238fc857d';
  const convB = '2700bbc2-54ee-4aa0-acb3-4f380c2f72ad';
  const convBSubagent = 'bbbbbbbb-1111-2222-3333-444444444444';

  // Two Nano Banana / subagent stops inside convA are ignored
  assert.equal(
    sm.handleStop({
      conversationId: nanoChild1,
      parentConversationId: convA,
      rootConversationId: convA,
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
    }),
    false,
  );
  assert.equal(
    sm.handleStop({
      conversationId: nanoChild2,
      rootConversationId: convA,
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
    }),
    false,
  );
  assert.equal(sm.getCount(), 0);

  // Another conversation B runs a subagent (ignored) and finishes itself (counted once)
  assert.equal(
    sm.handleStop({
      conversationId: convBSubagent,
      isSubagent: true,
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
    }),
    false,
  );
  assert.equal(
    sm.handleStop({
      conversationId: convB,
      rootConversationId: convB,
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
    }),
    true,
  );
  assert.equal(sm.getCount(), 1);

  // Parent conversation A finishes -> total count is 2 (not 5)
  assert.equal(
    sm.handleStop({
      conversationId: convA,
      rootConversationId: convA,
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
    }),
    true,
  );
  assert.equal(sm.getCount(), 2);

  // Entering convA reduces badge to 1, entering convB reduces badge cleanly to 0
  sm.handleWindowFocus({ focused: true, activeConversationId: convA });
  assert.equal(sm.getCount(), 1);
  sm.handleWindowFocus({ focused: true, activeConversationId: convB });
  assert.equal(sm.getCount(), 0);
  assert.equal(sm.getBadgeText(), '');
});
