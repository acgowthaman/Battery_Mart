import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './shop-store.js';

/**
 * Audit log: one JSON line per sign-in and per save, in data/admin-log.jsonl.
 * It records what changed and when (with old and new values). Passwords and codes are never
 * passed to it. Logging problems are reported but never stop the admin from working.
 */

const MAX_TEXT = 500;

const clip = (value) => {
  if (typeof value === 'string') return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}…` : value;
  if (Array.isArray(value)) return value.map(clip);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clip(v)]));
  return value;
};

/** { field: { from, to } } for the fields whose values differ. */
export function diffFields(before, after, fields) {
  const changes = {};
  for (const field of fields) {
    const from = before?.[field] ?? null;
    const to = after?.[field] ?? null;
    if (JSON.stringify(from) !== JSON.stringify(to)) changes[field] = { from, to };
  }
  return changes;
}

export function createAdminLog({ dir = dataDir(), now = () => new Date(), log = console } = {}) {
  const path = join(dir, 'admin-log.jsonl');
  return {
    path,
    /** `event` is a short name such as "login.success" or "product.update"; `details` is plain data. */
    record(event, details = {}) {
      try {
        mkdirSync(dir, { recursive: true });
        appendFileSync(path, `${JSON.stringify({ time: now().toISOString(), event, ...clip(details) })}\n`, { mode: 0o600 });
      } catch (error) {
        log.error(`[admin] Could not write the audit log: ${error.message}`);
      }
    },
  };
}
