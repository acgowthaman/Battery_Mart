import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importCatalogue, prepareCatalogueImport, rupeesValueToPaise } from '../src/lib/catalogue-import.js';

const record = (overrides = {}) => ({
  name: 'Voltra Pro 150',
  brand: 'Voltra',
  model: 'VT-150',
  capacity: '150 Ah',
  capacity_ah: 150,
  warranty: '48 Months',
  warranty_total_months: 48,
  categories: ['Tata Indica', 'Inverter Battery'],
  mrp: 15000,
  discount_pct: 20,
  price_min: 12000,
  in_stock: true,
  variations: [
    { variation_id: 1, label: 'With Exchange (Same Ah)', exchange: 'with_exchange', price: 12000, mrp: 15000, sku: 'VT-150', in_stock: true },
    { variation_id: 2, label: 'Without Exchange', exchange: 'without_exchange', price: 14500, mrp: 15000, sku: 'VT-150', in_stock: true },
  ],
  features: ['Tubular plate'],
  description: 'Test description',
  specs_other: { Voltage: '12V' },
  scraped_at: '2026-12-05T16:50:22+00:00',
  ...overrides,
});

/**
 * Minimal in-memory stand-in for the Prisma calls importCatalogue makes. A transaction that
 * throws is rolled back by restoring a snapshot, like PostgreSQL would.
 * `failOnSku` makes the product's child-row insert throw after the product row was written.
 */
function createImportDb({ categories = [], products = [], failOnSku = null } = {}) {
  let n = 0;
  const state = {
    categories: [...categories],
    products: products.map((p) => ({ ...p })),
    variations: [],
    features: [],
    specs: [],
    labels: [],
  };
  const id = () => `id-${++n}`;
  const childApi = (key) => ({
    deleteMany: async ({ where }) => {
      state[key] = state[key].filter((r) => r.productId !== where.productId);
    },
    createMany: async ({ data }) => {
      if (key === 'features' && failOnSku && state.products.some((p) => p.id === data[0].productId && p.sku === failOnSku)) {
        throw new Error('simulated insert failure');
      }
      state[key].push(...data.map((r) => ({ id: id(), ...r })));
    },
  });
  const productApi = {
    findMany: async () => state.products.map((p) => ({ ...p })),
    create: async ({ data }) => {
      const row = { id: id(), reviewedAt: null, ...data };
      state.products.push(row);
      return { ...row };
    },
    update: async ({ where, data }) => {
      const row = state.products.find((p) => p.id === where.id);
      Object.assign(row, data);
      return { ...row };
    },
  };
  const db = {
    state,
    category: {
      findMany: async () => state.categories.map((c) => ({ ...c })),
      create: async ({ data }) => {
        const row = { id: id(), ...data };
        state.categories.push(row);
        return { ...row };
      },
    },
    product: productApi,
    productVariation: childApi('variations'),
    productFeature: childApi('features'),
    productSpec: childApi('specs'),
    productLabel: childApi('labels'),
    $transaction: async (fn) => {
      const snapshot = JSON.parse(JSON.stringify(state));
      try {
        return await fn(db);
      } catch (err) {
        for (const key of Object.keys(snapshot)) state[key] = snapshot[key];
        throw err;
      }
    },
  };
  return db;
}

test('live import creates hidden products, reuses a category ignoring capitals, and stores child rows', async () => {
  const db = createImportDb({ categories: [{ id: 'c1', name: 'inverter battery', slug: 'inverter-battery' }] });
  const res = await importCatalogue({ db, records: [record(), record({ model: 'VT-151', name: 'Voltra Pro 151', variations: [], price_min: 8000 })] });

  assert.equal(res.ok, true);
  assert.equal(res.created, 2);
  assert.deepEqual(res.categoriesCreated, []);
  assert.equal(db.state.categories.length, 1);
  assert.ok(db.state.products.every((p) => p.active === false && p.categoryId === 'c1' && p.stock === 0));
  assert.equal(db.state.variations.length, 2);
  assert.equal(db.state.labels.length, 4);
  assert.equal(db.state.features.length, 2);
  assert.equal(db.state.specs.length, 2);
});

test('re-run replaces unreviewed products, keeps stock, slug and visibility, and skips reviewed ones', async () => {
  const db = createImportDb();
  await importCatalogue({ db, records: [record(), record({ model: 'VT-151', name: 'Voltra Pro 151', variations: [] })] });

  const [a, b] = db.state.products;
  a.reviewedAt = new Date();
  a.pricePaise = 999900;
  b.stock = 7;
  b.active = true;

  const res = await importCatalogue({
    db,
    records: [
      record({ price_min: 11111, features: ['Changed'] }),
      record({ model: 'vt-151', name: 'Renamed 151', variations: [], price_min: 8500, features: ['New one', 'New two'] }),
    ],
  });

  assert.equal(res.ok, true);
  assert.deepEqual(res.skippedReviewed, ['VT-150']);
  assert.equal(res.updated, 1);
  assert.equal(a.pricePaise, 999900);
  assert.equal(db.state.features.filter((f) => f.productId === a.id).length, 1);
  assert.equal(db.state.features.find((f) => f.productId === a.id).text, 'Tubular plate');

  assert.equal(b.name, 'Renamed 151');
  assert.equal(b.slug, 'voltra-pro-151');
  assert.equal(b.stock, 7);
  assert.equal(b.active, true);
  assert.equal(b.pricePaise, 850000);
  assert.deepEqual(db.state.features.filter((f) => f.productId === b.id).map((f) => f.text), ['New one', 'New two']);
  assert.equal(db.state.products.length, 2);
});

test('--publish on a re-run shows unreviewed products but never touches reviewed ones', async () => {
  const db = createImportDb();
  await importCatalogue({ db, records: [record(), record({ model: 'VT-151', name: 'Voltra Pro 151' })] });
  db.state.products[0].reviewedAt = new Date();

  await importCatalogue({ db, records: [record(), record({ model: 'VT-151', name: 'Voltra Pro 151' })], publish: true });
  assert.equal(db.state.products[0].active, false);
  assert.equal(db.state.products[1].active, true);
});

test('a product that fails is rolled back and reported while the others are still imported', async () => {
  const db = createImportDb({ failOnSku: 'VT-BAD' });
  const res = await importCatalogue({
    db,
    records: [record({ model: 'VT-OK', name: 'Good one' }), record({ model: 'VT-BAD', name: 'Bad one' }), record({ model: 'VT-OK2', name: 'Good two' })],
  });

  assert.equal(res.ok, false);
  assert.equal(res.created, 2);
  assert.equal(res.failed.length, 1);
  assert.equal(res.failed[0].sku, 'VT-BAD');
  assert.equal(db.state.products.some((p) => p.sku === 'VT-BAD'), false);
  assert.equal(db.state.variations.some((v) => v.sku === 'VT-BAD'), false);
});

test('hygiene failure writes nothing to the database', async () => {
  const db = createImportDb();
  const res = await importCatalogue({ db, records: [record({ description: 'Mail me at someone@example.com' })] });
  assert.equal(res.ok, false);
  assert.equal(db.state.products.length, 0);
  assert.equal(db.state.categories.length, 0);
});

test('duplicate models are skipped ignoring capitals, and the first one wins', () => {
  const res = prepareCatalogueImport([record({ model: 'ab-1', name: 'First' }), record({ model: 'AB-1', name: 'Second' })]);
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].productData.name, 'First');
  assert.equal(res.skipped.length, 1);
  assert.match(res.skipped[0].reason, /Duplicate/);
});

test('headline price is the lower variation whatever the order, and 0 when nothing is priced', () => {
  const swapped = record({
    variations: [
      { label: 'Without Exchange', price: 14500 },
      { label: 'With Exchange (Same Ah)', price: 12000 },
    ],
  });
  const unpriced = record({ model: 'NOPRICE', name: 'No price', variations: [], price_min: null });
  const res = prepareCatalogueImport([swapped, unpriced]);
  assert.equal(res.items[0].productData.pricePaise, 1200000);
  assert.equal(res.items[1].productData.pricePaise, 0);
  assert.equal(res.stats.unpricedProducts, 1);
  assert.equal(res.stats.twoPriceProducts, 1);
});

test('prices above the shop maximum are rejected and the product is skipped', () => {
  assert.equal(rupeesValueToPaise(1000000).ok, true);
  assert.equal(rupeesValueToPaise(1000001).ok, false);
  const res = prepareCatalogueImport([record({ variations: [], price_min: 99999999 })]);
  assert.equal(res.items.length, 0);
  assert.equal(res.skipped.length, 1);
});

test('CLI exits with code 1 for a missing file, bad JSON, a non-list, an unknown option and dirty text, and 0 when clean', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bm-import-exit-'));
  const run = (...args) => spawnSync('node', ['scripts/import-catalogue.js', ...args], { encoding: 'utf8' });
  try {
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{nope');
    const obj = join(dir, 'obj.json');
    writeFileSync(obj, '{"a":1}');
    const dirty = join(dir, 'dirty.json');
    writeFileSync(dirty, JSON.stringify([record({ description: 'See www.other-shop.example' })]));
    const clean = join(dir, 'clean.json');
    writeFileSync(clean, JSON.stringify([record()]));

    assert.equal(run(join(dir, 'missing.json'), '--dry-run').status, 1);
    assert.equal(run(bad, '--dry-run').status, 1);
    assert.equal(run(obj, '--dry-run').status, 1);
    assert.equal(run(clean, '--nope').status, 1);
    assert.equal(run('--dry-run').status, 1);

    const dirtyRun = run(dirty, '--dry-run');
    assert.equal(dirtyRun.status, 1);
    assert.match(dirtyRun.stdout, /Hygiene failures/);

    const cleanRun = run(clean, '--dry-run');
    assert.equal(cleanRun.status, 0);
    assert.match(cleanRun.stdout, /Products: 1 /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
