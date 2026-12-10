import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSetup, parseSetupArgs } from '../src/lib/admin-setup.js';
import { verifyPassword, normalizeRecoveryCode } from '../src/lib/admin-auth.js';
import { base32Decode } from '../src/lib/totp.js';

const value = (lines, key) => lines.find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1);

test('a full setup makes a password hash, an authenticator secret, a session secret and 10 recovery codes', async () => {
  const setup = await buildSetup({ password: 'a long enough password' });
  assert.deepEqual(setup.envLines.map((line) => line.split('=')[0]), ['ADMIN_PASSWORD_HASH', 'ADMIN_TOTP_SECRET', 'SESSION_SECRET']);
  assert.equal(await verifyPassword('a long enough password', value(setup.envLines, 'ADMIN_PASSWORD_HASH')), true);
  assert.ok(!setup.envLines.join('\n').includes('a long enough password'), 'the password itself is never printed');
  assert.ok(base32Decode(value(setup.envLines, 'ADMIN_TOTP_SECRET')).length >= 20);
  assert.ok(value(setup.envLines, 'SESSION_SECRET').length >= 32);
  assert.equal(setup.recoveryCodes.length, 10);
  assert.ok(setup.recoveryCodes.every((code) => normalizeRecoveryCode(code)));
  assert.match(setup.uri, /^otpauth:\/\/totp\//);
});

test('password-only and authenticator-only change just their own part', async () => {
  const passwordOnly = await buildSetup({ password: 'a long enough password', changeAuthenticator: false, hasSessionSecret: true });
  assert.deepEqual(passwordOnly.envLines.map((line) => line.split('=')[0]), ['ADMIN_PASSWORD_HASH']);
  assert.equal(passwordOnly.recoveryCodes, null);

  const authOnly = await buildSetup({ changePassword: false, hasSessionSecret: true });
  assert.deepEqual(authOnly.envLines.map((line) => line.split('=')[0]), ['ADMIN_TOTP_SECRET']);
  assert.equal(authOnly.recoveryCodes.length, 10);
});

test('a short password is refused', async () => {
  await assert.rejects(buildSetup({ password: 'too short' }), /at least 12/);
  await assert.rejects(buildSetup({ changePassword: false, changeAuthenticator: false }), /Nothing/);
});

test('command-line flags', () => {
  assert.deepEqual(parseSetupArgs([]), { changePassword: true, changeAuthenticator: true });
  assert.deepEqual(parseSetupArgs(['--password-only']), { changePassword: true, changeAuthenticator: false });
  assert.deepEqual(parseSetupArgs(['--authenticator-only']), { changePassword: false, changeAuthenticator: true });
  assert.ok(parseSetupArgs(['--bogus']).error);
  assert.ok(parseSetupArgs(['--password-only', '--authenticator-only']).error);
});
