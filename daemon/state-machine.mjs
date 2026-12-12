import fs from 'node:fs';
import path from 'node:path';
import { formatBadgeText } from './badge-composer.mjs';
import { isSubagentMetadata } from './subagent-detector.mjs';

const CANCELED_SUPPRESS_TTL_MS = 15000;
const CANCEL_ROLLBACK_WINDOW_MS = 5000;

export class UnreadStateMachine {
  constructor(options = {}) {
    this.countErrors = Boolean(options.countErrors);
    this.clearMode = options.clearMode === 'window-focus' ? 'window-focus' : 'conversation';
    this.unreadMap = new Map();
    this.canceledSuppressMap = new Map();
    this.windowFocused = false;
    this.activeConversationId = null;
    this.testOverrideCount = null;
  }

  updateConfig(options = {}) {
    if (typeof options.countErrors === 'boolean') {
      this.countErrors = options.countErrors;
    }
    if (options.clearMode === 'window-focus' || options.clearMode === 'conversation') {
      this.clearMode = options.clearMode;
    }
  }

  _pruneCanceledSuppress(nowMs = Date.now()) {
    for (const [id, ts] of this.canceledSuppressMap.entries()) {
      if (nowMs - ts > CANCELED_SUPPRESS_TTL_MS) {
        this.canceledSuppressMap.delete(id);
      }
    }
  }

  handleStop(payload = {}) {
    const id = typeof payload.conversationId === 'string' ? payload.conversationId.trim() : '';
    if (!id) return false;
    if (isSubagentMetadata({ ...payload, conversationId: id })) {
      return false;
    }

    const nowMs = Date.now();
    this._pruneCanceledSuppress(nowMs);

    const reason = String(payload.terminationReason || '');
    if (reason === 'USER_CANCELED' || /cancel|abort/i.test(reason)) {
      this.canceledSuppressMap.set(id, nowMs);
      return false;
    }

    if (this.canceledSuppressMap.has(id)) {
      return false;
    }

    if (payload.fullyIdle !== true) {
      return false;
    }

    const isNormal = reason === 'NO_TOOL_CALL';
    const isAllowedError =
      this.countErrors && (reason === 'ERROR' || reason === 'MAX_INVOCATIONS');

    if (!isNormal && !isAllowedError) {
      return false;
    }

    if (this.windowFocused && this.activeConversationId === id) {
      return false;
    }

    this.testOverrideCount = null;
    const now = new Date(nowMs).toISOString();
    const existing = this.unreadMap.get(id);
    if (existing) {
      existing.lastSeenAt = now;
      existing.terminationReason = reason;
      return false;
    }

    this.unreadMap.set(id, {
      firstSeenAt: now,
      lastSeenAt: now,
      addedAtMs: nowMs,
      terminationReason: reason,
    });
    return true;
  }

  handlePreInvocation(payload = {}) {
    const id = typeof payload.conversationId === 'string' ? payload.conversationId.trim() : '';
    if (!id) return false;
    this.canceledSuppressMap.delete(id);
    this.testOverrideCount = null;
    return this.unreadMap.delete(id);
  }

  handleCancel(event = {}) {
    const id = typeof event.conversationId === 'string' ? event.conversationId.trim() : '';
    if (!id) return false;
    const nowMs = Date.now();
    this._pruneCanceledSuppress(nowMs);
    this.canceledSuppressMap.set(id, nowMs);

    const existing = this.unreadMap.get(id);
    if (existing && Number.isFinite(existing.addedAtMs) && nowMs - existing.addedAtMs <= CANCEL_ROLLBACK_WINDOW_MS) {
      this.testOverrideCount = null;
      return this.unreadMap.delete(id);
    }
    return false;
  }

  handleWindowFocus({ focused, activeConversationId = null } = {}) {
    this.windowFocused = Boolean(focused);
    if (activeConversationId !== undefined) {
      this.activeConversationId =
        typeof activeConversationId === 'string' && activeConversationId.trim()
          ? activeConversationId.trim()
          : null;
    }

    if (!this.windowFocused) {
      return false;
    }

    if (this.activeConversationId) {
      return this.unreadMap.delete(this.activeConversationId);
    }
    if (this.clearMode === 'window-focus') {
      const hadItems = this.unreadMap.size > 0;
      this.unreadMap.clear();
      return hadItems;
    }
    return false;
  }

  handleActiveConversationChange(conversationId) {
    const id = typeof conversationId === 'string' && conversationId.trim() ? conversationId.trim() : null;
    this.activeConversationId = id;
    if (this.windowFocused && id) {
      return this.unreadMap.delete(id);
    }
    return false;
  }

  clearConversation(conversationId) {
    const id = typeof conversationId === 'string' ? conversationId.trim() : '';
    if (!id) return false;
    this.testOverrideCount = null;
    return this.unreadMap.delete(id);
  }

  clearAll() {
    const hadBadge = this.getCount() > 0;
    this.testOverrideCount = null;
    this.unreadMap.clear();
    return hadBadge;
  }

  setTestCount(count) {
    const n = Number.isFinite(Number(count)) ? Math.max(0, Math.floor(Number(count))) : 0;
    this.testOverrideCount = n === 0 ? null : n;
    if (n === 0) {
      this.unreadMap.clear();
    }
    return this.getCount();
  }

  getCount() {
    if (this.testOverrideCount !== null) {
      return this.testOverrideCount;
    }
    return this.unreadMap.size;
  }

  getBadgeText() {
    return formatBadgeText(this.getCount());
  }

  getSnapshot() {
    return {
      count: this.getCount(),
      badgeText: this.getBadgeText(),
      testOverrideActive: this.testOverrideCount !== null,
      windowFocused: this.windowFocused,
      activeConversationId: this.activeConversationId,
      clearMode: this.clearMode,
      unreadSessions: Array.from(this.unreadMap.entries()).map(([conversationId, meta]) => ({
        conversationId,
        firstSeenAt: meta.firstSeenAt,
        lastSeenAt: meta.lastSeenAt,
        terminationReason: meta.terminationReason,
      })),
    };
  }

  loadFromDisk(statePath) {
    try {
      if (!fs.existsSync(statePath)) return false;
      const raw = fs.readFileSync(statePath, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      this.unreadMap.clear();
      if (Array.isArray(parsed?.unreadSessions)) {
        for (const item of parsed.unreadSessions) {
          if (item && typeof item.conversationId === 'string' && item.conversationId.trim()) {
            this.unreadMap.set(item.conversationId.trim(), {
              firstSeenAt: item.firstSeenAt || new Date().toISOString(),
              lastSeenAt: item.lastSeenAt || new Date().toISOString(),
              addedAtMs: 0,
              terminationReason: item.terminationReason || 'NO_TOOL_CALL',
            });
          }
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  saveToDisk(statePath) {
    try {
      fs.mkdirSync(path.dirname(statePath), { recursive: true });
      const payload = {
        updatedAt: new Date().toISOString(),
        unreadSessions: Array.from(this.unreadMap.entries()).map(([conversationId, meta]) => ({
          conversationId,
          firstSeenAt: meta.firstSeenAt,
          lastSeenAt: meta.lastSeenAt,
          terminationReason: meta.terminationReason,
        })),
      };
      const tmpPath = `${statePath}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      fs.renameSync(tmpPath, statePath);
      return true;
    } catch {
      return false;
    }
  }
}
