import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_CACHE_ENTRIES = 512;
const UUID_SAFE_RE = /^[a-zA-Z0-9-]+$/;

let sqliteModulePromise = null;
const detectionCache = new Map();

async function getSqliteModule() {
  if (!sqliteModulePromise) {
    sqliteModulePromise = import('node:sqlite').catch(() => null);
  }
  return sqliteModulePromise;
}

function setCachedResult(cacheKey, isSubagent) {
  if (detectionCache.has(cacheKey)) {
    detectionCache.delete(cacheKey);
  } else if (detectionCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = detectionCache.keys().next().value;
    if (oldestKey !== undefined) {
      detectionCache.delete(oldestKey);
    }
  }
  detectionCache.set(cacheKey, Boolean(isSubagent));
}

function readVarint(buf, offset) {
  let result = 0;
  let shift = 0;
  let pos = offset;

  while (pos < buf.length) {
    const byte = buf[pos];
    pos += 1;
    // Use arithmetic instead of bitwise shift once past 28 bits to stay safe in JS numbers.
    if (shift < 28) {
      result += (byte & 0x7f) << shift;
    } else {
      result += (byte & 0x7f) * (2 ** shift);
    }
    if ((byte & 0x80) === 0) {
      return { value: result, nextOffset: pos };
    }
    shift += 7;
    if (shift > 63) {
      return null;
    }
  }
  return null;
}

/**
 * Determine whether conversation metadata represents a child subagent.
 */
export function isSubagentMetadata(meta = {}) {
  if (!meta || typeof meta !== 'object') return false;
  if (meta.isSubagent === true) return true;

  const conversationId =
    typeof meta.conversationId === 'string' ? meta.conversationId.trim() : '';
  const parentId =
    typeof meta.parentConversationId === 'string' ? meta.parentConversationId.trim() : '';
  if (parentId && parentId !== conversationId) {
    return true;
  }

  const rootId =
    typeof meta.rootConversationId === 'string' ? meta.rootConversationId.trim() : '';
  if (rootId && conversationId && rootId !== conversationId) {
    return true;
  }

  return false;
}

/**
 * Parse Field 5 (parentConversationId) and Field 6 (rootConversationId) from
 * Antigravity's trajectory_metadata_blob protobuf payload.
 */
export function parseTrajectoryMetadataBlob(data, conversationId = '') {
  const empty = {
    parentConversationId: null,
    rootConversationId: null,
    isSubagent: false,
  };
  if (!data || typeof data.length !== 'number' || data.length === 0) {
    return empty;
  }

  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  let offset = 0;
  let parentConversationId = null;
  let rootConversationId = null;

  while (offset < buf.length) {
    const tag = readVarint(buf, offset);
    if (!tag) break;
    offset = tag.nextOffset;

    const fieldNumber = Math.floor(tag.value / 8);
    const wireType = tag.value % 8;

    if (wireType === 0) {
      const val = readVarint(buf, offset);
      if (!val) break;
      offset = val.nextOffset;
    } else if (wireType === 1) {
      if (offset + 8 > buf.length) break;
      offset += 8;
    } else if (wireType === 2) {
      const len = readVarint(buf, offset);
      if (!len || len.value < 0 || len.nextOffset + len.value > buf.length) break;
      const start = len.nextOffset;
      const end = start + len.value;
      offset = end;

      if (fieldNumber === 5) {
        const val = buf.subarray(start, end).toString('utf8').trim();
        if (val) parentConversationId = val;
      } else if (fieldNumber === 6) {
        const val = buf.subarray(start, end).toString('utf8').trim();
        if (val) rootConversationId = val;
      }
    } else if (wireType === 5) {
      if (offset + 4 > buf.length) break;
      offset += 4;
    } else {
      // Unknown or deprecated wire type: fail open without guessing boundaries.
      break;
    }
  }

  return {
    parentConversationId,
    rootConversationId,
    isSubagent: isSubagentMetadata({
      conversationId,
      parentConversationId,
      rootConversationId,
    }),
  };
}

export function getDefaultConversationsDirs() {
  return [path.join(os.homedir(), '.gemini', 'antigravity', 'conversations')];
}

/**
 * Inspect local Antigravity conversation SQLite metadata (trajectory_metadata_blob)
 * in read-only mode to check whether conversationId belongs to a subagent.
 * Strictly fails open (returns false) if the DB or table is unavailable.
 */
export async function detectSubagentFromDisk(conversationId, options = {}) {
  const id = typeof conversationId === 'string' ? conversationId.trim() : '';
  if (!id || !UUID_SAFE_RE.test(id)) return false;

  const dirs =
    Array.isArray(options.conversationsDirs) && options.conversationsDirs.length > 0
      ? options.conversationsDirs
      : getDefaultConversationsDirs();
  const useCache = options.useCache !== false && !options.conversationsDirs;
  const cacheKey = id;

  if (useCache && detectionCache.has(cacheKey)) {
    return detectionCache.get(cacheKey);
  }

  const sqlite = await getSqliteModule();
  if (!sqlite || typeof sqlite.DatabaseSync !== 'function') {
    return false;
  }

  for (const dir of dirs) {
    if (!dir) continue;
    const dbPath = path.join(dir, `${id}.db`);
    if (!fs.existsSync(dbPath)) continue;

    let db = null;
    try {
      db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      const row = db
        .prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main' LIMIT 1")
        .get();
      if (!row || !row.data) {
        continue;
      }
      const parsed = parseTrajectoryMetadataBlob(row.data, id);
      if (useCache && (parsed.isSubagent || parsed.rootConversationId)) {
        setCachedResult(cacheKey, parsed.isSubagent);
      }
      return parsed.isSubagent;
    } catch {
      // Fail open when DB is locked, schema differs, or file is unreadable.
      return false;
    } finally {
      if (db) {
        try {
          db.close();
        } catch {}
      }
    }
  }

  return false;
}

export function clearSubagentDetectorCache() {
  detectionCache.clear();
}
