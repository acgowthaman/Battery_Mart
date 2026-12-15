import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { importCatalogue } from '../../src/lib/catalogue-import.js';

process.env.NODE_ENV = 'test';

const url = process.env.DATABASE_URL_TEST;
const skip = url ? false : 'DATABASE_URL_TEST is not set (see README, "Tests")';

if (url) {
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to run: the test database name must end in "_test" (got "${name}").`);
  }
  process.env.DATABASE_URL = url;
}

let db;

async function reset() {
  await db.product.deleteMany();
  await db.category.deleteMany();
}

before(async () => {
  if (skip) return;
  const { PrismaClient } = await import('@prisma/client');
  db = new PrismaClient({ datasources: { db: { url } } });
  await reset();
});

after(async () => {
  if (db) {
    await reset();
    await db.$disconnect();
  }
});

const makeRecord = (overrides = {}) => ({
  name: 'Voltra Test 150',
  brand: 'Voltra',
  model: 'VT-DB-150',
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
    { variation_id: 1, label: 'With Exchange (Same Ah)', exchange: 'with_exchange', price: 12000, mrp: 15000, sku: 'VT-DB-150', in_stock: true },
    { variation_id: 2, label: 'Without Exchange', exchange: 'without_exchange', price: 14500, mrp: 15000, sku: 'VT-DB-150', in_stock: true },
  ],
  features: ['Feature A', 'Feature B'],
  description: 'Test description',
  specs_other: { Voltage: '12V' },
  scraped_at: '2026-12-05T16:50:22+00:00',
  ...overrides,
});

test('import writes products hidden by default, replaces unreviewed on re-run, and protects reviewed products', { skip }, async () => {
  await reset();
  // Pre-seed category with different casing to verify case-insensitive category reuse
  await db.category.create({ data: { name: 'inverter battery', slug: 'inverter-battery' } });

  const firstRun = await importCatalogue({
    db,
    records: [
      makeRecord(),
      makeRecord({ model: 'VT-DB-151', name: 'Voltra Test 151', price_min: 8000, variations: [] }),
    ],
  });

  assert.equal(firstRun.ok, true);
  assert.equal(firstRun.created, 2);
  assert.equal(firstRun.categoriesCreated.length, 0);

  const p1 = await db.product.findUnique({
    where: { sku: 'VT-DB-150' },
    include: {
      variations: { orderBy: { position: 'asc' } },
      features: { orderBy: { position: 'asc' } },
      specs: { orderBy: { position: 'asc' } },
      labels: { orderBy: { position: 'asc' } },
    },
  });
  assert.equal(p1.active, false);
  assert.equal(p1.pricePaise, 1200000);
  assert.equal(p1.variations.length, 2);
  assert.equal(p1.features.length, 2);
  assert.equal(p1.specs.length, 1);
  assert.equal(p1.labels.length, 2);

  // Mark p1 as reviewed; leave p2 unreviewed
  await db.product.update({
    where: { id: p1.id },
    data: { reviewedAt: new Date(), pricePaise: 999900, active: true },
  });

  const secondRun = await importCatalogue({
    db,
    records: [
      makeRecord({ price_min: 11111, features: ['Changed Feature'], variations: [{ variation_id: 3, label: 'New Var', price: 11111 }] }),
      makeRecord({ model: 'vt-db-151', name: 'Voltra Test 151 Updated', price_min: 8500, variations: [], features: ['Updated Feature'] }),
    ],
  });

  assert.equal(secondRun.ok, true);
  assert.equal(secondRun.created, 0);
  assert.equal(secondRun.updated, 1);
  assert.deepEqual(secondRun.skippedReviewed, ['VT-DB-150']);

  const p1After = await db.product.findUnique({
    where: { id: p1.id },
    include: { variations: true, features: true },
  });
  assert.equal(p1After.pricePaise, 999900);
  assert.equal(p1After.active, true);
  assert.equal(p1After.variations.length, 2);
  assert.deepEqual(p1After.features.map((f) => f.text), ['Feature A', 'Feature B']);

  const p2After = await db.product.findUnique({
    where: { sku: 'VT-DB-151' },
    include: { features: true },
  });
  assert.equal(p2After.name, 'Voltra Test 151 Updated');
  assert.equal(p2After.slug, 'voltra-test-151');
  assert.equal(p2After.pricePaise, 850000);
  assert.deepEqual(p2After.features.map((f) => f.text), ['Updated Feature']);
});
