import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeDb } from './helpers/fake-db.js';

test('fake-db include returns category and child relations sorted by position', async () => {
  const db = createFakeDb({
    categories: [{ id: 'cat-1', name: 'Inverter Battery', slug: 'inverter-battery' }],
    products: [
      {
        id: 'prod-1',
        name: 'Voltra 150Ah',
        slug: 'voltra-150ah',
        brand: 'Voltra',
        sku: 'VT-150',
        categoryId: 'cat-1',
        pricePaise: 1200000,
        active: true,
        variations: [
          { id: 'v2', label: 'Without Exchange', position: 1, pricePaise: 1450000 },
          { id: 'v1', label: 'With Exchange', position: 0, pricePaise: 1200000 },
        ],
        features: [
          { id: 'f2', text: 'Low maintenance', position: 1 },
          { id: 'f1', text: 'Tubular plate', position: 0 },
        ],
        specs: [
          { id: 's2', name: 'Weight', value: '55 kg', position: 1 },
          { id: 's1', name: 'Voltage', value: '12V', position: 0 },
        ],
        labels: [
          { id: 'l2', label: '150 Ah', position: 1 },
          { id: 'l1', label: 'Inverter Battery', position: 0 },
        ],
      },
      {
        id: 'prod-2',
        name: 'Minimal Battery',
        slug: 'minimal-battery',
        brand: 'Voltra',
        sku: 'VT-MIN',
        categoryId: 'cat-1',
        pricePaise: 0,
        active: true,
      },
    ],
  });

  const full = await db.product.findFirst({
    where: { slug: 'voltra-150ah' },
    include: {
      category: true,
      variations: { orderBy: { position: 'asc' } },
      features: true,
      specs: { orderBy: { position: 'asc' } },
      labels: true,
    },
  });

  assert.equal(full.category.slug, 'inverter-battery');
  assert.deepEqual(full.variations.map((v) => v.label), ['With Exchange', 'Without Exchange']);
  assert.deepEqual(full.features.map((f) => f.text), ['Tubular plate', 'Low maintenance']);
  assert.deepEqual(full.specs.map((s) => s.name), ['Voltage', 'Weight']);
  assert.deepEqual(full.labels.map((l) => l.label), ['Inverter Battery', '150 Ah']);

  const minimal = await db.product.findUnique({
    where: { id: 'prod-2' },
    include: { variations: true, features: true, specs: true, labels: true },
  });
  assert.deepEqual(minimal.variations, []);
  assert.deepEqual(minimal.features, []);
  assert.deepEqual(minimal.specs, []);
  assert.deepEqual(minimal.labels, []);
});
