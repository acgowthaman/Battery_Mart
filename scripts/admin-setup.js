// npm run admin:setup [-- --password-only | --authenticator-only]
// Run this on the server. It prints the lines to paste into .env and, for a new authenticator,
// stores the hashed recovery codes in data/admin-recovery.json. Nothing is sent anywhere.
import 'dotenv/config';
import { createInterface } from 'node:readline';
import { buildSetup, parseSetupArgs } from '../src/lib/admin-setup.js';
import { MIN_PASSWORD_LENGTH, writeRecoveryCodes } from '../src/lib/admin-auth.js';
import { dataDir } from '../src/lib/shop-store.js';

const options = parseSetupArgs(process.argv.slice(2));
if (options.error) {
  console.error(`${options.error}\nUsage: npm run admin:setup [-- --password-only | --authenticator-only]`);
  process.exit(2);
}

const interactive = Boolean(process.stdin.isTTY);
let pipedLines = null;

/** Asks for a value without showing it on screen. When input is piped (no terminal), reads the next line instead. */
async function askHidden(prompt) {
  if (!interactive) {
    pipedLines ??= createInterface({ input: process.stdin })[Symbol.asyncIterator]();
    const next = await pipedLines.next();
    return next.done ? '' : next.value;
  }
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const finish = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      process.stdout.write('\n');
      resolve(value);
    };
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n' || char === '\u0004') return finish();
        if (char === '\u0003') { stdin.setRawMode(false); process.stdout.write('\n'); process.exit(130); }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else if (char >= ' ') value += char;
      }
    };
    stdin.on('data', onData);
  });
}

try {
  let password = null;
  if (options.changePassword) {
    password = await askHidden(`New admin password (at least ${MIN_PASSWORD_LENGTH} characters): `);
    if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`The password must have at least ${MIN_PASSWORD_LENGTH} characters.`);
    const again = await askHidden('Type it again: ');
    if (again !== password) throw new Error('The two passwords do not match. Nothing was changed.');
  }

  const hasSessionSecret = String(process.env.SESSION_SECRET ?? '').length >= 32;
  const setup = await buildSetup({
    password,
    changePassword: options.changePassword,
    changeAuthenticator: options.changeAuthenticator,
    hasSessionSecret,
    shopName: process.env.SHOP_NAME || 'Battery Mart',
  });

  if (setup.recoveryCodes) writeRecoveryCodes(setup.recoveryCodes, dataDir());

  console.log('\n=== 1. Paste these lines into .env (replace any old ones) ===\n');
  console.log(setup.envLines.join('\n'));

  if (setup.secret) {
    console.log('\n=== 2. Add the authenticator to your phone ===\n');
    console.log('Open your authenticator app (Google Authenticator, Microsoft Authenticator, Authy, 1Password...),');
    console.log('choose "add account" and scan this code, or type the text code by hand (time-based, 6 digits).\n');
    try {
      const { default: qr } = await import('qrcode-terminal');
      qr.generate(setup.uri, { small: true });
    } catch {
      console.log('(The QR picture needs the qrcode-terminal package: run npm install. Use the text code below meanwhile.)');
    }
    console.log(`\nText code: ${setup.secret}`);
    console.log(`Link:      ${setup.uri}`);

    console.log('\n=== 3. Recovery codes (shown ONCE: print or write them down, keep them safe) ===\n');
    console.log('Each works one time, in place of the 6-digit code, if the phone is lost.\n');
    for (const code of setup.recoveryCodes) console.log(`  ${code}`);
    console.log(`\nOnly their hashes were saved, in ${dataDir()}/admin-recovery.json`);
  }

  console.log('\n=== Last step ===\n');
  console.log('Restart the app. Everyone who is signed in to the admin is signed out.');
  console.log('Check that the server clock is accurate (time sync on), because authenticator codes depend on it.');
  process.exit(0);
} catch (error) {
  console.error(`\n${error.message}`);
  process.exit(1);
}
