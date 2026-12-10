import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSecret, totpCode } from '../../src/lib/totp.js';
import { createAdminAuth, hashPassword, COOKIE_NAME } from '../../src/lib/admin-auth.js';
import { createAdminLog } from '../../src/lib/admin-log.js';
import { createAdminHandlers } from '../../src/routes/admin-handlers.js';
import { renderFileLite } from './ejs-lite.js';

const VIEWS = fileURLToPath(new URL('../../views/', import.meta.url));
export const PASSWORD = 'correct horse battery staple';
const silent = { warn() {}, error() {}, info() {} };

// Use the real `ejs` package when it is installed; otherwise the small stand-in.
let realEjs = null;
try { realEjs = (await import('ejs')).default; } catch { /* not installed here */ }

const render = (view, data, callback) => {
  const file = resolve(VIEWS, `${view}.ejs`);
  const done = realEjs
    ? realEjs.renderFile(file, data, { views: [VIEWS] })
    : renderFileLite(file, data);
  Promise.resolve(done).then((html) => callback(null, html), (error) => callback(error));
};

function createRes() {
  let finish;
  const finished = new Promise((resolveFinished) => { finish = resolveFinished; });
  const res = {
    statusCode: 200,
    headers: {},
    setCookies: [],
    body: '',
    location: null,
    app: { locals: { assetVersion: 'test' } },
    headersSent: false,
    finished,
    status(code) { res.statusCode = code; return res; },
    type() { return res; },
    setHeader(name, value) { res.headers[name.toLowerCase()] = value; },
    append(name, value) { if (name.toLowerCase() === 'set-cookie') res.setCookies.push(value); else res.headers[name.toLowerCase()] = value; },
    render,
    send(body) { res.body = String(body); res.headersSent = true; finish(res); return res; },
    redirect(codeOrUrl, maybeUrl) {
      res.statusCode = maybeUrl ? codeOrUrl : 302;
      res.location = maybeUrl ?? codeOrUrl;
      res.headersSent = true;
      finish(res);
    },
  };
  return res;
}

/**
 * Drives the admin handlers like a browser would, without a web server.
 * Usage: const h = await createHarness({ db }); await h.signIn(); const r = await h.get('productList', { query });
 */
export async function createHarness({ db, env = {}, requireHttps = false, start = 1_700_000_000_000 } = {}) {
  const clock = { now: start };
  const dir = mkdtempSync(join(tmpdir(), 'battery-mart-admin-'));
  const totpSecret = generateSecret();
  const config = {
    ADMIN_PASSWORD_HASH: await hashPassword(PASSWORD),
    ADMIN_TOTP_SECRET: totpSecret,
    SESSION_SECRET: 's'.repeat(48),
    SHOP_DATA_DIR: dir,
    ...env,
  };
  const auth = createAdminAuth({ env: config, dir, now: () => clock.now, log: silent });
  const audit = createAdminLog({ dir, log: silent });
  const handlers = createAdminHandlers({ db, env: config, dir, auth, audit, log: silent, requireHttps });
  let cookie = '';

  async function call(name, { method = 'GET', body, query = {}, params = {}, secure = false, ip = '10.0.0.1', session = true, headers = {} } = {}) {
    const res = createRes();
    const req = { method, body, query, params, secure, ip, headers: { ...(cookie ? { cookie } : {}), ...headers }, app: res.app };
    let failure = null;
    const next = (error) => { if (error) failure = error; res.headersSent = true; res.finish?.(); resolveFinishedWithError(); };
    let resolveFinishedWithError = () => {};
    const errorSignal = new Promise((resolveError) => { resolveFinishedWithError = resolveError; });

    const run = async () => {
      let proceed = true;
      handlers.headers(req, res, () => {});
      if (session) {
        proceed = false;
        handlers.requireSession(req, res, () => { proceed = true; });
      }
      if (proceed) await handlers[name](req, res, next);
    };
    await run().catch((error) => { failure = error; });
    if (!failure && !res.headersSent) await Promise.race([res.finished, errorSignal]);
    if (failure) {
      // behave like the router: pass it to the admin error page
      const errorRes = createRes();
      await new Promise((resolveError) => {
        handlers.errorPage(failure, req, errorRes, () => resolveError());
        errorRes.finished.then(resolveError);
      });
      errorRes.failure = failure;
      return Object.assign(errorRes, { failure });
    }
    return res;
  }

  const harness = {
    dir, auth, audit, handlers, clock, totpSecret,
    code: (offset = 0) => totpCode(totpSecret, { now: clock.now, offset }),
    get cookie() { return cookie; },
    setCookie(value) { cookie = value; },
    call,
    get: (name, options) => call(name, { ...options, method: 'GET' }),
    post: (name, body, options) => call(name, { ...options, method: 'POST', body }),

    /** The CSRF token printed in a page's forms. */
    csrf(res) {
      const match = /name="_csrf" value="([^"]+)"/.exec(res.body);
      if (!match) throw new Error('No CSRF token on the page');
      return match[1].replace(/&#34;/g, '"');
    },

    /** Signs in through the real login form and keeps the session cookie. */
    async signIn({ password = PASSWORD, code } = {}) {
      const form = await call('loginForm', { session: false });
      const result = await call('login', {
        method: 'POST', session: false, secure: true,
        body: { _csrf: harness.csrf(form), password, code: code ?? harness.code() },
      });
      const set = result.setCookies.find((value) => value.startsWith(`${COOKIE_NAME}=`));
      if (set) cookie = set.split(';')[0];
      return result;
    },

    /** A POST with a fresh CSRF token taken from a page that has a form. */
    async postWithToken(name, pageName, fields, { pageOptions = {}, ...options } = {}) {
      const page = await call(pageName, { method: 'GET', ...pageOptions });
      return call(name, { method: 'POST', body: { _csrf: harness.csrf(page), ...fields }, ...options });
    },
  };
  return harness;
}
