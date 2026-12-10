import test from 'node:test';
import assert from 'node:assert/strict';
import { base32Encode, base32Decode, generateSecret, totpCode, verifyTotp, otpauthUri, currentStep } from '../src/lib/totp.js';

// RFC 6238 Appendix B test values (SHA-1, 8 digits, secret "12345678901234567890").
const rfcSecret = base32Encode(Buffer.from('12345678901234567890'));

test('totpCode matches the published RFC 6238 test values', () => {
  const vectors = [
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ];
  for (const [seconds, expected] of vectors) {
    assert.equal(totpCode(rfcSecret, { now: seconds * 1000, digits: 8 }), expected, `T=${seconds}`);
  }
});

test('base32 round trips and ignores case, spaces and padding', () => {
  const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255, 7, 8]);
  assert.deepEqual(base32Decode(base32Encode(bytes)), bytes);
  assert.deepEqual(base32Decode('gezd gnbv gy3t qojq===').toString(), '1234567890');
  assert.equal(base32Decode('not base32!'), null);
  assert.equal(base32Decode(''), null);
  assert.equal(generateSecret().length, 32);
});

test('verifyTotp accepts one 30-second step either side of now, no more', () => {
  const secret = generateSecret();
  const now = 1_700_000_000_000;
  assert.notEqual(verifyTotp(secret, totpCode(secret, { now }), { now }), null);
  assert.notEqual(verifyTotp(secret, totpCode(secret, { now, offset: -1 }), { now }), null);
  assert.notEqual(verifyTotp(secret, totpCode(secret, { now, offset: 1 }), { now }), null);
  assert.equal(verifyTotp(secret, totpCode(secret, { now, offset: -2 }), { now }), null);
  assert.equal(verifyTotp(secret, totpCode(secret, { now, offset: 2 }), { now }), null);
});

test('verifyTotp rejects a step that was already used', () => {
  const secret = generateSecret();
  const now = 1_700_000_000_000;
  const code = totpCode(secret, { now });
  const step = verifyTotp(secret, code, { now });
  assert.equal(step, currentStep(now));
  assert.equal(verifyTotp(secret, code, { now, afterStep: step }), null);
  // an earlier step than the one used is rejected as well
  assert.equal(verifyTotp(secret, totpCode(secret, { now, offset: -1 }), { now, afterStep: step }), null);
});

test('verifyTotp rejects malformed codes', () => {
  const secret = generateSecret();
  for (const code of ['', '12345', '1234567', 'abcdef', null, undefined, '12 34 5x']) {
    assert.equal(verifyTotp(secret, code, { now: 0 }), null);
  }
  assert.equal(verifyTotp('not base32!', '123456'), null);
});

test('otpauthUri carries the secret, issuer and account', () => {
  const uri = otpauthUri({ secret: 'ABCDEFGH', account: 'admin@my shop', issuer: 'Battery Mart' });
  assert.match(uri, /^otpauth:\/\/totp\/Battery%20Mart:admin%40my%20shop\?/);
  assert.match(uri, /secret=ABCDEFGH/);
  assert.match(uri, /issuer=Battery\+Mart/);
});
