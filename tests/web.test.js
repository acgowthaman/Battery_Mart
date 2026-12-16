import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeDb } from './helpers/fake-db.js';

// Shop details are read from the environment when the module loads, so set them first.
process.env.NODE_ENV = 'test';
// Never read a real data/shop.json: these tests describe the SHOP_* fallback.
process.env.SHOP_DATA_DIR = mkdtempSync(join(tmpdir(), 'battery-mart-no-file-'));
process.env.SHOP_NAME = 'Test Shop';
process.env.SHOP_PHONE = '+91 98765 43210';
process.env.SHOP_WHATSAPP_NUMBER = '9876543211';
delete process.env.SHOW_STOCK_STATUS;

const { configureWeb, createWebRouter, PAGE_SIZE } = await import('../src/routes/web.js');
const { formatPrice, safeImageUrl, buildUrl, toParagraphs } = await import('../src/lib/view-helpers.js');
const { loadShop, normalizePhone, whatsappUrl, productEnquiryText } = await import('../src/lib/shop.js');

// ---------- helpers ----------

test('formatPrice formats integer paise as rupees with Indian grouping', () => {
  assert.equal(formatPrice(499900), '₹4,999');
  assert.equal(formatPrice(649950), '₹6,499.50');
  assert.equal(formatPrice(12345600), '₹1,23,456');
  assert.equal(formatPrice(1005), '₹10.05');
  assert.equal(formatPrice(0), null);
  assert.equal(formatPrice(null), null);
  assert.equal(formatPrice(12.5), null);
});

test('safeImageUrl only allows https URLs and site paths', () => {
  assert.equal(safeImageUrl('https://cdn.example.com/a.jpg'), 'https://cdn.example.com/a.jpg');
  assert.equal(safeImageUrl('/images/a.jpg'), '/images/a.jpg');
  assert.equal(safeImageUrl('http://example.com/a.jpg'), null);
  assert.equal(safeImageUrl('//evil.example/a.jpg'), null);
  assert.equal(safeImageUrl('javascript:alert(1)'), null);
  assert.equal(safeImageUrl('data:image/png;base64,AAAA'), null);
  assert.equal(safeImageUrl(''), null);
});

test('buildUrl drops empty values and page 1', () => {
  assert.equal(buildUrl('/products', { category: 'a b', q: '', page: 1 }), '/products?category=a+b');
  assert.equal(buildUrl('/products', { page: 3 }), '/products?page=3');
  assert.equal(buildUrl('/products', {}), '/products');
});

test('toParagraphs splits on blank lines', () => {
  assert.deepEqual(toParagraphs('One\nstill one\n\nTwo'), ['One\nstill one', 'Two']);
  assert.deepEqual(toParagraphs(null), []);
});

test('normalizePhone accepts common Indian formats and rejects junk', () => {
  assert.deepEqual(normalizePhone('98765 43210'), { dial: '+919876543210', digits: '919876543210', display: '+91 98765 43210' });
  assert.equal(normalizePhone('+91 98765-43210').dial, '+919876543210');
  assert.equal(normalizePhone('098765 43210').dial, '+919876543210');
  assert.equal(normalizePhone('12345'), null);
  assert.equal(normalizePhone(''), null);
});

test('WhatsApp link carries a URL-encoded, product-specific message', () => {
  const shop = loadShop({ SHOP_WHATSAPP_NUMBER: '9876543211' }, { publicDir: '/nonexistent' });
  const url = whatsappUrl(shop, productEnquiryText({ name: 'A & B 12V', sku: 'X-1' }));
  assert.ok(url.startsWith('https://wa.me/919876543211?text='));
  assert.equal(
    decodeURIComponent(url.split('?text=')[1]),
    'Hi, I am interested in A & B 12V (X-1). Please share its availability and details.',
  );
});

test('loadShop leaves out anything that was not supplied', () => {
  const shop = loadShop({}, { publicDir: '/nonexistent' });
  assert.equal(shop.phone, null);
  assert.equal(shop.whatsapp, null);
  assert.deepEqual(shop.address, []);
  assert.equal(shop.logo, null);
  assert.equal(shop.enquiry, '');
  assert.equal(whatsappUrl(shop, 'hi'), null);
});

// ---------- pages ----------

const categories = [
  { id: 'c1', name: 'Car Batteries', slug: 'car-batteries' },
  { id: 'c2', name: 'Bike Batteries', slug: 'bike-batteries' },
  { id: 'c3', name: 'Empty Category', slug: 'empty-category' },
];
const product = (n, extra = {}) => ({
  id: `p${n}`, slug: `battery-${n}`, name: `Battery ${n}`, brand: n % 2 ? 'Voltra' : 'Ampwell', sku: `SKU-${n}`,
  description: null, imageUrl: null, pricePaise: 100000 + n * 100, stock: 5, active: true,
  categoryId: n % 3 === 0 ? 'c2' : 'c1', createdAt: new Date(2026, 0, n), ...extra,
});
const products = [
  ...Array.from({ length: 30 }, (_, i) => product(i + 1)),
  product(100, { name: 'Hidden Battery', slug: 'hidden-battery', active: false }),
  product(101, { name: '<script>alert(1)</script>', slug: 'xss-battery', imageUrl: 'http://insecure.example/a.jpg' }),
  product(102, { name: 'Photo Battery', slug: 'photo-battery', imageUrl: 'https://cdn.example.com/p.jpg', description: 'First paragraph.\n\nSecond paragraph.' }),
];

let server;
let base;
let failing = false;

before(async () => {
  const db = createFakeDb({ categories, products });
  const broken = new Proxy(db, {
    get: (target, key) => (failing ? new Proxy({}, { get: () => async () => { throw new Error('db is down: secret-stack-detail'); } }) : target[key]),
  });
  const app = express();
  configureWeb(app);
  app.use(createWebRouter(broken));
  app.use((req, res) => res.status(404).type('text/plain').send('Page not found.'));
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const get = (path, options) => fetch(base + path, { redirect: 'manual', ...options });
const html = async (path) => {
  const res = await get(path);
  return { res, body: await res.text() };
};

test('home shows the top category groups (not every category) and hides inactive products', async () => {
  const { res, body } = await html('/');
  assert.equal(res.status, 200);
  assert.match(body, /href="\/products\?group=car"/); // "Car Batteries" belongs to the Car group
  assert.doesNotMatch(body, /Bike Batteries/); // matches no group: reachable from the Products page instead
  assert.doesNotMatch(body, /Empty Category/);
  assert.doesNotMatch(body, /Hidden Battery/);
  assert.match(body, /<title>Battery catalogue \| Test Shop<\/title>/);
  const products = await html('/products');
  assert.match(products.body, /href="\/products\?category=bike-batteries"/);
  assert.match(products.body, /href="\/products\?category=car-batteries"/);
});

test('product cards link to details and to a product-specific WhatsApp message', async () => {
  const { body } = await html('/products');
  assert.match(body, /href="\/products\/battery-30"/);
  assert.match(body, /https:\/\/wa\.me\/919876543211\?text=Hi%2C%20I%20am%20interested%20in%20/);
  assert.match(body, /href="tel:\+919876543210"/);
});

test('availability is not shown unless the shop turns it on', async () => {
  const { body } = await html('/products');
  assert.doesNotMatch(body, /In stock|Out of stock/);
});

test('products page filters by category, brand and search', async () => {
  let { body } = await html('/products?category=bike-batteries');
  assert.match(body, /11 products in Bike Batteries/);

  ({ body } = await html('/products?brand=VOLTRA&category=car-batteries'));
  assert.doesNotMatch(body, /Ampwell<\/span>/);

  ({ body } = await html('/products?q=sku-7'));
  assert.match(body, /1 product matching/);
  assert.match(body, /Battery 7/);

  ({ body } = await html('/products?q=zzzz'));
  assert.match(body, /No products match these filters/);
  assert.match(body, /<meta name="robots" content="noindex,follow">/);
});

test('products page paginates and redirects out-of-range pages', async () => {
  const total = products.filter((p) => p.active).length;
  const pages = Math.ceil(total / PAGE_SIZE);
  const { body } = await html('/products?page=2');
  assert.match(body, new RegExp(`Page 2 of ${pages}`));
  assert.match(body, /rel="prev" href="\/products"/);

  const res = await get('/products?page=999');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), `/products?page=${pages}`);
});

test('product details show price, description, and only safe image URLs', async () => {
  let { res, body } = await html('/products/photo-battery');
  assert.equal(res.status, 200);
  assert.match(body, /₹1,102/);
  assert.match(body, /First paragraph\./);
  assert.match(body, /Second paragraph\./);
  assert.match(body, /src="https:\/\/cdn\.example\.com\/p\.jpg"/);

  ({ body } = await html('/products/xss-battery'));
  assert.doesNotMatch(body, /<script>alert\(1\)<\/script>/);
  assert.match(body, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(body, /insecure\.example/);
  assert.match(body, /product-placeholder\.svg/);
});

test('optional sections are omitted rather than shown empty', async () => {
  const { body } = await html('/products/battery-1');
  assert.doesNotMatch(body, /Description/);
  assert.doesNotMatch(body, /undefined|null/);
});

test('inactive and unknown products return the HTML 404 page', async () => {
  for (const path of ['/products/hidden-battery', '/products/does-not-exist', '/products/Bad_Slug', '/nope']) {
    const { res, body } = await html(path);
    assert.equal(res.status, 404, path);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.match(body, /Page not found/);
  }
});

test('the old /api paths no longer exist and get the normal website 404', async () => {
  for (const path of ['/api/unknown', '/api/products', '/api/admin/products', '/api/auth/login']) {
    const { res, body } = await html(path);
    assert.equal(res.status, 404, path);
    assert.match(body, /Page not found/);
  }
});

test('about and contact render the configured details', async () => {
  let { res, body } = await html('/about');
  assert.equal(res.status, 200);
  assert.match(body, /About Test Shop/);
  assert.match(body, /lists \d+ batteries/);

  ({ res, body } = await html('/contact'));
  assert.equal(res.status, 200);
  assert.match(body, /\+91 98765 43210/);
  assert.match(body, /\+91 98765 43211/);
});

test('database failures show a clean error page without internals', async () => {
  failing = true;
  try {
    const { res, body } = await html('/products');
    assert.equal(res.status, 500);
    assert.match(body, /Something went wrong/);
    assert.doesNotMatch(body, /secret-stack-detail|at .*\.js:\d+/);
  } finally {
    failing = false;
  }
});

test('static assets are served', async () => {
  const css = await get('/css/style.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);
  assert.equal((await get('/js/main.js')).status, 200);
  assert.equal((await get('/images/product-placeholder.svg')).status, 200);
});
