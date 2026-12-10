import {
  MIN_PASSWORD_LENGTH, generateRecoveryCodes, hashPassword,
} from './admin-auth.js';
import { generateSecret, otpauthUri } from './totp.js';
import { randomBytes } from 'node:crypto';

/**
 * The data behind `npm run admin:setup`, kept free of any terminal handling so it can be tested.
 *
 * changePassword      -> a new ADMIN_PASSWORD_HASH line
 * changeAuthenticator -> a new ADMIN_TOTP_SECRET line, a QR link and 10 new recovery codes
 * SESSION_SECRET is added only when none is set yet.
 */
export async function buildSetup({
  password, changePassword = true, changeAuthenticator = true, hasSessionSecret = false, shopName = 'Battery Mart',
} = {}) {
  if (!changePassword && !changeAuthenticator) throw new Error('Nothing to set up.');
  const result = { envLines: [], recoveryCodes: null, secret: null, uri: null };

  if (changePassword) {
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`The password must have at least ${MIN_PASSWORD_LENGTH} characters.`);
    }
    result.envLines.push(`ADMIN_PASSWORD_HASH=${await hashPassword(password)}`);
  }
  if (changeAuthenticator) {
    result.secret = generateSecret();
    result.uri = otpauthUri({ secret: result.secret, account: 'admin', issuer: shopName });
    result.recoveryCodes = generateRecoveryCodes();
    result.envLines.push(`ADMIN_TOTP_SECRET=${result.secret}`);
  }
  if (!hasSessionSecret) result.envLines.push(`SESSION_SECRET=${randomBytes(32).toString('hex')}`);
  return result;
}

/** Reads the command-line flags. Returns { changePassword, changeAuthenticator } or { error }. */
export function parseSetupArgs(args) {
  const known = new Set(['--password-only', '--authenticator-only']);
  const unknown = args.filter((arg) => !known.has(arg));
  if (unknown.length) return { error: `Unknown option: ${unknown.join(' ')}` };
  const passwordOnly = args.includes('--password-only');
  const authenticatorOnly = args.includes('--authenticator-only');
  if (passwordOnly && authenticatorOnly) return { error: 'Use only one of --password-only and --authenticator-only.' };
  return { changePassword: !authenticatorOnly, changeAuthenticator: !passwordOnly };
}
