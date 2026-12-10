import {
  createHash, createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual,
} from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { writeAtomically } from './fs-utils.js';
import { dataDir } from './shop-store.js';
import { base32Decode, verifyTotp } from './totp.js';

const scrypt = promisify(scryptCallback);

/**
 * Admin sign-in: a shared password plus an authenticator-app code, a signed session cookie,
 * CSRF tokens and login limits. Nothing here needs the database.
 *
 * ONE PROCESS ONLY: the "code already used" marker and the failed-login counters live in
 * memory. Run exactly one copy of the app (see the README).
 */

export const COOKIE_NAME = 'bm_admin';
export const MIN_PASSWORD_LENGTH = 12;

const b64url = (buffer) => Buffer.from(buffer).toString('base64url');
const hmac = (secret, text) => createHmac('sha256', secret).update(text).digest();

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

// ---------- password ----------

const SCRYPT = { N: 16384, r: 8, p: 1, keyLength: 32 };

/** Hashes a password for ADMIN_PASSWORD_HASH. The result uses only letters, digits, - _ and : so .env needs no quoting. */
export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scrypt(String(password), salt, SCRYPT.keyLength, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, b64url(salt), b64url(hash)].join(':');
}

export function parsePasswordHash(stored) {
  const parts = String(stored ?? '').split(':');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [, N, r, p, salt, hash] = parts;
  const numbers = [N, r, p].map(Number);
  if (numbers.some((n) => !Number.isInteger(n) || n < 1 || n > 2 ** 20)) return null;
  if (numbers[0] < 2 || (numbers[0] & (numbers[0] - 1)) !== 0) return null; // N must be a power of two
  const saltBuffer = Buffer.from(salt, 'base64url');
  const hashBuffer = Buffer.from(hash, 'base64url');
  if (saltBuffer.length < 8 || hashBuffer.length < 16) return null;
  return { N: numbers[0], r: numbers[1], p: numbers[2], salt: saltBuffer, hash: hashBuffer };
}

export async function verifyPassword(password, stored) {
  const parsed = parsePasswordHash(stored);
  if (!parsed || typeof password !== 'string' || password.length > 1024) return false;
  try {
    const candidate = await scrypt(password, parsed.salt, parsed.hash.length, {
      N: parsed.N, r: parsed.r, p: parsed.p, maxmem: 128 * parsed.N * parsed.r * 2,
    });
    return timingSafeEqual(candidate, parsed.hash);
  } catch {
    return false;
  }
}

// ---------- recovery codes ----------

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 characters, no 0/O/1/I
export const RECOVERY_CODE_COUNT = 10;
export const RECOVERY_WARNING_AT = 3;

/** Ten random codes such as "K7GQ2-M9XWB" (50 bits each). Shown once, then only hashes are kept. */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT) {
  return Array.from({ length: count }, () => {
    const bytes = randomBytes(10);
    const text = Array.from(bytes, (byte) => RECOVERY_ALPHABET[byte & 31]).join('');
    return `${text.slice(0, 5)}-${text.slice(5)}`;
  });
}

/** "k7gq2 m9xwb" -> "K7GQ2M9XWB". Returns null when it cannot be a recovery code. */
export function normalizeRecoveryCode(input) {
  const text = String(input ?? '').toUpperCase().replace(/[\s-]/g, '');
  return /^[A-HJ-NP-Z2-9]{10}$/.test(text) ? text : null;
}

const hashRecovery = (salt, code) => createHash('sha256').update(`${salt}:${code}`).digest('hex');
const recoveryPath = (dir) => join(dir, 'admin-recovery.json');

/** Stores the hashes of new recovery codes (replacing any old ones). */
export function writeRecoveryCodes(codes, dir = dataDir()) {
  mkdirSync(dir, { recursive: true });
  const salt = randomBytes(16).toString('hex');
  const normalized = codes.map(normalizeRecoveryCode);
  if (normalized.some((code) => !code)) throw new Error('Invalid recovery code.');
  writeAtomically(recoveryPath(dir), `${JSON.stringify({
    version: 1,
    createdAt: new Date().toISOString(),
    salt,
    codes: normalized.map((code) => hashRecovery(salt, code)),
  }, null, 2)}\n`, 0o600);
}

function readRecovery(dir) {
  try {
    const data = JSON.parse(readFileSync(recoveryPath(dir), 'utf8'));
    if (typeof data.salt === 'string' && Array.isArray(data.codes)) return data;
  } catch { /* missing or unreadable: no codes */ }
  return null;
}

/** How many unused recovery codes are left. */
export function recoveryCodesLeft(dir = dataDir()) {
  return readRecovery(dir)?.codes.length ?? 0;
}

/** True when the code is valid. With `consume`, the code is removed so it cannot work again (and a failed write refuses the code). */
function checkRecoveryCode(input, dir, { consume }) {
  const code = normalizeRecoveryCode(input);
  const data = readRecovery(dir);
  if (!code || !data) return false;
  const hash = hashRecovery(data.salt, code);
  let index = -1;
  data.codes.forEach((stored, i) => { if (safeEqual(stored, hash)) index = i; }); // checks all, no early exit
  if (index === -1) return false;
  if (consume) {
    data.codes.splice(index, 1);
    try {
      writeAtomically(recoveryPath(dir), `${JSON.stringify(data, null, 2)}\n`, 0o600);
    } catch (error) {
      console.error('[admin] Could not mark the recovery code as used, so sign-in was refused:', error.message);
      return false;
    }
  }
  return true;
}

// ---------- configuration ----------

/**
 * The admin is on only when ADMIN_PASSWORD_HASH, ADMIN_TOTP_SECRET and SESSION_SECRET are all set and usable.
 * Returns { enabled, problems, ... }.
 */
export function readAdminConfig(env = process.env) {
  const problems = [];
  const passwordHash = String(env.ADMIN_PASSWORD_HASH ?? '').trim();
  const totpSecret = String(env.ADMIN_TOTP_SECRET ?? '').replace(/\s/g, '');
  const sessionSecret = String(env.SESSION_SECRET ?? '');

  if (!passwordHash) problems.push('ADMIN_PASSWORD_HASH is not set');
  else if (!parsePasswordHash(passwordHash)) problems.push('ADMIN_PASSWORD_HASH is not a valid hash (run npm run admin:setup)');
  if (!totpSecret) problems.push('ADMIN_TOTP_SECRET is not set');
  else if ((base32Decode(totpSecret)?.length ?? 0) < 10) problems.push('ADMIN_TOTP_SECRET is not a valid secret (run npm run admin:setup)');
  if (!sessionSecret) problems.push('SESSION_SECRET is not set');
  else if (sessionSecret.length < 32) problems.push('SESSION_SECRET must be at least 32 characters');

  const hours = Number(env.ADMIN_SESSION_HOURS);
  return {
    enabled: problems.length === 0,
    problems,
    passwordHash,
    totpSecret,
    sessionSecret,
    sessionHours: Number.isFinite(hours) && hours > 0 && hours <= 72 ? hours : 8,
  };
}

// ---------- login limits ----------

/**
 * Failed-login limits: 5 failures per visitor address per 15 minutes, and a shared limit of
 * 20 failures across all addresses that pauses the whole login form for 15 minutes.
 */
export function createLoginLimiter({
  now = () => Date.now(), perVisitor = 5, shared = 20, windowMs = 15 * 60_000, pauseMs = 15 * 60_000,
} = {}) {
  const byVisitor = new Map();
  let all = [];
  let pausedUntil = 0;

  const recent = (list) => list.filter((time) => now() - time < windowMs);

  return {
    /** { locked: false } or { locked: true, retryMs } */
    check(visitor) {
      const t = now();
      if (pausedUntil > t) return { locked: true, retryMs: pausedUntil - t };
      const list = recent(byVisitor.get(visitor) ?? []);
      if (list.length) byVisitor.set(visitor, list); else byVisitor.delete(visitor);
      if (list.length >= perVisitor) return { locked: true, retryMs: list[0] + windowMs - t };
      return { locked: false };
    },
    fail(visitor) {
      const t = now();
      const list = recent(byVisitor.get(visitor) ?? []);
      list.push(t);
      byVisitor.set(visitor, list);
      if (byVisitor.size > 5000) byVisitor.delete(byVisitor.keys().next().value); // keep memory bounded
      all = recent(all);
      all.push(t);
      if (all.length >= shared) {
        pausedUntil = t + pauseMs;
        all = [];
      }
    },
    reset(visitor) {
      byVisitor.delete(visitor);
    },
  };
}

// ---------- cookies ----------

export function parseCookies(header) {
  const cookies = {};
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    if (name && !(name in cookies)) cookies[name] = part.slice(index + 1).trim();
  }
  return cookies;
}

export function sessionCookie(value, { maxAgeSeconds, secure }) {
  return `${COOKIE_NAME}=${value}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

export function clearedSessionCookie({ secure }) {
  return `${COOKIE_NAME}=; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}

// ---------- the admin auth object ----------

export function createAdminAuth({
  env = process.env, now = () => Date.now(), dir = dataDir(env), log = console,
} = {}) {
  const config = readAdminConfig(env);
  const limiter = createLoginLimiter({ now });
  let lastTotpStep = -1; // in memory: a restart can allow one reuse within about 90 seconds (accepted)

  if (!config.enabled) {
    log.warn(`[admin] The admin pages are switched off: ${config.problems.join('; ')}.`);
  }

  // Changes whenever the password or the authenticator changes, which ends every session.
  const fingerprint = config.enabled
    ? b64url(hmac(config.sessionSecret, `fp|${config.passwordHash}|${config.totpSecret}`)).slice(0, 22)
    : '';

  const sign = (text) => b64url(hmac(config.sessionSecret, text));

  function issueSession() {
    const sid = randomBytes(12).toString('hex');
    const expires = Math.floor(now() / 1000) + Math.round(config.sessionHours * 3600);
    const payload = b64url(JSON.stringify({ sid, exp: expires, fp: fingerprint }));
    return { token: `${payload}.${sign(payload)}`, sid, maxAgeSeconds: Math.round(config.sessionHours * 3600) };
  }

  return {
    enabled: config.enabled,
    problems: config.problems,
    sessionHours: config.sessionHours,
    limiter,

    /**
     * Password and code are checked together; every failure looks the same.
     * `code` is the 6-digit authenticator code or a recovery code.
     * Resolves to { ok: true, session } | { ok: false, locked, retryMs }
     */
    async login({ password, code, visitor }) {
      if (!config.enabled) return { ok: false, locked: false };
      const state = limiter.check(visitor);
      if (state.locked) return { ok: false, locked: true, retryMs: state.retryMs };

      const passwordOk = await verifyPassword(password, config.passwordHash);
      const text = String(code ?? '').replace(/\s/g, '');
      const isTotp = /^\d{6}$/.test(text);
      const step = isTotp ? verifyTotp(config.totpSecret, text, { now: now(), afterStep: lastTotpStep }) : null;
      const recoveryOk = !isTotp && checkRecoveryCode(text, dir, { consume: false });
      const secondOk = isTotp ? step !== null : recoveryOk;

      if (passwordOk && secondOk) {
        if (isTotp) lastTotpStep = step;
        else if (!checkRecoveryCode(text, dir, { consume: true })) {
          limiter.fail(visitor);
          return { ok: false, locked: false };
        }
        limiter.reset(visitor);
        return { ok: true, usedRecoveryCode: !isTotp, session: issueSession() };
      }
      limiter.fail(visitor);
      return { ok: false, locked: false };
    },

    /** Returns { sid } for a valid, unexpired session cookie value, else null. */
    readSession(token) {
      if (!config.enabled || typeof token !== 'string') return null;
      const [payload, signature] = token.split('.');
      if (!payload || !signature || !safeEqual(signature, sign(payload))) return null;
      try {
        const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (typeof data.sid !== 'string' || data.fp !== fingerprint) return null;
        if (!Number.isFinite(data.exp) || data.exp * 1000 <= now()) return null;
        return { sid: data.sid };
      } catch {
        return null;
      }
    },

    /** A form token. Pass the session id for signed-in forms, or null for the login form. */
    csrfToken(sid = null, ttlMs = sid ? config.sessionHours * 3_600_000 : 3_600_000) {
      const expires = now() + ttlMs;
      return `${expires}.${sign(`csrf|${sid ?? 'login'}|${expires}`)}`;
    },

    verifyCsrf(token, sid = null) {
      if (!config.enabled || typeof token !== 'string') return false;
      const [expires, signature] = token.split('.');
      if (!/^\d{10,16}$/.test(expires ?? '') || !signature) return false;
      if (Number(expires) <= now()) return false;
      return safeEqual(signature, sign(`csrf|${sid ?? 'login'}|${expires}`));
    },

    recoveryCodesLeft: () => recoveryCodesLeft(dir),
  };
}
