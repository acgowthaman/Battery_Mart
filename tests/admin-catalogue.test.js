import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

process.env.NODE_ENV = 'test';

const { createHarness } = await import('./helpers/admin-harness.js');
const { createFakeDb } = await import('./helpers/fake-db.js');
const { headlinePaise, validateProductForm, validateVariationPrices } = await import('../src/lib/product-schema.js');

const CAR = '3f2b8c1e-5d4a-4e6b-9c7d-0a1b2c3d4e5f';
const BIKE = '4a3c9d2f-6e5b-4f7c-8d8e-1b2c3d4e5f60';
const categories = () => [
  { id: CAR, name: 'Car Batteries', slug: 'car-batteries' },
  { id: BIKE, name: 'Bike Batteries', slug: 'bike-batteries' },
];
const uuid = (n) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const WITH = uuid(901);
const WITHOUT = uuid(902);

/** A product the way the import stores it: two options, imported details, never reviewed. */
const imported = (n, extra = {}) => ({
  id: uuid(n), name: `Battery ${n}`, slug: `battery-${n}`, brand: 'Voltra', sku: `SKU-${n}`, description: null, imageUrl: null,
  pricePaise: 1200000, stock: 0, active: false, categoryId: CAR, reviewedAt: null,
  capacityLabel: '150 Ah', warrantyText: '48 Months', warrantyMonths: 48,
  createdAt: new Date(2026, 0, n), updatedAt: new Date(2026, 0, n),
  variations: [
    { id: WITH, label: 'With Exchange (Same Ah)', position: 0, pricePaise: 1200000 },
    { id: WITHOUT, label: 'Without Exchange', position: 1, pricePaise: 1450000 },
  ],
  features: [{ id: 'f1', position: 0, text: 'Tubular plate' }],
  specs: [{ id: 's1', position: 0, name: 'Voltage', value: '12V' }],
  labels: [{ id: 'l1', position: 0, label: 'Inverter Battery' }],
  ...extra,
});

async function signedIn(products) {
  const db = createFakeDb({ categories: categories(), products });
  const h = await createHarness({ db });
  assert.equal((await h.signIn()).statusCode, 303);
  return { h, db };
}
const auditLines = (h) => {
  try { return readFileSync(h.audit.path, 'utf8').trim().split('\n').map((line) => JSON.parse(line)); } catch { return []; }
};
const form = (product, extra = {}) => ({
  name: product.name, brand: product.brand, sku: product.sku, categoryId: product.categoryId, description: '', imageUrl: '',
  capacityLabel: product.capacityLabel ?? '', warrantyText: product.warrantyText ?? '', warrantyMonths: String(product.warrantyMonths ?? ''),
  [`vprice_${WITH}`]: '12000', [`vprice_${WITHOUT}`]: '14500', ...extra,
});
const save = (h, product, fields) =>
  h.postWithToken('productUpdate', 'productEdit', fields, { pageOptions: { params: { id: product.id } }, params: { id: product.id } });

// ---------- schema ----------

test('headlinePaise is the lowest option price, or 0 when no option has a price', () => {
  assert.equal(headlinePaise([{ pricePaise: 1450000 }, { pricePaise: 1200000 }]), 1200000);
  assert.equal(headlinePaise([{ pricePaise: null }, { pricePaise: 900000 }]), 900000);
  assert.equal(headlinePaise([{ pricePaise: null }]), 0);
  assert.equal(headlinePaise([]), 0);
});

test('validateVariationPrices reads each option field, treats blank as no price, and reports bad values', () => {
  const variations = [{ id: 'a', label: 'A', pricePaise: 100 }, { id: 'b', label: 'B', pricePaise: null }, { id: 'c', label: 'C', pricePaise: 5 }];
  const ok = validateVariationPrices(variations, { vprice_a: '1,250.50', vprice_b: '' });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.updates, [{ id: 'a', label: 'A', from: 100, to: 125050 }, { id: 'b', label: 'B', from: null, to: null }]);
  const bad = validateVariationPrices(variations, { vprice_a: 'abc', vprice_b: '-5' });
  assert.deepEqual(Object.keys(bad.errors), ['vprice_a', 'vprice_b']);
  assert.deepEqual(validateVariationPrices(variations, {}).updates, []);
});

test('warranty and capacity are read only when the form sends them, and are checked', () => {
  const base = { name: 'Battery', brand: 'V', sku: 'S', categoryId: CAR, price: '' };
  const without = validateProductForm(base);
  assert.equal(without.ok, true);
  assert.ok(!('warrantyText' in without.value) && !('capacityLabel' in without.value) && !('warrantyMonths' in without.value));
  const filled = validateProductForm({ ...base, capacityLabel: ' 150  Ah ', warrantyText: '48 Months', warrantyMonths: '48' });
  assert.deepEqual([filled.value.capacityLabel, filled.value.warrantyText, filled.value.warrantyMonths], ['150 Ah', '48 Months', 48]);
  const blank = validateProductForm({ ...base, capacityLabel: '', warrantyText: '', warrantyMonths: '' });
  assert.deepEqual([blank.value.capacityLabel, blank.value.warrantyText, blank.value.warrantyMonths], [null, null, null]);
  for (const months of ['abc', '-1', '601', '1.5']) {
    assert.ok(validateProductForm({ ...base, warrantyMonths: months }).errors.warrantyMonths, months);
  }
  assert.ok(validateProductForm({ ...base, warrantyText: 'x'.repeat(101) }).errors.warrantyText);
  assert.ok(validateProductForm({ ...base, capacityLabel: 'x'.repeat(51) }).errors.capacityLabel);
});

// ---------- product form ----------

test('the edit form shows the pricing options, locks the single price, and lists imported details read-only', async () => {
  const product = imported(1);
  const { h } = await signedIn([product]);
  const page = await h.get('productEdit', { params: { id: product.id } });
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /Not reviewed yet/);
  assert.match(page.body, /With Exchange \(Same Ah\)/);
  assert.match(page.body, new RegExp(`name="vprice_${WITH}"[^>]*value="12000"|value="12000"[^>]*name="vprice_${WITH}"`));
  assert.match(page.body, /name="price"[^>]*disabled|disabled[^>]*name="price"/);
  assert.match(page.body, /value="150 Ah"/);
  assert.match(page.body, /value="48 Months"/);
  assert.match(page.body, /Imported details/);
  assert.match(page.body, /Tubular plate/);
  assert.match(page.body, /Voltage:<\/strong> 12V/);
  assert.match(page.body, /Inverter Battery/);
});

test('a product without options keeps its normal price field and shows no options or imported sections', async () => {
  const plain = imported(2, { variations: [], features: [], specs: [], labels: [] });
  const { h } = await signedIn([plain]);
  const page = await h.get('productEdit', { params: { id: plain.id } });
  assert.doesNotMatch(page.body, /Pricing options|Imported details/);
  assert.doesNotMatch(page.body, /name="price"[^>]*disabled/);
});

test('saving option prices updates the options, recalculates the headline, sets reviewedAt and is logged', async () => {
  const product = imported(1);
  const { h, db } = await signedIn([product]);
  const res = await save(h, product, form(product, { [`vprice_${WITH}`]: '11,500', [`vprice_${WITHOUT}`]: '13000', capacityLabel: '160 Ah', warrantyMonths: '36', warrantyText: '36 Months' }));
  assert.equal(res.statusCode, 303);
  assert.equal(res.location, '/admin/products?saved=battery-1');

  const saved = db._products[0];
  assert.deepEqual(saved.variations.map((v) => v.pricePaise), [1150000, 1300000]);
  assert.equal(saved.pricePaise, 1150000, 'headline is the lowest option');
  assert.ok(saved.reviewedAt instanceof Date);
  assert.deepEqual([saved.capacityLabel, saved.warrantyText, saved.warrantyMonths], ['160 Ah', '36 Months', 36]);
  assert.equal(saved.features.length, 1, 'imported details are untouched');

  const entry = auditLines(h).find((line) => line.event === 'product.update');
  assert.deepEqual(entry.options, [
    { label: 'With Exchange (Same Ah)', from: 1200000, to: 1150000 },
    { label: 'Without Exchange', from: 1450000, to: 1300000 },
  ]);
  assert.deepEqual(entry.changes.pricePaise, { from: 1200000, to: 1150000 });
  assert.deepEqual(entry.changes.capacityLabel, { from: '150 Ah', to: '160 Ah' });
});

test('a typed price is ignored while the product has options', async () => {
  const product = imported(1);
  const { h, db } = await signedIn([product]);
  await save(h, product, form(product, { price: '1' }));
  assert.equal(db._products[0].pricePaise, 1200000);
});

test('a blank option has no price; the headline follows the others, and is 0 when none is priced', async () => {
  const product = imported(1);
  const { h, db } = await signedIn([product]);
  await save(h, product, form(product, { [`vprice_${WITH}`]: '' }));
  assert.deepEqual(db._products[0].variations.map((v) => v.pricePaise), [null, 1450000]);
  assert.equal(db._products[0].pricePaise, 1450000);

  await save(h, product, form(product, { [`vprice_${WITH}`]: '', [`vprice_${WITHOUT}`]: '' }));
  assert.equal(db._products[0].pricePaise, 0);
});

test('a bad option price saves nothing, explains the problem and keeps what was typed', async () => {
  const product = imported(1);
  const { h, db } = await signedIn([product]);
  const res = await save(h, product, form(product, { [`vprice_${WITH}`]: 'twelve', warrantyMonths: '999', capacityLabel: 'Typed capacity' }));
  assert.equal(res.statusCode, 422);
  assert.match(res.body, /Enter the price in rupees/);
  assert.match(res.body, /whole months/);
  assert.match(res.body, /value="twelve"/);
  assert.match(res.body, /Typed capacity/);
  const saved = db._products[0];
  assert.equal(saved.reviewedAt, null);
  assert.deepEqual(saved.variations.map((v) => v.pricePaise), [1200000, 1450000]);
  assert.equal(saved.capacityLabel, '150 Ah');
});

test('saving without any change still marks the product reviewed, with no audit entry', async () => {
  const product = imported(1);
  const { h, db } = await signedIn([product]);
  const res = await save(h, product, form(product));
  assert.equal(res.statusCode, 303);
  assert.ok(db._products[0].reviewedAt instanceof Date);
  assert.ok(!auditLines(h).some((line) => line.event === 'product.update'));
  const page = await h.get('productEdit', { params: { id: product.id } });
  assert.match(page.body, /Reviewed on \d{4}-\d{2}-\d{2}\./);
});

test('an older form without the new fields still saves and leaves warranty, capacity and options alone', async () => {
  const product = imported(1);
  const { h, db } = await signedIn([product]);
  const res = await save(h, product, { name: 'Renamed', brand: 'Voltra', sku: 'SKU-1', categoryId: CAR, price: '', description: '', imageUrl: '' });
  assert.equal(res.statusCode, 303);
  const saved = db._products[0];
  assert.equal(saved.name, 'Renamed');
  assert.deepEqual([saved.capacityLabel, saved.warrantyText, saved.warrantyMonths], ['150 Ah', '48 Months', 48]);
  assert.deepEqual(saved.variations.map((v) => v.pricePaise), [1200000, 1450000]);
  assert.equal(saved.pricePaise, 1200000, 'a missing price field never blanks the price of a product with options');
});

test('a product added in the admin counts as reviewed', async () => {
  const { h, db } = await signedIn([]);
  const res = await h.postWithToken('productCreate', 'productNew', {
    name: 'New battery', brand: 'Voltra', sku: 'NEW-1', categoryId: CAR, price: '4999', active: 'on', description: '', imageUrl: '',
    capacityLabel: '35 Ah', warrantyText: '24 Months', warrantyMonths: '24',
  });
  assert.equal(res.statusCode, 303);
  const created = db._products[0];
  assert.ok(created.reviewedAt instanceof Date);
  assert.deepEqual([created.capacityLabel, created.warrantyText, created.warrantyMonths], ['35 Ah', '24 Months', 24]);
});

// ---------- product list ----------

test('the list has a Not reviewed filter with a count, and a saved product leaves it', async () => {
  const reviewed = imported(1, { reviewedAt: new Date() });
  const a = imported(2);
  const b = imported(3);
  const { h } = await signedIn([reviewed, a, b]);

  const all = await h.get('productList');
  assert.match(all.body, /Not reviewed \(2\)/);
  assert.equal((all.body.match(/<span class="badge">Not reviewed<\/span>/g) || []).length, 2);

  const filtered = await h.get('productList', { query: { filter: 'not-reviewed' } });
  assert.match(filtered.body, /2 products\./);
  assert.match(filtered.body, /Battery 2/);
  assert.doesNotMatch(filtered.body, /Battery 1</);

  await save(h, a, form(a));
  const after = await h.get('productList', { query: { filter: 'not-reviewed' } });
  assert.match(after.body, /1 product\./);
  assert.match(after.body, /Not reviewed \(1\)/);
});

test('bulk show and hide do not mark products as reviewed', async () => {
  const a = imported(1);
  const { h, db } = await signedIn([a]);
  await h.postWithToken('productBulk', 'productList', { action: 'show', ids: [a.id] });
  assert.equal(db._products[0].active, true);
  assert.equal(db._products[0].reviewedAt, null);
  await h.postWithToken('productBulk', 'productList', { action: 'hide', ids: [a.id] });
  assert.equal(db._products[0].reviewedAt, null);
});

// ---------- categories ----------

test('a category can be renamed; its page address stays and the change is logged', async () => {
  const { h, db } = await signedIn([]);
  const list = await h.get('categoryForm');
  assert.match(list.body, new RegExp(`href="/admin/categories/${BIKE}"`));

  const page = await h.get('categoryEdit', { params: { id: BIKE } });
  assert.match(page.body, /value="Bike Batteries"/);
  assert.match(page.body, /\?category=bike-batteries/);

  const res = await h.postWithToken('categoryRename', 'categoryEdit', { name: '  Two   Wheeler  Batteries ' }, { pageOptions: { params: { id: BIKE } }, params: { id: BIKE } });
  assert.equal(res.statusCode, 303);
  assert.equal(res.location, '/admin/categories/new?renamed=1');
  const renamed = db._categories.find((c) => c.id === BIKE);
  assert.equal(renamed.name, 'Two Wheeler Batteries');
  assert.equal(renamed.slug, 'bike-batteries');
  assert.deepEqual(auditLines(h).find((line) => line.event === 'category.update').changes.name, { from: 'Bike Batteries', to: 'Two Wheeler Batteries' });
  assert.match((await h.get('categoryForm', { query: { renamed: '1' } })).body, /Category renamed\./);
});

test('renaming onto another category\'s name (any capitals) or to nothing is refused', async () => {
  const { h, db } = await signedIn([]);
  const params = { id: BIKE };
  const clash = await h.postWithToken('categoryRename', 'categoryEdit', { name: 'car BATTERIES' }, { pageOptions: { params }, params });
  assert.equal(clash.statusCode, 422);
  assert.match(clash.body, /already exists/);
  const empty = await h.postWithToken('categoryRename', 'categoryEdit', { name: ' ' }, { pageOptions: { params }, params });
  assert.equal(empty.statusCode, 422);
  assert.equal(db._categories.find((c) => c.id === BIKE).name, 'Bike Batteries');
  assert.ok(!auditLines(h).some((line) => line.event === 'category.update'));
});

test('renaming to the same name changes nothing, and unknown categories and missing tokens are refused', async () => {
  const { h } = await signedIn([]);
  const same = await h.postWithToken('categoryRename', 'categoryEdit', { name: 'Bike Batteries' }, { pageOptions: { params: { id: BIKE } }, params: { id: BIKE } });
  assert.equal(same.statusCode, 303);
  assert.ok(!auditLines(h).some((line) => line.event === 'category.update'));

  for (const id of ['nope', uuid(555)]) {
    assert.equal((await h.get('categoryEdit', { params: { id } })).statusCode, 404, id);
  }
  const noToken = await h.post('categoryRename', { name: 'Anything' }, { params: { id: BIKE } });
  assert.notEqual(noToken.statusCode, 303);
});
