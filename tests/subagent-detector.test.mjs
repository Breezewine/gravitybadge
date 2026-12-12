import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  clearSubagentDetectorCache,
  detectSubagentFromDisk,
  isSubagentMetadata,
  parseTrajectoryMetadataBlob,
} from '../daemon/subagent-detector.mjs';

function encodeVarint(value) {
  const bytes = [];
  let v = value;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function encodeStringField(fieldNumber, text) {
  const payload = Buffer.from(text, 'utf8');
  return Buffer.concat([encodeVarint(fieldNumber * 8 + 2), encodeVarint(payload.length), payload]);
}

function createSyntheticTrajectoryDb(dbPath, blobBuffer) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);');
    db.prepare('INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)').run('main', blobBuffer);
  } finally {
    db.close();
  }
}

test('isSubagentMetadata identifies parent, mismatched root, and explicit flag', () => {
  const parentId = 'e8188ff8-859a-48da-8192-152efd5d4329';
  const childId = 'a39b9aeb-b776-4744-8417-89a38987a293';

  assert.equal(isSubagentMetadata({ conversationId: childId, parentConversationId: parentId }), true);
  assert.equal(isSubagentMetadata({ conversationId: childId, rootConversationId: parentId }), true);
  assert.equal(isSubagentMetadata({ conversationId: childId, isSubagent: true }), true);
  assert.equal(isSubagentMetadata({ conversationId: parentId, rootConversationId: parentId }), false);
  assert.equal(isSubagentMetadata({ conversationId: parentId }), false);
});

test('parseTrajectoryMetadataBlob extracts field 5 parent and field 6 root safely', () => {
  const parentId = 'e8188ff8-859a-48da-8192-152efd5d4329';
  const childId = '816cb60d-24c4-46d4-98be-0c7238fc857d';
  const projectId = '11111111-2222-3333-4444-555555555555';
  const trajectoryId = '99999999-8888-7777-6666-555555555555';

  // Include unrelated UUID fields (1 & 3) plus varint field (2) to ensure only fields 5 & 6 are inspected.
  const childBlob = Buffer.concat([
    encodeStringField(1, projectId),
    Buffer.from([0x10, 0x05]),
    encodeStringField(3, trajectoryId),
    encodeStringField(5, parentId),
    encodeStringField(6, parentId),
  ]);

  const parsedChild = parseTrajectoryMetadataBlob(childBlob, childId);
  assert.equal(parsedChild.parentConversationId, parentId);
  assert.equal(parsedChild.rootConversationId, parentId);
  assert.equal(parsedChild.isSubagent, true);

  const rootBlob = Buffer.concat([
    encodeStringField(1, projectId),
    encodeStringField(3, trajectoryId),
    encodeStringField(6, parentId),
  ]);
  const parsedRoot = parseTrajectoryMetadataBlob(rootBlob, parentId);
  assert.equal(parsedRoot.parentConversationId, null);
  assert.equal(parsedRoot.rootConversationId, parentId);
  assert.equal(parsedRoot.isSubagent, false);

  // Corrupt or empty payloads fail open
  assert.equal(parseTrajectoryMetadataBlob(Buffer.alloc(0), childId).isSubagent, false);
  assert.equal(parseTrajectoryMetadataBlob(Buffer.from([0xff, 0xff]), childId).isSubagent, false);
});

test('detectSubagentFromDisk inspects read-only SQLite metadata and fails open on errors', async () => {
  clearSubagentDetectorCache();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-subagent-'));
  const parentId = 'e8188ff8-859a-48da-8192-152efd5d4329';
  const childId = 'a39b9aeb-b776-4744-8417-89a38987a293';
  const missingId = '2700bbc2-54ee-4aa0-acb3-4f380c2f72ad';
  const corruptId = 'deadbeef-0000-0000-0000-000000000000';

  try {
    createSyntheticTrajectoryDb(
      path.join(tmpDir, `${childId}.db`),
      Buffer.concat([encodeStringField(5, parentId), encodeStringField(6, parentId)]),
    );
    createSyntheticTrajectoryDb(
      path.join(tmpDir, `${parentId}.db`),
      encodeStringField(6, parentId),
    );
    fs.writeFileSync(path.join(tmpDir, `${corruptId}.db`), 'not-a-sqlite-db', 'utf8');

    assert.equal(await detectSubagentFromDisk(childId, { conversationsDirs: [tmpDir] }), true);
    assert.equal(await detectSubagentFromDisk(parentId, { conversationsDirs: [tmpDir] }), false);
    assert.equal(await detectSubagentFromDisk(missingId, { conversationsDirs: [tmpDir] }), false);
    assert.equal(await detectSubagentFromDisk(corruptId, { conversationsDirs: [tmpDir] }), false);
    assert.equal(await detectSubagentFromDisk('../escape', { conversationsDirs: [tmpDir] }), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
