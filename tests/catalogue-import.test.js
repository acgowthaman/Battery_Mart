import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CATEGORY_OVERRIDES_BY_SKU,
  PRIMARY_CATEGORY_NAMES,
  importCatalogue,
  prepareCatalogueImport,
  rupeesValueToPaise,
} from '../src/lib/catalogue-import.js';

const sampleBase = (overrides = {}) => ({
  name: 'Voltra Pro 150',
  url: 'https://source.example/product/voltra-pro-150',
  brand: 'Amaze',
  model: 'VT-150',
  capacity: '150 Ah',
  capacity_ah: 150,
  warranty: '48 Months',
  warranty_total_months: 48,
  categories: ['Tata Indica', 'Inverter Battery', '150 Ah'],
  mrp: 15000,
  discount_pct: 20,
  price_min: 12000,
  in_stock: true,
  variations: [
    {
      variation_id: 101,
      label: 'With Exchange (Same Ah)',
      exchange: 'with_exchange',
      price: 12000,
      mrp: 15000,
      sku: 'VT-150',
      in_stock: true,
    },
    {
      variation_id: 102,
      label: 'Without Exchange',
      exchange: 'without_exchange',
      price: 14500,
      mrp: 15000,
      sku: 'VT-150',
      in_stock: true,
    },
  ],
  features: ['Tubular plate', 'Low maintenance'],
  description: 'Line\u00a0one\nLine two  ',
  brand_official_url: 'https://brand.example/vt-150',
  image_main: 'https://source.example/img.jpg',
  images: ['https://source.example/img.jpg'],
  specs_other: { Voltage: '12V', Weight: '55 kg' },
  scraped_at: '2026-12-05T16:50:22+00:00',
  ...overrides,
});

test('rupeesValueToPaise uses integer math and rejects negative or non-numeric values', () => {
  assert.deepEqual(rupeesValueToPaise(null), { ok: true, value: null });
  assert.deepEqual(rupeesValueToPaise(3100), { ok: true, value: 310000 });
  assert.deepEqual(rupeesValueToPaise('499.90'), { ok: true, value: 49990 });
  assert.equal(rupeesValueToPaise(-10).ok, false);
  assert.equal(rupeesValueToPaise('abc').ok, false);
  assert.equal(rupeesValueToPaise(true).ok, false);
});

test('prepareCatalogueImport maps fields, headline price, slugs, brands, categories, and active flag', () => {
  const overrideSku = Object.keys(CATEGORY_OVERRIDES_BY_SKU)[0];
  const records = [
    sampleBase(),
    sampleBase({ model: 'VT-150-B', brand: 'Amaze', price_min: 5000, variations: [], categories: ['Home Inverters'] }),
    sampleBase({ model: 'VT-150-C', brand: 'AMAZE', price_min: 0, variations: [], categories: ['Accessories'] }),
    sampleBase({ model: overrideSku, name: 'Override Car Battery', categories: ['HINDUSTAN MOTORS', 'Mahindra Bolero'] }),
    sampleBase({ model: 'UNCLASSIFIED-1', name: 'Unknown Item', categories: ['Some Vehicle Only'] }),
    sampleBase({ model: 'BAD-PRICE', name: 'Bad Price Item', price_min: -5, variations: [] }),
  ];

  const hidden = prepareCatalogueImport(records);
  assert.equal(hidden.items.length, 4);
  assert.equal(hidden.skipped.length, 2);
  assert.equal(hidden.skipped[0].sku, 'UNCLASSIFIED-1');
  assert.equal(hidden.skipped[1].sku, 'BAD-PRICE');

  const [first, second, third, fourth] = hidden.items;
  assert.equal(first.productData.active, false);
  assert.equal(first.productData.pricePaise, 1200000);
  assert.equal(first.productData.mrpPaise, 1500000);
  assert.equal(first.productData.imageUrl, null);
  assert.equal(first.productData.stock, 0);
  assert.equal(first.productData.description, 'Line one\nLine two');
  assert.equal(first.primaryCategoryName, 'Inverter Battery');
  assert.deepEqual(first.labels.map((l) => l.label), ['Tata Indica', 'Inverter Battery', '150 Ah']);
  assert.deepEqual(first.features.map((f) => f.text), ['Tubular plate', 'Low maintenance']);
  assert.deepEqual(first.specs.map((s) => `${s.name}:${s.value}`), ['Voltage:12V', 'Weight:55 kg']);

  // Slug collisions reuse slugCandidate (-2, -3)
  assert.equal(first.slug, 'voltra-pro-150');
  assert.equal(second.slug, 'voltra-pro-150-2');
  assert.equal(third.slug, 'voltra-pro-150-3');
  assert.equal(hidden.slugCollisions.length, 2);

  // One-price and no-price rules
  assert.equal(second.productData.pricePaise, 500000);
  assert.equal(third.productData.pricePaise, 0);

  // Brand merge: Amaze (2) beats AMAZE (1)
  assert.equal(third.productData.brand, 'Amaze');
  assert.deepEqual(hidden.brandMerges, [{ from: 'AMAZE', to: 'Amaze', count: 1 }]);

  // Override assignment
  assert.equal(fourth.primaryCategoryName, 'CAR / SUV / MPV Battery');
  assert.deepEqual(hidden.overridesUsed, [{ sku: overrideSku, categoryName: 'CAR / SUV / MPV Battery' }]);

  // --publish sets active = true
  const published = prepareCatalogueImport([sampleBase()], { publish: true });
  assert.equal(published.items[0].productData.active, true);
  assert.equal(PRIMARY_CATEGORY_NAMES.length, 15);
});

test('hygiene check blocks links, emails, and phone numbers in imported text', async () => {
  const dirty = [
    sampleBase({ model: 'DIRTY-1', description: 'Visit https://other-shop.example for deals' }),
    sampleBase({ model: 'DIRTY-2', features: ['Call 9876543210 or mail sales@other.example'] }),
  ];
  const res = await importCatalogue({ db: null, records: dirty, dryRun: true });
  assert.equal(res.ok, false);
  assert.equal(res.hygieneViolations.length, 3);
});

test('CLI handles missing file, invalid JSON, and dry-run cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bm-import-cli-'));
  try {
    assert.throws(() => execFileSync('node', ['scripts/import-catalogue.js', join(dir, 'missing.json'), '--dry-run'], { stdio: 'pipe' }));

    const badFile = join(dir, 'bad.json');
    writeFileSync(badFile, '{not json');
    assert.throws(() => execFileSync('node', ['scripts/import-catalogue.js', badFile, '--dry-run'], { stdio: 'pipe' }));

    const validFile = join(dir, 'sample.json');
    writeFileSync(validFile, JSON.stringify([sampleBase()]));
    const out = execFileSync('node', ['scripts/import-catalogue.js', validFile, '--dry-run'], { encoding: 'utf8' });
    assert.match(out, /Catalogue import \(dry-run\)/);
    assert.match(out, /Products: 1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
