import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// End to end through the real Express router, the real EJS engine and real HTTP:
// sign in with a password and an authenticator code, change the shop phone number and a product,
// and see both on the public website.

process.env.NODE_ENV = 'test';
const dir = mkdtempSync(join(tmpdir(), 'battery-mart-router-'));
process.env.SHOP_DATA_DIR = dir;
for (const key of Object.keys(process.env)) if (key.startsWith('SHOP_') && key !== 'SHOP_DATA_DIR') delete process.env[key];

const { configureWeb, createWebRouter } = await import('../src/routes/web.js');
const { createAdminRouter } = await import('../src/routes/admin-pages.js');
const { createAdminAuth, hashPassword } = await import('../src/lib/admin-auth.js');
const { generateSecret, totpCode } = await import('../src/lib/totp.js');
const { createFakeDb } = await import('./helpers/fake-db.js');

const PASSWORD = 'correct horse battery staple';
const CAR = '3f2b8c1e-5d4a-4e6b-9c7d-0a1b2c3d4e5f';
const silent = { warn() {}, error() {}, info() {} };

async function start({ enabled = true } = {}) {
  const clock = { now: Date.now() };
  const secret = generateSecret();
  const env = enabled
    ? { ADMIN_PASSWORD_HASH: await hashPassword(PASSWORD), ADMIN_TOTP_SECRET: secret, SESSION_SECRET: 'r'.repeat(48), SHOP_DATA_DIR: dir }
    : { SHOP_DATA_DIR: dir };
  const db = createFakeDb({ categories: [{ id: CAR, name: 'Car Batteries', slug: 'car-batteries' }], products: [] });
  const auth = createAdminAuth({ env, dir, now: () => clock.now, log: silent });
  const app = express();
  configureWeb(app);
  app.use('/admin', createAdminRouter({ db, env, dir, auth, log: silent }));
  app.use(createWebRouter(db));
  app.use((req, res) => res.status(404).type('text/plain').send('Page not found.'));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const request = async (path, { method = 'GET', form } = {}) => {
    const response = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: { ...(cookie ? { cookie } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });
    const set = response.headers.getSetCookie?.() ?? [];
    for (const value of set) if (value.startsWith('bm_admin=')) cookie = value.split(';')[0];
    return { response, text: await response.text(), set };
  };
  const csrf = (text) => /name="_csrf" value="([^"]+)"/.exec(text)[1];
  const signIn = async () => {
    clock.now += 31_000; // a new 30-second step, so the code differs from the last one used
    const { text } = await request('/admin/login');
    return request('/admin/login', { method: 'POST', form: { _csrf: csrf(text), password: PASSWORD, code: totpCode(secret, { now: clock.now }) } });
  };
  return { server, db, request, csrf, signIn, clock, secret, close: () => server.close() };
}

test('admin is switched off (a normal 404) until its settings exist', async () => {
  const s = await start({ enabled: false });
  try {
    for (const path of ['/admin', '/admin/login', '/admin/shop', '/admin/products']) {
      const { response, text } = await s.request(path);
      assert.equal(response.status, 404, path);
      assert.match(text, /Page not found/);
    }
    assert.equal((await s.request('/admin/login', { method: 'POST', form: { password: 'x' } })).response.status, 404);
  } finally {
    s.close();
  }
});

test('without a session, admin pages redirect to the login form', async () => {
  const s = await start();
  try {
    for (const path of ['/admin', '/admin/shop', '/admin/products', '/admin/products/new', '/admin/categories/new']) {
      const { response } = await s.request(path);
      assert.equal(response.status, 303, path);
      assert.equal(response.headers.get('location'), '/admin/login', path);
    }
    const login = await s.request('/admin/login');
    assert.equal(login.response.status, 200);
    assert.equal(login.response.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(login.response.headers.get('cache-control'), 'no-store');
  } finally {
    s.close();
  }
});

test('the owner signs in, changes the phone number and a price, and the public site shows both', async () => {
  const s = await start();
  try {
    const login = await s.signIn();
    assert.equal(login.response.status, 303);
    assert.equal(login.response.headers.get('location'), '/admin');
    assert.match(login.set[0], /HttpOnly/);
    assert.match(login.set[0], /SameSite=Strict/);

    // shop information
    const shopPage = await s.request('/admin/shop');
    assert.equal(shopPage.response.status, 200);
    const saved = await s.request('/admin/shop', { method: 'POST', form: { _csrf: s.csrf(shopPage.text), name: 'Router Test Shop', phone: '98765 43210', whatsapp: '98765 43211', hTitle: '', hText: '' } });
    assert.equal(saved.response.status, 303);

    // a category already exists; add a product
    const newPage = await s.request('/admin/products/new');
    const created = await s.request('/admin/products/new', { method: 'POST', form: {
      _csrf: s.csrf(newPage.text), name: 'Router Test Battery', brand: 'Voltra', sku: 'RT-1', categoryId: CAR, price: '4999', active: 'on',
    } });
    assert.equal(created.response.status, 303);
    assert.equal(created.response.headers.get('location'), '/admin/products?saved=router-test-battery');

    const list = await s.request('/admin/products?saved=router-test-battery');
    assert.match(list.text, /Router Test Battery/);

    // the public site
    const contact = await s.request('/contact');
    assert.match(contact.text, /Router Test Shop/);
    assert.match(contact.text, /tel:\+919876543210/);
    const detail = await s.request('/products/router-test-battery');
    assert.equal(detail.response.status, 200);
    assert.match(detail.text, /₹4,999/);

    // change the price
    const id = s.db._products[0].id;
    const editPage = await s.request(`/admin/products/${id}`);
    await s.request(`/admin/products/${id}`, { method: 'POST', form: {
      _csrf: s.csrf(editPage.text), name: 'Router Test Battery', brand: 'Voltra', sku: 'RT-1', categoryId: CAR, price: '4599.50', active: 'on',
    } });
    assert.match((await s.request('/products/router-test-battery')).text, /₹4,599\.50/);

    // sign out
    const out = await s.request('/admin/logout', { method: 'POST', form: { _csrf: s.csrf(editPage.text) } });
    assert.equal(out.response.status, 303);
    assert.match(out.set[0], /Max-Age=0/);
  } finally {
    s.close();
  }
});

test('a form without the CSRF token is refused, and unknown admin paths show the website 404', async () => {
  const s = await start();
  try {
    await s.signIn();
    const res = await s.request('/admin/shop', { method: 'POST', form: { name: 'No token' } });
    assert.equal(res.response.status, 403);
    assert.match(res.text, /This page has expired/);
    const unknown = await s.request('/admin/does-not-exist');
    assert.equal(unknown.response.status, 404);
  } finally {
    s.close();
  }
});
