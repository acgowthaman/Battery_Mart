import test from 'node:test';
import assert from 'node:assert/strict';
import { slugify, rupeesToPaise, paiseToRupees, validateProductForm, validateCategoryForm, slugCandidate, SLUG } from '../src/lib/product-schema.js';

const CATEGORY = '3f2b8c1e-5d4a-4e6b-9c7d-0a1b2c3d4e5f';
const good = (extra = {}) => ({ name: '12V 35Ah Car Battery', brand: 'Voltra', sku: 'VT-CAR-35', categoryId: CATEGORY, price: '4,999', active: 'on', ...extra });

test('rupeesToPaise uses whole-number arithmetic', () => {
  const cases = { '499.90': 49990, '499.9': 49990, '4999': 499900, '4,999': 499900, '₹ 1,23,456.05': 12345605, '0.01': 1, '10.10': 1010, '19.99': 1999 };
  for (const [input, paise] of Object.entries(cases)) assert.deepEqual(rupeesToPaise(input), { ok: true, paise }, input);
  assert.deepEqual(rupeesToPaise(''), { ok: true, paise: 0 });
  assert.deepEqual(rupeesToPaise('   '), { ok: true, paise: 0 });
  assert.deepEqual(rupeesToPaise(undefined), { ok: true, paise: 0 });
});

test('rupeesToPaise rejects zero, negatives, too many decimals, text and huge prices', () => {
  for (const bad of ['0', '0.00', '-5', '12.345', 'abc', '1e5', '4999 rupees', '10,00,001', '99999999999']) {
    assert.equal(rupeesToPaise(bad).ok, false, bad);
  }
  assert.equal(rupeesToPaise('1000000').ok, true); // the limit itself
});

test('paiseToRupees fills the price field back in', () => {
  assert.equal(paiseToRupees(0), '');
  assert.equal(paiseToRupees(49990), '499.90');
  assert.equal(paiseToRupees(499900), '4999');
  assert.equal(paiseToRupees(5), '0.05');
  assert.equal(paiseToRupees(null), '');
  assert.equal(rupeesToPaise(paiseToRupees(12345)).paise, 12345);
});

test('slugify produces addresses the public site accepts', () => {
  assert.equal(slugify('12V 35Ah Car Battery'), '12v-35ah-car-battery');
  assert.equal(slugify('  Exide / Inva-Master (150Ah)!! '), 'exide-inva-master-150ah');
  assert.equal(slugify('Café Müller'), 'cafe-muller');
  assert.equal(slugify('!!!', 'product'), 'product');
  assert.equal(slugify('x'.repeat(300)).length <= 100, true);
  for (const name of ['A  B', '--a--', 'ABC 123', '12V']) assert.match(slugify(name), SLUG);
  assert.equal(slugCandidate('base', 1), 'base');
  assert.equal(slugCandidate('base', 3), 'base-3');
});

test('validateProductForm accepts a complete product', () => {
  const result = validateProductForm(good({ description: ' Maintenance free. ', imageUrl: 'https://cdn.example.com/a.jpg' }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, {
    name: '12V 35Ah Car Battery', brand: 'Voltra', sku: 'VT-CAR-35', categoryId: CATEGORY,
    pricePaise: 499900, description: 'Maintenance free.', imageUrl: 'https://cdn.example.com/a.jpg', active: true,
  });
  assert.ok(!('slug' in result.value), 'the slug is never changed by the form');
  assert.ok(!('stock' in result.value), 'stock is left alone when it is not on the form');
});

test('a blank price means Ask for price (0); unticked means hidden; blanks become null', () => {
  const result = validateProductForm(good({ price: '', active: undefined, description: '', imageUrl: '' }));
  assert.equal(result.ok, true);
  assert.equal(result.value.pricePaise, 0);
  assert.equal(result.value.active, false);
  assert.equal(result.value.description, null);
  assert.equal(result.value.imageUrl, null);
});

test('validateProductForm reports every problem field', () => {
  const result = validateProductForm({ name: 'x', brand: '', sku: '', categoryId: 'nope', price: 'abc', imageUrl: 'http://insecure.example/a.jpg', description: 'd'.repeat(5001) });
  assert.equal(result.ok, false);
  for (const field of ['name', 'brand', 'sku', 'categoryId', 'price', 'imageUrl', 'description']) assert.ok(result.errors[field], field);
  assert.equal(validateProductForm(good({ categoryId: '' })).errors.categoryId, 'Choose a category.');
});

test('image links: https or a file already on the site, nothing else', () => {
  for (const url of ['https://a.example/x.jpg', '/images/battery.webp']) assert.equal(validateProductForm(good({ imageUrl: url })).ok, true, url);
  for (const url of ['javascript:alert(1)', 'data:image/png;base64,AAAA', '//evil.example/a.jpg', 'http://a.example/x.jpg', '/images/../secret', 'ftp://a.example/x']) {
    assert.equal(validateProductForm(good({ imageUrl: url })).ok, false, url);
  }
});

test('stock is read only when the stock field is on the form', () => {
  assert.equal(validateProductForm(good({ stock: '12' }), { showStock: true }).value.stock, 12);
  assert.equal(validateProductForm(good({ stock: '' }), { showStock: true }).value.stock, 0);
  assert.equal(validateProductForm(good({ stock: '-1' }), { showStock: true }).ok, false);
  assert.equal(validateProductForm(good({ stock: '1.5' }), { showStock: true }).ok, false);
  assert.equal(validateProductForm(good({ stock: '99999999' }), { showStock: true }).ok, false);
  assert.ok(!('stock' in validateProductForm(good({ stock: '12' })).value));
});

test('validateProductForm never throws on odd input', () => {
  for (const input of [null, undefined, 5, 'x', [], { name: { a: 1 }, price: [1] }]) assert.doesNotThrow(() => validateProductForm(input));
});

test('validateCategoryForm builds the slug from the name', () => {
  assert.deepEqual(validateCategoryForm({ name: '  Solar   Batteries ' }), { ok: true, value: { name: 'Solar Batteries', slug: 'solar-batteries' } });
  assert.equal(validateCategoryForm({ name: 'x' }).ok, false);
  assert.equal(validateCategoryForm({ name: '!!!' }).ok, false);
  assert.equal(validateCategoryForm({ name: 'n'.repeat(81) }).ok, false);
  assert.equal(validateCategoryForm(undefined).ok, false);
});
