import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';

const { createHarness, PASSWORD } = await import('./helpers/admin-harness.js');
const { createFakeDb } = await import('./helpers/fake-db.js');
const { getShop } = await import('../src/lib/shop.js');
const { listBackups } = await import('../src/lib/shop-store.js');
const { createAdminHandlers } = await import('../src/routes/admin-handlers.js');

const CAR = '3f2b8c1e-5d4a-4e6b-9c7d-0a1b2c3d4e5f';
const BIKE = '4a3c9d2f-6e5b-4f7c-8d8e-1b2c3d4e5f60';
const categories = () => [
  { id: CAR, name: 'Car Batteries', slug: 'car-batteries' },
  { id: BIKE, name: 'Bike Batteries', slug: 'bike-batteries' },
];
const product = (n, extra = {}) => ({
  id: `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`,
  name: `Battery ${n}`, slug: `battery-${n}`, brand: n % 2 ? 'Voltra' : 'Exide', sku: `SKU-${n}`,
  description: null, imageUrl: null, pricePaise: 100000 + n, stock: 3, active: true, categoryId: CAR,
  createdAt: new Date(2026, 0, n), updatedAt: new Date(2026, 0, n), ...extra,
});

async function signedIn({ products = [], env, requireHttps } = {}) {
  const db = createFakeDb({ categories: categories(), products });
  const h = await createHarness({ db, env, requireHttps });
  const login = await h.signIn();
  assert.equal(login.statusCode, 303, 'sign-in works');
  return { h, db };
}

const productForm = (extra = {}) => ({
  name: '12V 35Ah Car Battery', brand: 'Voltra', sku: 'VT-CAR-35', categoryId: CAR, price: '4,999', active: 'on', description: '', imageUrl: '', ...extra,
});

const auditLines = (h) => {
  try { return readFileSync(h.audit.path, 'utf8').trim().split('\n').map((line) => JSON.parse(line)); } catch { return []; }
};

// ---------- switched off ----------

test('the admin reports itself switched off when a setting is missing', async () => {
  const h = createAdminHandlers({
    db: createFakeDb(), env: { SHOP_DATA_DIR: '/nonexistent', ADMIN_PASSWORD_HASH: 'x' }, log: { warn() {}, error() {} },
  });
  assert.equal(h.enabled, false);
});

// ---------- sign in ----------

test('without a session, every admin page redirects to the login form', async () => {
  const db = createFakeDb({ categories: categories() });
  const h = await createHarness({ db });
  for (const name of ['dashboard', 'shopForm', 'productList', 'productNew', 'categoryForm']) {
    const res = await h.get(name);
    assert.equal(res.statusCode, 303, name);
    assert.equal(res.location, '/admin/login', name);
  }
  for (const name of ['shopSave', 'productCreate', 'productBulk', 'categoryCreate', 'logout']) {
    const res = await h.post(name, { _csrf: 'x' });
    assert.equal(res.location, '/admin/login', name);
  }
});

test('login form: signs in, sets a protective cookie, and the pages carry no-index and no-store headers', async () => {
  const db = createFakeDb({ categories: categories() });
  const h = await createHarness({ db });
  const form = await h.get('loginForm', { session: false });
  assert.equal(form.statusCode, 200);
  assert.match(form.body, /name="password"/);
  assert.match(form.body, /name="code"/);
  assert.equal(form.headers['x-robots-tag'], 'noindex, nofollow');
  assert.equal(form.headers['cache-control'], 'no-store');
  assert.match(form.body, /<meta name="robots" content="noindex, nofollow">/);

  const res = await h.signIn();
  assert.equal(res.statusCode, 303);
  assert.equal(res.location, '/admin');
  const cookie = res.setCookies[0];
  for (const part of ['HttpOnly', 'SameSite=Strict', 'Path=/admin', 'Max-Age=28800', 'Secure']) assert.ok(cookie.includes(part), part);
  assert.equal((await h.get('dashboard')).statusCode, 200);
  assert.equal((await h.get('loginForm', { session: false })).location, '/admin', 'already signed in');
});

test('wrong password, wrong code, reused code and a missing CSRF token are all refused with the same message', async () => {
  const db = createFakeDb({ categories: categories() });
  const h = await createHarness({ db });
  const attempt = async (fields, csrf = true) => {
    const form = await h.get('loginForm', { session: false });
    return h.post('login', { ...(csrf ? { _csrf: h.csrf(form) } : {}), ...fields }, { session: false, secure: true });
  };
  const wrongPassword = await attempt({ password: 'not the password', code: h.code() });
  const wrongCode = await attempt({ password: PASSWORD, code: '000000' });
  assert.equal(wrongPassword.statusCode, 401);
  assert.equal(wrongCode.statusCode, 401);
  for (const res of [wrongPassword, wrongCode]) assert.match(res.body, /Incorrect password or code\./);
  assert.equal(res(wrongPassword), res(wrongCode), 'the two failures cannot be told apart');
  function res(r) { return r.body.match(/alert--error[^>]*>([^<]*)</)?.[1]; }

  const noToken = await attempt({ password: PASSWORD, code: h.code() }, false);
  assert.equal(noToken.statusCode, 400);
  assert.match(noToken.body, /page expired/);
  assert.equal(noToken.setCookies.length, 0);

  const good = await attempt({ password: PASSWORD, code: h.code() });
  assert.equal(good.statusCode, 303);
  const h2 = await createHarness({ db }); // a new harness has its own secret, so reuse is shown on the same one:
  void h2;
  const reused = await attempt({ password: PASSWORD, code: h.code() });
  assert.equal(reused.statusCode, 401, 'a code that was already used is refused');
});

test('five failures lock the address out; the lock is announced without saying which part was wrong', async () => {
  const db = createFakeDb({ categories: categories() });
  const h = await createHarness({ db });
  for (let i = 0; i < 5; i += 1) {
    const form = await h.get('loginForm', { session: false });
    await h.post('login', { _csrf: h.csrf(form), password: 'wrong password!', code: '000000' }, { session: false, secure: true });
  }
  const form = await h.get('loginForm', { session: false });
  const locked = await h.post('login', { _csrf: h.csrf(form), password: PASSWORD, code: h.code() }, { session: false, secure: true });
  assert.equal(locked.statusCode, 429);
  assert.match(locked.body, /Too many failed attempts\. Try again in about 15 minutes\./);
  assert.equal(locked.setCookies.length, 0);
  // the audit log records failures and the block, never the password or code
  const events = auditLines(h).map((line) => line.event);
  assert.ok(events.includes('login.failure') && events.includes('login.blocked'));
  assert.ok(!readFileSync(h.audit.path, 'utf8').includes(PASSWORD));
});

test('in production mode, signing in over plain HTTP is refused', async () => {
  const db = createFakeDb({ categories: categories() });
  const h = await createHarness({ db, requireHttps: true });
  const form = await h.get('loginForm', { session: false });
  const plain = await h.post('login', { _csrf: h.csrf(form), password: PASSWORD, code: h.code() }, { session: false, secure: false });
  assert.equal(plain.statusCode, 400);
  assert.match(plain.body, /secure connection/);
  const secure = await h.post('login', { _csrf: h.csrf(form), password: PASSWORD, code: h.code() }, { session: false, secure: true });
  assert.equal(secure.statusCode, 303);
});

test('sessions end after 8 hours and on sign-out; forms need the CSRF token', async () => {
  const { h } = await signedIn();
  const page = await h.get('shopForm');
  const token = h.csrf(page);
  const missing = await h.post('shopSave', { name: 'No token' });
  assert.equal(missing.statusCode, 403);
  assert.match(missing.body, /This page has expired/);
  assert.equal(getShop({ dir: h.dir, env: {} }).name, 'Battery Mart', 'nothing was saved');
  const wrong = await h.post('shopSave', { _csrf: token.slice(0, -3) + 'AAA', name: 'Bad token' });
  assert.equal(wrong.statusCode, 403);

  const out = await h.post('logout', { _csrf: token });
  assert.equal(out.location, '/admin/login');
  assert.match(out.setCookies[0], /Max-Age=0/);

  const again = await signedIn();
  again.h.clock.now += 8 * 3600_000 + 1000;
  assert.equal((await again.h.get('dashboard')).location, '/admin/login', 'expired session');
});

// ---------- shop information ----------

test('shop info: shows the current values, saves, and the website reads the change straight away', async () => {
  const { h } = await signedIn();
  const form = await h.get('shopForm');
  assert.equal(form.statusCode, 200);
  assert.match(form.body, /come from the <code>\.env<\/code> file/);

  const saved = await h.postWithToken('shopSave', 'shopForm', {
    name: 'Sample Battery Shop', description: 'Batteries for every vehicle', phone: '98765 43210', whatsapp: '+91 98765 43211',
    address: '12 Sample Street\nSample Town 600000', hours: 'Mon to Sat: 9 am to 8 pm\nSunday: closed',
    directionsUrl: 'https://maps.example.com/shop', about: 'First paragraph.\n\nSecond paragraph.',
    hTitle: ['Genuine batteries', '', ''], hText: ['With warranty', '', ''], showStock: 'on',
  });
  assert.equal(saved.statusCode, 303);
  assert.equal(saved.location, '/admin/shop?saved=1');

  const shop = getShop({ dir: h.dir, env: {} });
  assert.equal(shop.source, 'file');
  assert.equal(shop.name, 'Sample Battery Shop');
  assert.equal(shop.phone.dial, '+919876543210');
  assert.equal(shop.whatsapp.dial, '+919876543211');
  assert.deepEqual(shop.address, ['12 Sample Street', 'Sample Town 600000']);
  assert.deepEqual(shop.about, ['First paragraph.', 'Second paragraph.']);
  assert.deepEqual(shop.highlights, [{ title: 'Genuine batteries', text: 'With warranty' }]);
  assert.equal(shop.showStock, true);

  const after = await h.get('shopForm', { query: { saved: '1' } });
  assert.match(after.body, /Saved\. The website now shows these details\./);
  assert.match(after.body, /\+91 98765 43210/);
  assert.match(after.body, /Sample Battery Shop/);
  assert.doesNotMatch(after.body, /come from the <code>\.env<\/code> file/);

  const log = auditLines(h).find((line) => line.event === 'shop.update');
  assert.equal(log.changes.phone.to, '+919876543210');
  assert.equal(log.changes.name.to, 'Sample Battery Shop');
});

test('shop info: invalid values save nothing, keep what was typed and name each problem', async () => {
  const { h } = await signedIn();
  const res = await h.postWithToken('shopSave', 'shopForm', {
    name: '', phone: '12345', whatsapp: '', address: 'ok', hours: '', directionsUrl: 'http://insecure.example',
    about: '', hTitle: ['', '', ''], hText: ['text without title', '', ''],
  });
  assert.equal(res.statusCode, 422);
  assert.match(res.body, /Nothing was saved/);
  for (const message of ['Shop name is required', 'Phone number is not valid', 'https://', 'needs a title']) assert.match(res.body, new RegExp(message));
  assert.match(res.body, /value="12345"/, 'what was typed is kept');
  assert.match(res.body, /aria-invalid="true"/);
  assert.equal(listBackups(h.dir).length, 0);
  assert.equal(getShop({ dir: h.dir, env: {} }).source, 'env');
});

test('shop info: an earlier version can be restored, and the mistake is itself backed up', async () => {
  const { h } = await signedIn();
  const save = (name, phone) => h.postWithToken('shopSave', 'shopForm', { name, phone, hTitle: [''], hText: [''] });
  await save('Original Shop', '9876543210');
  await save('Mistaken Shop', '9111111111');
  assert.equal(getShop({ dir: h.dir, env: {} }).name, 'Mistaken Shop');

  const page = await h.get('shopForm');
  assert.match(page.body, /Earlier versions/);
  const [backup] = listBackups(h.dir);
  assert.match(page.body, new RegExp(`value="${backup}"`));

  const restored = await h.postWithToken('shopRestore', 'shopForm', { backup });
  assert.equal(restored.location, '/admin/shop?restored=1');
  assert.equal(getShop({ dir: h.dir, env: {} }).name, 'Original Shop');
  assert.equal(getShop({ dir: h.dir, env: {} }).phone.dial, '+919876543210');
  assert.ok(auditLines(h).some((line) => line.event === 'shop.restore' && line.changes.name.to === 'Original Shop'));

  const bad = await h.postWithToken('shopRestore', 'shopForm', { backup: '../../etc/passwd' });
  assert.equal(bad.statusCode, 422);
});

test('shop info: a damaged shop file is explained on the page and can be replaced by saving', async () => {
  const { h } = await signedIn();
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(h.dir, 'shop.json'), '{"name": "half');
  const page = await h.get('shopForm');
  assert.match(page.body, /saved shop file is damaged/);
  const saved = await h.postWithToken('shopSave', 'shopForm', { name: 'Recovered Shop', hTitle: [''], hText: [''] });
  assert.equal(saved.statusCode, 303);
  assert.equal(getShop({ dir: h.dir, env: {} }).name, 'Recovered Shop');
});

test('shop info: markup in a value is shown as text', async () => {
  const { h } = await signedIn();
  await h.postWithToken('shopSave', 'shopForm', { name: '<script>alert(1)</script> Shop', hTitle: [''], hText: [''] });
  const page = await h.get('shopForm');
  assert.doesNotMatch(page.body, /<script>alert\(1\)<\/script>/);
  assert.match(page.body, /&lt;script&gt;alert\(1\)&lt;\/script&gt; Shop/);
});

// ---------- products ----------

test('adding a product: slug generated, price in paise, saved message with a link to the site', async () => {
  const { h, db } = await signedIn();
  const form = await h.get('productNew');
  assert.match(form.body, /name="sku"/);
  assert.doesNotMatch(form.body, /name="stock"/, 'stock is hidden while "show stock" is off');
  assert.match(form.body, /<option value="3f2b8c1e[^>]*>Car Batteries/);

  const res = await h.postWithToken('productCreate', 'productNew', productForm());
  assert.equal(res.statusCode, 303);
  assert.equal(res.location, '/admin/products?saved=12v-35ah-car-battery');
  const [created] = db._products;
  assert.equal(created.slug, '12v-35ah-car-battery');
  assert.equal(created.pricePaise, 499900);
  assert.equal(created.active, true);
  assert.equal(created.stock, 0);
  assert.equal(created.description, null);

  const list = await h.get('productList', { query: { saved: created.slug } });
  assert.match(list.body, /Saved &#34;12V 35Ah Car Battery&#34;\./);
  assert.match(list.body, /href="\/products\/12v-35ah-car-battery"/);
  assert.equal(auditLines(h).find((line) => line.event === 'product.create').sku, 'VT-CAR-35');
});

test('a blank price means Ask for price, and hidden products get no website link', async () => {
  const { h, db } = await signedIn();
  await h.postWithToken('productCreate', 'productNew', productForm({ price: '', active: undefined, sku: 'NOPRICE-1', name: 'Bike Battery 12V 9Ah' }));
  const [created] = db._products;
  assert.equal(created.pricePaise, 0);
  assert.equal(created.active, false);
  const list = await h.get('productList', { query: { saved: created.slug } });
  assert.doesNotMatch(list.body, /View on the website/);
  assert.match(list.body, /Not set/);
});

test('two products with the same name get different page addresses', async () => {
  const { h, db } = await signedIn();
  await h.postWithToken('productCreate', 'productNew', productForm({ sku: 'A-1' }));
  await h.postWithToken('productCreate', 'productNew', productForm({ sku: 'A-2' }));
  await h.postWithToken('productCreate', 'productNew', productForm({ sku: 'A-3' }));
  assert.deepEqual(db._products.map((p) => p.slug), ['12v-35ah-car-battery', '12v-35ah-car-battery-2', '12v-35ah-car-battery-3']);
});

test('a duplicate model/SKU is refused with a clear message, even if the capital letters differ', async () => {
  const { h, db } = await signedIn({ products: [product(1, { sku: 'VT-CAR-35', name: 'Existing battery' })] });
  const res = await h.postWithToken('productCreate', 'productNew', productForm({ sku: 'vt-car-35' }));
  assert.equal(res.statusCode, 422);
  assert.match(res.body, /Another product \(&#34;Existing battery&#34;\) already uses this model\/SKU/);
  assert.match(res.body, /value="12V 35Ah Car Battery"/, 'the rest of the form is kept');
  assert.equal(db._products.length, 1);
});

test('product form problems: nothing is saved and every field is explained', async () => {
  const { h, db } = await signedIn();
  const res = await h.postWithToken('productCreate', 'productNew', { name: 'x', brand: '', sku: '', categoryId: '', price: '12.345', imageUrl: 'http://a.example/x.jpg' });
  assert.equal(res.statusCode, 422);
  for (const message of ['at least 2 characters', 'Enter the brand', 'Enter the model or SKU', 'Choose a category', 'price in rupees', 'https://']) assert.match(res.body, new RegExp(message));
  assert.equal(db._products.length, 0);
});

test('a category that disappeared is reported instead of failing', async () => {
  const { h, db } = await signedIn();
  const res = await h.postWithToken('productCreate', 'productNew', productForm({ categoryId: '99999999-9999-4999-8999-999999999999' }));
  assert.equal(res.statusCode, 422);
  assert.match(res.body, /That category no longer exists/);
  assert.equal(db._products.length, 0);
});

test('editing: values are filled in, the page address stays locked, changes are logged with old and new values', async () => {
  const existing = product(1, { name: 'Old name', slug: 'old-name', sku: 'OLD-1', pricePaise: 100000 });
  const { h, db } = await signedIn({ products: [existing] });
  const params = { id: existing.id };
  const page = await h.get('productEdit', { params });
  assert.match(page.body, /value="Old name"/);
  assert.match(page.body, /value="1000"/);
  assert.match(page.body, /<code>\/products\/old-name<\/code>/);

  const res = await h.postWithToken('productUpdate', 'productEdit', productForm({ name: 'Completely new name', sku: 'OLD-1', price: '1,299.50', active: undefined, categoryId: BIKE }), { pageOptions: { params }, params });
  assert.equal(res.statusCode, 303);
  assert.equal(res.location, '/admin/products?saved=old-name');
  const saved = db._products[0];
  assert.equal(saved.slug, 'old-name', 'slug is locked');
  assert.equal(saved.name, 'Completely new name');
  assert.equal(saved.pricePaise, 129950);
  assert.equal(saved.active, false);
  assert.equal(saved.categoryId, BIKE);
  assert.equal(saved.stock, 3, 'stock is untouched while its field is not on the form');

  const entry = auditLines(h).find((line) => line.event === 'product.update');
  assert.deepEqual(entry.changes.pricePaise, { from: 100000, to: 129950 });
  assert.deepEqual(entry.changes.active, { from: true, to: false });
  assert.ok(!('slug' in entry.changes));
});

test('saving a product without changes writes no audit entry; keeping its own SKU is allowed', async () => {
  const existing = product(1, { sku: 'SAME-1', name: 'Same name', pricePaise: 50000 });
  const { h } = await signedIn({ products: [existing] });
  const params = { id: existing.id };
  const res = await h.postWithToken('productUpdate', 'productEdit', productForm({ name: 'Same name', sku: 'SAME-1', brand: existing.brand, price: '500' }), { pageOptions: { params }, params });
  assert.equal(res.statusCode, 303);
  assert.ok(!auditLines(h).some((line) => line.event === 'product.update'));
});

test('editing onto another product\'s SKU is refused', async () => {
  const { h, db } = await signedIn({ products: [product(1, { sku: 'ONE' }), product(2, { sku: 'TWO' })] });
  const params = { id: db._products[1].id };
  const res = await h.postWithToken('productUpdate', 'productEdit', productForm({ sku: 'one' }), { pageOptions: { params }, params });
  assert.equal(res.statusCode, 422);
  assert.match(res.body, /already uses this model\/SKU/);
  assert.equal(db._products[1].sku, 'TWO');
});

test('unknown or malformed product ids give a clear not-found page', async () => {
  const { h } = await signedIn();
  for (const id of ['not-a-uuid', '99999999-9999-4999-8999-999999999999']) {
    const res = await h.get('productEdit', { params: { id } });
    assert.equal(res.statusCode, 404);
    assert.match(res.body, /Product not found/);
  }
});

test('stock appears on the form only when "show stock" is on, and is then saved', async () => {
  const { h, db } = await signedIn({ products: [product(1, { stock: 4 })] });
  await h.postWithToken('shopSave', 'shopForm', { name: 'Shop', showStock: 'on', hTitle: [''], hText: [''] });
  const params = { id: db._products[0].id };
  const page = await h.get('productEdit', { params });
  assert.match(page.body, /name="stock"/);
  assert.match(page.body, /value="4"/);
  await h.postWithToken('productUpdate', 'productEdit', productForm({ sku: 'SKU-1', stock: '0' }), { pageOptions: { params }, params });
  assert.equal(db._products[0].stock, 0);
  const bad = await h.postWithToken('productUpdate', 'productEdit', productForm({ sku: 'SKU-1', stock: '-5' }), { pageOptions: { params }, params });
  assert.equal(bad.statusCode, 422);
  assert.match(bad.body, /whole number/);
  const shopPage = await h.get('shopForm');
  assert.match(shopPage.body, /1 shown product currently has stock 0/);
});

test('product list: filters, counts, search, and the Needs price quick filter', async () => {
  const products = [
    product(1, { pricePaise: 0, name: 'Alpha', brand: 'Exide', sku: 'AL-1' }),
    product(2, { pricePaise: 0, active: false, name: 'Beta', brand: 'Exide', sku: 'BE-2', categoryId: BIKE }),
    product(3, { name: 'Gamma', brand: 'Voltra', sku: 'GA-3' }),
    product(4, { active: false, name: 'Delta', brand: 'Voltra', sku: 'DE-4', categoryId: BIKE }),
  ];
  const { h } = await signedIn({ products });
  const all = await h.get('productList');
  assert.equal(all.statusCode, 200);
  assert.match(all.body, /Needs price \(2\)/);
  assert.match(all.body, /Hidden \(2\)/);
  assert.match(all.body, /Shown \(2\)/);
  for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta']) assert.match(all.body, new RegExp(name));

  const names = (res) => ['Alpha', 'Beta', 'Gamma', 'Delta'].filter((name) => new RegExp(`<strong>${name}</strong>`).test(res.body));
  assert.deepEqual(names(await h.get('productList', { query: { filter: 'needs-price' } })), ['Alpha', 'Beta']);
  assert.deepEqual(names(await h.get('productList', { query: { status: 'hidden' } })), ['Beta', 'Delta']);
  assert.deepEqual(names(await h.get('productList', { query: { status: 'shown' } })), ['Alpha', 'Gamma']);
  assert.deepEqual(names(await h.get('productList', { query: { category: 'bike-batteries' } })), ['Beta', 'Delta']);
  assert.deepEqual(names(await h.get('productList', { query: { brand: 'voltra' } })), ['Gamma', 'Delta']);
  assert.deepEqual(names(await h.get('productList', { query: { q: 'ga-3' } })), ['Gamma']);
  assert.deepEqual(names(await h.get('productList', { query: { q: 'exide be' } })), ['Beta']);
  const none = await h.get('productList', { query: { q: 'nothing like this' } });
  assert.match(none.body, /No products match these filters/);
  assert.match((await h.get('productList', { query: { category: "x'; DROP TABLE" } })).body, /Alpha/, 'junk filter values are ignored');
});

test('product list: 25 per page, page links keep the filters, a page past the end redirects', async () => {
  const products = Array.from({ length: 30 }, (_, i) => product(i + 1));
  const { h } = await signedIn({ products });
  const first = await h.get('productList');
  assert.equal((first.body.match(/name="ids"/g) ?? []).length, 25);
  assert.match(first.body, /Page 1 of 2/);
  assert.match(first.body, /href="\/admin\/products\?page=2"/);
  const second = await h.get('productList', { query: { page: '2' } });
  assert.equal((second.body.match(/name="ids"/g) ?? []).length, 5);
  const past = await h.get('productList', { query: { page: '9' } });
  assert.equal(past.statusCode, 302);
  assert.equal(past.location, '/admin/products?page=2');
});

test('product names are escaped in the list', async () => {
  const { h } = await signedIn({ products: [product(1, { name: '<img src=x onerror=alert(1)>', sku: '<b>' })] });
  const res = await h.get('productList');
  assert.doesNotMatch(res.body, /<img src=x/);
  assert.match(res.body, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('bulk show and hide change only the selected products and are logged', async () => {
  const products = [product(1), product(2), product(3)];
  const { h, db } = await signedIn({ products });
  const ids = [products[0].id, products[2].id];
  const hide = await h.postWithToken('productBulk', 'productList', { action: 'hide', ids }, { query: { status: 'shown' } });
  assert.equal(hide.statusCode, 303);
  assert.equal(hide.location, '/admin/products?status=shown&bulk=hidden&n=2');
  assert.deepEqual(db._products.map((p) => p.active), [false, true, false]);
  const notice = await h.get('productList', { query: { bulk: 'hidden', n: '2' } });
  assert.match(notice.body, /2 products hidden from the website\./);
  assert.deepEqual(auditLines(h).find((line) => line.event === 'product.bulk').skus, ['SKU-1', 'SKU-3']);

  await h.postWithToken('productBulk', 'productList', { action: 'show', ids: [products[0].id] });
  assert.deepEqual(db._products.map((p) => p.active), [true, true, false]);

  const nothing = await h.postWithToken('productBulk', 'productList', { action: 'hide' });
  assert.equal(nothing.location, '/admin/products');
  const junk = await h.postWithToken('productBulk', 'productList', { action: 'delete', ids });
  assert.equal(junk.location, '/admin/products');
  const badIds = await h.postWithToken('productBulk', 'productList', { action: 'hide', ids: ['x', "1' OR '1'='1"] });
  assert.equal(badIds.location, '/admin/products');
  assert.deepEqual(db._products.map((p) => p.active), [true, true, false]);
});

// ---------- categories ----------

test('adding a category: slug generated, duplicates refused, list shown beside the form', async () => {
  const { h, db } = await signedIn({ products: [product(1)] });
  const form = await h.get('categoryForm');
  assert.match(form.body, /Car Batteries/);
  assert.match(form.body, /\(1 product\)/);

  const res = await h.postWithToken('categoryCreate', 'categoryForm', { name: '  Solar   Batteries ' });
  assert.equal(res.location, '/admin/categories/new?added=1');
  assert.deepEqual(db._categories.at(-1).slug, 'solar-batteries');
  assert.equal(db._categories.at(-1).name, 'Solar Batteries');
  assert.match((await h.get('categoryForm', { query: { added: '1' } })).body, /Category added\./);

  const sameName = await h.postWithToken('categoryCreate', 'categoryForm', { name: 'car batteries' });
  assert.equal(sameName.statusCode, 422);
  assert.match(sameName.body, /already exists/);
  const sameSlug = await h.postWithToken('categoryCreate', 'categoryForm', { name: 'Solar-Batteries' });
  assert.equal(sameSlug.statusCode, 422);
  assert.match(sameSlug.body, /very similar name/);
  const empty = await h.postWithToken('categoryCreate', 'categoryForm', { name: '!' });
  assert.equal(empty.statusCode, 422);
  assert.equal(db._categories.length, 3);
});

// ---------- database down ----------

test('with the database down: sign-in and shop info still work, product pages explain it, and nothing is lost', async () => {
  const { h, db } = await signedIn({ products: [product(1)] });
  db.setDown(true);

  assert.equal((await h.get('shopForm')).statusCode, 200);
  const saved = await h.postWithToken('shopSave', 'shopForm', { name: 'Saved while the database is down', hTitle: [''], hText: [''] });
  assert.equal(saved.statusCode, 303);
  assert.equal(getShop({ dir: h.dir, env: {} }).name, 'Saved while the database is down');

  const dash = await h.get('dashboard');
  assert.equal(dash.statusCode, 200);
  assert.match(dash.body, /database cannot be reached/);

  const list = await h.get('productList');
  assert.equal(list.statusCode, 503);
  assert.match(list.body, /Database unavailable/);
  assert.match(list.body, /Nothing has been lost/);
  assert.equal((await h.get('productNew')).statusCode, 503);
  assert.equal((await h.get('categoryForm')).statusCode, 503);

  // saving a product keeps what was typed
  db.setDown(false);
  const form = await h.get('productNew');
  const token = h.csrf(form);
  db.setDown(true);
  const failed = await h.call('productCreate', { method: 'POST', body: { _csrf: token, ...productForm() } });
  assert.equal(failed.statusCode, 503);
  assert.match(failed.body, /database is unavailable, so nothing was saved/);
  assert.match(failed.body, /value="12V 35Ah Car Battery"/, 'what was typed is still in the form');
  assert.match(failed.body, new RegExp(`<option value="${CAR}" selected>`), 'and so is the chosen category');

  db.setDown(false);
  assert.equal((await h.get('productList')).statusCode, 200);
  assert.equal(db._products.length, 1, 'the failed save created nothing');
});

test('an unexpected error shows a plain error page and is not leaked', async () => {
  const { h, db } = await signedIn();
  db.product.count = async () => { throw new Error('secret internal detail'); };
  const res = await h.get('dashboard');
  assert.equal(res.statusCode, 200, 'dashboard counts are optional');
  assert.doesNotMatch(res.body, /secret internal detail/);
});
