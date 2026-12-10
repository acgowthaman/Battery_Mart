import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Authenticator-app codes (TOTP, RFC 6238) on Node's built-in crypto.
 * Works with Google Authenticator, Microsoft Authenticator, Authy, 1Password and others.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Decodes base32 (case, spaces and = padding are ignored). Returns null when the text is not base32. */
export function base32Decode(text) {
  const clean = String(text ?? '').replace(/[\s=-]/g, '').toUpperCase();
  if (!clean) return null;
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index === -1) return null;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** A new random secret (160 bits), as base32 text. */
export function generateSecret(bytes = 20) {
  return base32Encode(randomBytes(bytes));
}

function hotp(key, counter, digits, algorithm) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac(algorithm, key).update(message).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** The code for the 30-second step that contains `now` (milliseconds). */
export function totpCode(secret, { now = Date.now(), step = 30, digits = 6, algorithm = 'sha1', offset = 0 } = {}) {
  const key = Buffer.isBuffer(secret) ? secret : base32Decode(secret);
  if (!key) throw new Error('The authenticator secret is not valid base32.');
  return hotp(key, Math.floor(now / 1000 / step) + offset, digits, algorithm);
}

export const currentStep = (now = Date.now(), step = 30) => Math.floor(now / 1000 / step);

/**
 * Checks a 6-digit code, allowing `window` steps either side of now (for small clock differences).
 * Only steps after `afterStep` are accepted, so a code that was already used cannot be used again.
 * Returns the matching step number, or null.
 */
export function verifyTotp(secret, code, { now = Date.now(), window = 1, afterStep = -1, step = 30, digits = 6 } = {}) {
  const text = String(code ?? '').replace(/\s/g, '');
  if (!new RegExp(`^\\d{${digits}}$`).test(text)) return null;
  const key = base32Decode(secret);
  if (!key) return null;
  const nowStep = currentStep(now, step);
  const given = Buffer.from(text);
  let matched = null;
  // Every step is always checked, so timing does not reveal which one matched.
  for (let offset = -window; offset <= window; offset += 1) {
    const candidate = nowStep + offset;
    const expected = Buffer.from(hotp(key, candidate, digits, 'sha1'));
    if (timingSafeEqual(given, expected) && candidate > afterStep && (matched === null || candidate > matched)) {
      matched = candidate;
    }
  }
  return matched;
}

/** The otpauth:// link that authenticator apps read from a QR code. */
export function otpauthUri({ secret, account, issuer }) {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const params = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: '6', period: '30' });
  return `otpauth://totp/${label}?${params.toString()}`;
}
