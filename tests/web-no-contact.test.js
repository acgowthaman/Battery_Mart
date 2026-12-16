import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeDb } from './helpers/fake-db.js';

// No SHOP_* contact details at all: nothing placeholder-like may be published.
process.env.NODE_ENV = 'test';
// Clear every SHOP_* setting first, then point at an empty folder, so a real data/shop.json is never read.
// (Clearing after setting SHOP_DATA_DIR would delete it too.)
for (const key of Object.keys(process.env)) if (key.startsWith('SHOP_')) delete process.env[key];
process.env.SHOP_DATA_DIR = mkdtempSync(join(tmpdir(), 'battery-mart-no-file-'));

const { configureWeb, createWebRouter } = await import('../src/routes/web.js');

test('without contact details, no call or WhatsApp links are rendered', async () => {
  const db = createFakeDb({
    categories: [{ id: 'c1', name: 'Car Batteries', slug: 'car-batteries' }],
    products: [{ id: 'p1', slug: 'b-1', name: 'B 1', brand: 'V', sku: 'S1', description: null, imageUrl: null, pricePaise: 100000, stock: 1, active: true, categoryId: 'c1', createdAt: new Date() }],
  });
  const app = express();
  configureWeb(app);
  app.use(createWebRouter(db));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const path of ['/', '/products', '/products/b-1', '/about', '/contact']) {
      const body = await (await fetch(base + path)).text();
      assert.doesNotMatch(body, /wa\.me|tel:|Ask on WhatsApp|Call the shop|enquiry-bar/, path);
    }
    const contact = await (await fetch(`${base}/contact`)).text();
    assert.match(contact, /Contact details are not available yet/);
  } finally {
    server.close();
  }
});
