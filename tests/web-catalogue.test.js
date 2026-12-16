import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeDb } from './helpers/fake-db.js';

process.env.NODE_ENV = 'test';
process.env.SHOP_DATA_DIR = mkdtempSync(join(tmpdir(), 'battery-mart-catalogue-'));
process.env.SHOP_NAME = 'Test Shop';
process.env.SHOP_PHONE = '+91 98765 43210';
process.env.SHOP_WHATSAPP_NUMBER = '9876543211';
delete process.env.SHOW_STOCK_STATUS;

const { configureWeb, createWebRouter } = await import('../src/routes/web.js');
const { listingPrice, pricingRows, visibleSpecs, descriptionParagraphs } = await import('../src/lib/view-helpers.js');

// ---------- helpers ----------

test('listingPrice says "From" only when the options really differ', () => {
  const two = { pricePaise: 1200000, variations: [{ pricePaise: 1450000 }, { pricePaise: 1200000 }] };
  assert.equal(listingPrice(two), 'From ₹12,000');
  assert.equal(listingPrice({ pricePaise: 1200000, variations: [{ pricePaise: 1200000 }, { pricePaise: 1200000 }] }), '₹12,000');
  assert.equal(listingPrice({ pricePaise: 400000, variations: [{ pricePaise: 400000 }] }), '₹4,000');
  assert.equal(listingPrice({ pricePaise: 400000 }), '₹4,000');
  assert.equal(listingPrice({ pricePaise: 0, variations: [] }), null);
});

test('pricingRows lists each priced option and then the MRP', () => {
  const rows = pricingRows({
    mrpPaise: 1500000,
    variations: [
      { label: 'With Exchange (Same Ah)', pricePaise: 1200000 },
      { label: 'Without Exchange', pricePaise: 1450000 },
      { label: 'No price option', pricePaise: null },
    ],
  });
  assert.deepEqual(rows, [
    { label: 'With Exchange (Same Ah)', value: '₹12,000' },
    { label: 'Without Exchange', value: '₹14,500' },
    { label: 'MRP', value: '₹15,000' },
  ]);
  assert.deepEqual(pricingRows({ variations: [] }), []);
});

test('visibleSpecs leaves out the "Price" spec and blank rows', () => {
  const specs = visibleSpecs({ specs: [{ name: 'Price', value: 'With Exchange (Same Ah), Without Exchange' }, { name: 'Voltage', value: '12V' }, { name: 'Empty', value: ' ' }] });
  assert.deepEqual(specs.map((s) => s.name), ['Voltage']);
});

test('descriptionParagraphs drops the name line and lines that are also features, and keeps the rest', () => {
  const product = {
    name: 'SF Sonic 12S-600L', brand: 'SF Batteries', sku: '12S-600L',
    description: 'SF Batteries 12S-600L\nAdvanced Hybrid Alloy System\nSpecial Paste Formula\n\nRuns well on rough roads.',
    features: [{ text: 'Advanced Hybrid Alloy System' }, { text: 'special paste formula.' }],
  };
  assert.deepEqual(descriptionParagraphs(product), ['Runs well on rough roads.']);
  assert.deepEqual(descriptionParagraphs({ ...product, features: [] }), ['Advanced Hybrid Alloy System\nSpecial Paste Formula', 'Runs well on rough roads.']);
  assert.deepEqual(descriptionParagraphs({ name: 'A', brand: 'B', sku: 'S', description: 'A (S)\nB S', features: [] }), []);
  assert.deepEqual(descriptionParagraphs({ description: null }), []);
});

// ---------- pages ----------

const categories = [{ id: 'c1', name: 'Inverter Battery', slug: 'inverter-battery' }];
const base = { imageUrl: null, stock: 0, active: true, categoryId: 'c1', createdAt: new Date(2026, 0, 1) };
const products = [
  {
    ...base, id: 'p1', slug: 'voltra-150', name: 'Voltra 150', brand: 'Voltra', sku: 'VT-150', pricePaise: 1200000, mrpPaise: 1500000,
    description: 'Voltra 150\nTubular plate\n\nBuilt for long outages.',
    capacityLabel: '150 Ah', warrantyText: '48 Months',
    variations: [
      { id: 'v2', label: 'Without Exchange', position: 1, pricePaise: 1450000 },
      { id: 'v1', label: 'With Exchange (Same Ah)', position: 0, pricePaise: 1200000 },
    ],
    features: [{ id: 'f2', position: 1, text: 'Low <b>maintenance</b>' }, { id: 'f1', position: 0, text: 'Tubular plate' }],
    specs: [{ id: 's2', position: 1, name: 'Price', value: 'With Exchange (Same Ah), Without Exchange' }, { id: 's1', position: 0, name: 'Voltage', value: '12V' }],
  },
  { ...base, id: 'p2', slug: 'plain-100', name: 'Plain 100', brand: 'Voltra', sku: 'PL-100', pricePaise: 400000, description: null },
  {
    ...base, id: 'p3', slug: 'one-price', name: 'One Price', brand: 'Voltra', sku: 'OP-1', pricePaise: 500000, description: null,
    variations: [{ id: 'v9', label: 'Without Exchange', position: 0, pricePaise: 500000 }],
  },
];

let server;
let origin;
before(async () => {
  const app = express();
  configureWeb(app);
  app.use(createWebRouter(createFakeDb({ categories, products })));
  server = app.listen(0);
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
const html = async (path) => {
  const res = await fetch(origin + path);
  return { res, body: await res.text() };
};

test('product page shows pricing options, MRP, features, specifications, warranty and capacity in order', async () => {
  const { res, body } = await html('/products/voltra-150');
  assert.equal(res.status, 200);
  assert.match(body, /product-detail__price">From ₹12,000</);
  const pricing = body.slice(body.indexOf('id="pricing-title"'));
  assert.ok(pricing.indexOf('With Exchange (Same Ah)') < pricing.indexOf('Without Exchange'));
  assert.match(body, /<dt>MRP<\/dt><dd>₹15,000<\/dd>/);
  assert.ok(body.indexOf('Tubular plate</li>') < body.indexOf('maintenance'), 'features keep their order');
  assert.match(body, /<dt>Voltage<\/dt><dd>12V<\/dd>/);
  assert.doesNotMatch(body, /<dt>Price<\/dt>/);
  assert.match(body, /<dt>Capacity<\/dt><dd>150 Ah<\/dd>/);
  assert.match(body, /<dt>Warranty<\/dt><dd>48 Months<\/dd>/);
  const order = ['id="pricing-title"', 'id="description-title"', 'id="features-title"', 'id="specs-title"', 'id="details-title"'].map((id) => body.indexOf(id));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(order.every((i) => i > 0));
});

test('the description does not repeat the name or the feature lines', async () => {
  const { body } = await html('/products/voltra-150');
  const description = body.slice(body.indexOf('id="description-title"'), body.indexOf('id="features-title"'));
  assert.match(description, /Built for long outages\./);
  assert.doesNotMatch(description, /Tubular plate|Voltra 150/);
});

test('feature text is escaped', async () => {
  const { body } = await html('/products/voltra-150');
  assert.match(body, /Low &lt;b&gt;maintenance&lt;\/b&gt;/);
  assert.doesNotMatch(body, /<b>maintenance<\/b>/);
});

test('a bare product shows no empty headings and no stray values', async () => {
  const { res, body } = await html('/products/plain-100');
  assert.equal(res.status, 200);
  for (const heading of ['Pricing', 'Description', 'Features', 'Specifications', 'Warranty', 'Capacity']) {
    assert.doesNotMatch(body, new RegExp(`>${heading}<`), heading);
  }
  assert.match(body, /product-detail__price">₹4,000</);
  assert.doesNotMatch(body, /undefined|null|NaN/);
});

test('a product with one option shows a plain price', async () => {
  const { body } = await html('/products/one-price');
  assert.match(body, /product-detail__price">₹5,000</);
  assert.match(body, /<dt>Without Exchange<\/dt><dd>₹5,000<\/dd>/);
});

test('cards show "From" for products with different option prices only', async () => {
  const { body } = await html('/products');
  assert.match(body, /product-card__price">From ₹12,000</);
  assert.match(body, /product-card__price">₹4,000</);
  assert.match(body, /product-card__price">₹5,000</);
  const home = await html('/');
  assert.match(home.body, /From ₹12,000/);
});
