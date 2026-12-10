import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const auth = await import('../src/lib/admin-auth.js');
const { generateSecret, totpCode } = await import('../src/lib/totp.js');
const { createAdminLog, diffFields } = await import('../src/lib/admin-log.js');

const silent = { warn() {}, error() {}, info() {} };
const SECRET = generateSecret();
const SESSION_SECRET = 'x'.repeat(40);
const PASSWORD = 'correct horse battery staple';
const passwordHash = await auth.hashPassword(PASSWORD);

function setup({ start = 1_700_000_000_000 } = {}) {
  const clock = { now: start };
  const dir = mkdtempSync(join(tmpdir(), 'battery-mart-auth-'));
  const env = { ADMIN_PASSWORD_HASH: passwordHash, ADMIN_TOTP_SECRET: SECRET, SESSION_SECRET };
  const instance = auth.createAdminAuth({ env, dir, now: () => clock.now, log: silent });
  const code = (offset = 0) => totpCode(SECRET, { now: clock.now, offset });
  return { clock, dir, env, instance, code };
}

// ---------- password ----------

test('password hashes verify, are salted, and use only .env-safe characters', async () => {
  const a = await auth.hashPassword('another long password');
  const b = await auth.hashPassword('another long password');
  assert.notEqual(a, b);
  assert.match(a, /^[A-Za-z0-9_:-]+$/);
  assert.equal(await auth.verifyPassword('another long password', a), true);
  assert.equal(await auth.verifyPassword('another long passwor', a), false);
  assert.equal(await auth.verifyPassword('', a), false);
  assert.equal(await auth.verifyPassword('x', 'garbage'), false);
  assert.equal(await auth.verifyPassword(undefined, a), false);
  assert.ok(!a.includes('another'));
});

// ---------- configuration ----------

test('the admin is off unless all three settings are present and usable', () => {
  const full = { ADMIN_PASSWORD_HASH: passwordHash, ADMIN_TOTP_SECRET: SECRET, SESSION_SECRET };
  assert.equal(auth.readAdminConfig(full).enabled, true);
  for (const key of Object.keys(full)) {
    const partial = { ...full };
    delete partial[key];
    const config = auth.readAdminConfig(partial);
    assert.equal(config.enabled, false, `without ${key}`);
    assert.match(config.problems.join(' '), new RegExp(key));
  }
  assert.equal(auth.readAdminConfig({ ...full, SESSION_SECRET: 'short' }).enabled, false);
  assert.equal(auth.readAdminConfig({ ...full, ADMIN_PASSWORD_HASH: 'plain-text-password' }).enabled, false);
  assert.equal(auth.readAdminConfig({ ...full, ADMIN_TOTP_SECRET: '!!!' }).enabled, false);
  assert.equal(auth.readAdminConfig({}).enabled, false);
  assert.equal(auth.readAdminConfig(full).sessionHours, 8);
  assert.equal(auth.readAdminConfig({ ...full, ADMIN_SESSION_HOURS: '2' }).sessionHours, 2);
  assert.equal(auth.readAdminConfig({ ...full, ADMIN_SESSION_HOURS: 'abc' }).sessionHours, 8);
});

test('a disabled admin never signs anyone in', async () => {
  const off = auth.createAdminAuth({ env: {}, dir: tmpdir(), log: silent });
  assert.equal(off.enabled, false);
  assert.equal((await off.login({ password: PASSWORD, code: '123456', visitor: 'a' })).ok, false);
  assert.equal(off.readSession('anything.else'), null);
  assert.equal(off.verifyCsrf('1.2'), false);
});

// ---------- login ----------

test('login works with the right password and a valid code', async () => {
  const { instance, code } = setup();
  const result = await instance.login({ password: PASSWORD, code: code(), visitor: '1.1.1.1' });
  assert.equal(result.ok, true);
  assert.ok(instance.readSession(result.session.token));
});

test('wrong password, wrong code and both wrong fail the same way', async () => {
  const { instance, code } = setup();
  const results = await Promise.all([
    instance.login({ password: 'wrong password!', code: code(), visitor: 'a' }),
    instance.login({ password: PASSWORD, code: '000000', visitor: 'b' }),
    instance.login({ password: 'wrong password!', code: '000000', visitor: 'c' }),
    instance.login({ password: PASSWORD, code: '', visitor: 'd' }),
    instance.login({ password: PASSWORD, code: 'not a code', visitor: 'e' }),
  ]);
  for (const result of results) assert.deepEqual(result, { ok: false, locked: false });
});

test('a code that was already used is rejected', async () => {
  const { instance, code } = setup();
  const first = await instance.login({ password: PASSWORD, code: code(), visitor: 'a' });
  assert.equal(first.ok, true);
  const again = await instance.login({ password: PASSWORD, code: code(), visitor: 'a' });
  assert.equal(again.ok, false);
});

test('a code is not used up by a failed password, so a thief cannot burn the owner code', async () => {
  const { instance, code } = setup();
  assert.equal((await instance.login({ password: 'wrong password!', code: code(), visitor: 'thief' })).ok, false);
  assert.equal((await instance.login({ password: PASSWORD, code: code(), visitor: 'owner' })).ok, true);
});

test('codes one step either side of now work, two steps away do not', async () => {
  const { instance, code } = setup();
  assert.equal((await instance.login({ password: PASSWORD, code: code(-2), visitor: 'a' })).ok, false);
  assert.equal((await instance.login({ password: PASSWORD, code: code(-1), visitor: 'a' })).ok, true);
});

// ---------- recovery codes ----------

test('recovery codes are generated, normalised, stored hashed and work once', async () => {
  const { instance, dir } = setup();
  const codes = auth.generateRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const code of codes) assert.match(code, /^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);

  auth.writeRecoveryCodes(codes, dir);
  const file = readFileSync(join(dir, 'admin-recovery.json'), 'utf8');
  for (const code of codes) assert.ok(!file.includes(code.replace('-', '')), 'the file holds only hashes');
  assert.equal(instance.recoveryCodesLeft(), 10);

  const typed = ` ${codes[3].toLowerCase()} `; // lower case, with spaces
  const result = await instance.login({ password: PASSWORD, code: typed, visitor: 'a' });
  assert.equal(result.ok, true);
  assert.equal(result.usedRecoveryCode, true);
  assert.equal(instance.recoveryCodesLeft(), 9);

  assert.equal((await instance.login({ password: PASSWORD, code: codes[3], visitor: 'a' })).ok, false, 'used code');
  assert.equal((await instance.login({ password: PASSWORD, code: codes[4], visitor: 'a' })).ok, true, 'another code');
  assert.equal(instance.recoveryCodesLeft(), 8);
});

test('a recovery code with the wrong password is refused and stays valid', async () => {
  const { instance, dir } = setup();
  const codes = auth.generateRecoveryCodes();
  auth.writeRecoveryCodes(codes, dir);
  assert.equal((await instance.login({ password: 'wrong password!', code: codes[0], visitor: 'a' })).ok, false);
  assert.equal(instance.recoveryCodesLeft(), 10);
});

test('with no recovery file there are no recovery codes', async () => {
  const { instance } = setup();
  assert.equal(instance.recoveryCodesLeft(), 0);
  assert.equal((await instance.login({ password: PASSWORD, code: 'ABCDE-FGHJK', visitor: 'a' })).ok, false);
});

// ---------- limits ----------

test('5 failures from one address lock that address for 15 minutes, others are unaffected', async () => {
  const { instance, clock, code } = setup();
  for (let i = 0; i < 5; i += 1) await instance.login({ password: 'wrong password!', code: '000000', visitor: 'bad' });
  const locked = await instance.login({ password: PASSWORD, code: code(), visitor: 'bad' });
  assert.equal(locked.ok, false);
  assert.equal(locked.locked, true);
  assert.ok(locked.retryMs > 0 && locked.retryMs <= 15 * 60_000);

  assert.equal((await instance.login({ password: PASSWORD, code: code(), visitor: 'good' })).ok, true);

  clock.now += 15 * 60_000 + 1000;
  assert.equal((await instance.login({ password: PASSWORD, code: code(), visitor: 'bad' })).ok, true, 'after the window');
});

test('20 failures across many addresses pause the whole login form', async () => {
  const { instance, clock, code } = setup();
  for (let i = 0; i < 20; i += 1) await instance.login({ password: 'wrong password!', code: '000000', visitor: `addr-${i}` });
  const paused = await instance.login({ password: PASSWORD, code: code(), visitor: 'fresh' });
  assert.equal(paused.locked, true);
  clock.now += 15 * 60_000 + 1000;
  assert.equal((await instance.login({ password: PASSWORD, code: code(), visitor: 'fresh' })).ok, true);
});

// ---------- sessions and CSRF ----------

test('sessions expire, resist tampering and end when the password or authenticator changes', async () => {
  const { instance, clock, code, env, dir } = setup();
  const { session } = await instance.login({ password: PASSWORD, code: code(), visitor: 'a' });
  assert.equal(instance.readSession(session.token).sid, session.sid);

  const [payload, signature] = session.token.split('.');
  const forged = Buffer.from(JSON.stringify({ sid: 'x', exp: 9_999_999_999, fp: 'x' })).toString('base64url');
  assert.equal(instance.readSession(`${forged}.${signature}`), null);
  assert.equal(instance.readSession(`${payload}.${signature.slice(0, -2)}AA`), null);
  assert.equal(instance.readSession(`${payload}`), null);
  assert.equal(instance.readSession(''), null);
  assert.equal(instance.readSession(undefined), null);

  const otherPassword = auth.createAdminAuth({ env: { ...env, ADMIN_PASSWORD_HASH: await auth.hashPassword('a brand new password') }, dir, now: () => clock.now, log: silent });
  assert.equal(otherPassword.readSession(session.token), null, 'new password ends every session');
  const otherSecret = auth.createAdminAuth({ env: { ...env, ADMIN_TOTP_SECRET: generateSecret() }, dir, now: () => clock.now, log: silent });
  assert.equal(otherSecret.readSession(session.token), null, 'new authenticator ends every session');
  const otherKey = auth.createAdminAuth({ env: { ...env, SESSION_SECRET: 'y'.repeat(40) }, dir, now: () => clock.now, log: silent });
  assert.equal(otherKey.readSession(session.token), null);

  clock.now += 8 * 3600_000 - 1000;
  assert.ok(instance.readSession(session.token), 'still valid just before 8 hours');
  clock.now += 2000;
  assert.equal(instance.readSession(session.token), null, 'expired after 8 hours');
});

test('CSRF tokens are bound to the session (or the login form) and expire', async () => {
  const { instance, clock } = setup();
  const login = instance.csrfToken(null);
  assert.equal(instance.verifyCsrf(login, null), true);
  assert.equal(instance.verifyCsrf(login, 'some-session'), false);

  const mine = instance.csrfToken('session-1');
  assert.equal(instance.verifyCsrf(mine, 'session-1'), true);
  assert.equal(instance.verifyCsrf(mine, 'session-2'), false);
  assert.equal(instance.verifyCsrf(mine, null), false);
  assert.equal(instance.verifyCsrf(mine.slice(0, -2) + 'AA', 'session-1'), false);
  for (const bad of ['', 'abc', undefined, null, '1.2', `${Date.now() + 1000}.`]) assert.equal(instance.verifyCsrf(bad, null), false);

  clock.now += 61 * 60_000;
  assert.equal(instance.verifyCsrf(login, null), false, 'login form token lasts 1 hour');
  assert.equal(instance.verifyCsrf(mine, 'session-1'), true, 'a signed-in token lasts as long as the session');
});

test('cookies: parsing and the attributes that protect the session', () => {
  assert.deepEqual(auth.parseCookies('a=1; bm_admin=tok.en; b=2'), { a: '1', bm_admin: 'tok.en', b: '2' });
  assert.deepEqual(auth.parseCookies(undefined), {});
  assert.equal(auth.parseCookies('bm_admin=first; bm_admin=second').bm_admin, 'first');
  const set = auth.sessionCookie('v', { maxAgeSeconds: 100, secure: true });
  for (const part of ['bm_admin=v', 'Path=/admin', 'HttpOnly', 'SameSite=Strict', 'Max-Age=100', 'Secure']) assert.ok(set.includes(part), part);
  assert.ok(!auth.sessionCookie('v', { maxAgeSeconds: 1, secure: false }).includes('Secure'));
  assert.match(auth.clearedSessionCookie({ secure: false }), /Max-Age=0/);
});

// ---------- audit log ----------

test('the audit log appends one JSON line per event and clips long text', () => {
  const dir = mkdtempSync(join(tmpdir(), 'battery-mart-log-'));
  const log = createAdminLog({ dir, now: () => new Date('2026-12-10T10:00:00Z'), log: silent });
  log.record('login.success', { visitor: '1.2.3.4' });
  log.record('shop.update', { changes: { phone: { from: '+911', to: '+912' }, about: { from: null, to: 'x'.repeat(900) } } });
  const lines = readFileSync(log.path, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].event, 'login.success');
  assert.equal(lines[0].time, '2026-12-10T10:00:00.000Z');
  assert.equal(lines[1].changes.phone.from, '+911');
  assert.ok(lines[1].changes.about.to.length < 600);
});

test('the audit log never throws, even when it cannot write', () => {
  const dir = mkdtempSync(join(tmpdir(), 'battery-mart-log-'));
  const blocker = join(dir, 'blocker');
  writeFileSync(blocker, 'a file where a folder is needed');
  const log = createAdminLog({ dir: join(blocker, 'data'), log: silent });
  assert.doesNotThrow(() => log.record('x', {}));
});

test('diffFields lists only the fields that changed', () => {
  assert.deepEqual(
    diffFields({ a: 1, b: [1, 2], c: null }, { a: 1, b: [1, 3], c: 'x' }, ['a', 'b', 'c']),
    { b: { from: [1, 2], to: [1, 3] }, c: { from: null, to: 'x' } },
  );
});
