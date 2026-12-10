import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

// Real-database tests for the admin product and category flows. Run with `npm run test:db`.
//
// The in-memory fake used by the other tests can hide mistakes in real query shapes, and the
// admin writes (create, update, unique SKU, case-insensitive search) are where that matters.
//
// SAFETY: these tests EMPTY the product and category tables. They refuse to run unless
// DATABASE_URL_TEST points at a database whose name ends in "_test".

process.env.NODE_ENV = 'test';

const url = process.env.DATABASE_URL_TEST;
const skip = url ? false : 'DATABASE_URL_TEST is not set (see README, "Tests")';

if (url) {
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to run: the test database name must end in "_test" (got "${name}").`);
  }
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === url) {
    // Same database as development is fine only because the name check above passed.
  }
  process.env.DATABASE_URL = url; // anything that reads DATABASE_URL now uses the test database
}

let db;
let h;
let CAR;

async function reset() {
  await db.orderItem.deleteMany();
  await db.cartItem.deleteMany();
  await db.payment.deleteMany();
  await db.order.deleteMany();
  await db.product.deleteMany();
  await db.category.deleteMany();
}

before(async () => {
  if (skip) return;
  const { PrismaClient } = await import('@prisma/client');
  db = new PrismaClient({ datasources: { db: { url } } });
  await reset();
  CAR = (await db.category.create({ data: { name: 'Car Batteries', slug: 'car-batteries' } })).id;
  await db.category.create({ data: { name: 'Bike Batteries', slug: 'bike-batteries' } });
  const { createHarness } = await import('../helpers/admin-harness.js');
  h = await createHarness({ db });
  const login = await h.signIn();
  assert.equal(login.statusCode, 303);
});

after(async () => {
  if (db) {
    await reset();
    await db.$disconnect();
  }
});

const form = (extra = {}) => ({
  name: '12V 35Ah Car Battery', brand: 'Voltra', sku: 'VT-CAR-35', categoryId: CAR, price: '4,999', active: 'on', ...extra,
});
const create = (extra) => h.postWithToken('productCreate', 'productNew', form({ categoryId: CAR, ...extra }));

test('create: stores whole paise, a generated slug, and Ask for price as 0', { skip }, async () => {
  const res = await create();
  assert.equal(res.statusCode, 303, res.body.slice(0, 300));
  const row = await db.product.findUnique({ where: { sku: 'VT-CAR-35' } });
  assert.equal(row.pricePaise, 499900);
  assert.equal(row.slug, '12v-35ah-car-battery');
  assert.equal(row.active, true);
  assert.equal(row.categoryId, CAR);

  await create({ sku: 'NOPRICE-1', name: 'Needs a price', price: '' });
  assert.equal((await db.product.findUnique({ where: { sku: 'NOPRICE-1' } })).pricePaise, 0);
});

test('create: the same name gets a different page address', { skip }, async () => {
  await create({ sku: 'VT-CAR-35-B' });
  const row = await db.product.findUnique({ where: { sku: 'VT-CAR-35-B' } });
  assert.equal(row.slug, '12v-35ah-car-battery-2');
});

test('a duplicate model/SKU is refused, with different capital letters too, and nothing extra is created', { skip }, async () => {
  const before = await db.product.count();
  for (const sku of ['VT-CAR-35', 'vt-car-35']) {
    const res = await create({ sku });
    assert.equal(res.statusCode, 422);
    assert.match(res.body, /already uses this model\/SKU/);
  }
  assert.equal(await db.product.count(), before);
});

test('the database itself also rejects a duplicate SKU or slug (the safety net behind the check)', { skip }, async () => {
  await assert.rejects(
    db.product.create({ data: { name: 'x', slug: 'unique-slug-x', brand: 'b', sku: 'VT-CAR-35', pricePaise: 0, categoryId: CAR } }),
    (error) => error.code === 'P2002',
  );
});

test('edit: changes are saved, the slug stays, hidden products leave the public queries', { skip }, async () => {
  const row = await db.product.findUnique({ where: { sku: 'VT-CAR-35' } });
  const params = { id: row.id };
  const res = await h.postWithToken('productUpdate', 'productEdit', form({ name: 'Renamed battery', price: '5,250.50', active: undefined }), { pageOptions: { params }, params });
  assert.equal(res.statusCode, 303, res.body.slice(0, 300));
  const after = await db.product.findUnique({ where: { id: row.id } });
  assert.equal(after.name, 'Renamed battery');
  assert.equal(after.slug, '12v-35ah-car-battery');
  assert.equal(after.pricePaise, 525050);
  assert.equal(after.active, false);
  assert.equal(after.stock, row.stock);
});

test('list: filters and counts work with real queries', { skip }, async () => {
  const list = (query) => h.get('productList', { query });
  const all = await list({});
  assert.equal(all.statusCode, 200, all.body.slice(0, 300));
  assert.match(all.body, /Needs price \(1\)/);
  assert.match(all.body, /Hidden \(1\)/);

  assert.match((await list({ filter: 'needs-price' })).body, /Needs a price/);
  assert.doesNotMatch((await list({ filter: 'needs-price' })).body, /Renamed battery/);
  assert.match((await list({ status: 'hidden' })).body, /Renamed battery/);
  assert.match((await list({ q: 'RENAMED' })).body, /Renamed battery/, 'search ignores capital letters');
  assert.match((await list({ q: 'vt-car' })).body, /Renamed battery/, 'search finds the model');
  assert.match((await list({ brand: 'voltra' })).body, /Renamed battery/, 'brand filter ignores capital letters');
  assert.match((await list({ category: 'car-batteries' })).body, /Renamed battery/);
  assert.doesNotMatch((await list({ category: 'bike-batteries' })).body, /Renamed battery/);
});

test('bulk show and hide', { skip }, async () => {
  const rows = await db.product.findMany();
  const ids = rows.map((row) => row.id);
  const hide = await h.postWithToken('productBulk', 'productList', { action: 'hide', ids });
  assert.equal(hide.statusCode, 303);
  assert.equal(await db.product.count({ where: { active: true } }), 0);
  await h.postWithToken('productBulk', 'productList', { action: 'show', ids: [ids[0]] });
  assert.equal(await db.product.count({ where: { active: true } }), 1);
});

test('categories: add, list with product counts, refuse duplicates', { skip }, async () => {
  const res = await h.postWithToken('categoryCreate', 'categoryForm', { name: 'Solar Batteries' });
  assert.equal(res.statusCode, 303);
  assert.equal((await db.category.findUnique({ where: { slug: 'solar-batteries' } })).name, 'Solar Batteries');
  const page = await h.get('categoryForm');
  assert.match(page.body, /Car Batteries/);
  assert.match(page.body, /\(\d+ products?\)/);
  for (const name of ['solar batteries', 'Solar-Batteries']) {
    assert.equal((await h.postWithToken('categoryCreate', 'categoryForm', { name })).statusCode, 422);
  }
});

test('an unreachable database gives the "Database unavailable" page, not a crash', { skip }, async () => {
  const { PrismaClient } = await import('@prisma/client');
  const broken = new PrismaClient({ datasources: { db: { url: 'postgresql://nobody:nothing@127.0.0.1:1/nowhere_test?connect_timeout=2' } } });
  try {
    const { createHarness } = await import('../helpers/admin-harness.js');
    const offline = await createHarness({ db: broken });
    await offline.signIn();
    const res = await offline.get('productList');
    assert.equal(res.statusCode, 503);
    assert.match(res.body, /Database unavailable/);
    assert.equal((await offline.get('shopForm')).statusCode, 200, 'shop info does not need the database');
  } finally {
    await broken.$disconnect();
  }
});
