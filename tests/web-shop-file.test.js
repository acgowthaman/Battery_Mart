import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeDb } from './helpers/fake-db.js';

// The website reads data/shop.json on every request: an edit shows up without a restart,
// and a broken file never takes the site down.
process.env.NODE_ENV = 'test';
const dir = mkdtempSync(join(tmpdir(), 'battery-mart-web-shop-'));
process.env.SHOP_DATA_DIR = dir;
for (const key of Object.keys(process.env)) if (key.startsWith('SHOP_') && key !== 'SHOP_DATA_DIR') delete process.env[key];

const { configureWeb, createWebRouter } = await import('../src/routes/web.js');
const { saveShop } = await import('../src/lib/shop-store.js');
const { writeFileSync } = await import('node:fs');

test('shop edits and a broken shop.json are handled on the live pages', async () => {
  const app = express();
  configureWeb(app);
  app.use(createWebRouter(createFakeDb({ categories: [], products: [] })));
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await saveShop({ name: 'First Shop', phone: '9876543210' }, { dir });
    let body = await (await fetch(`${base}/contact`)).text();
    assert.match(body, /First Shop/);
    assert.match(body, /tel:\+919876543210/);

    await saveShop({ name: 'Second Shop', phone: '9123456780' }, { dir });
    body = await (await fetch(`${base}/contact`)).text();
    assert.match(body, /Second Shop/);
    assert.match(body, /tel:\+919123456780/);
    assert.doesNotMatch(body, /First Shop/);

    writeFileSync(join(dir, 'shop.json'), '{"name": "half written');
    const response = await fetch(`${base}/contact`);
    assert.equal(response.status, 200, 'a broken file must not break the page');
    assert.doesNotMatch(await response.text(), /tel:/, 'and no stale or invented number is shown');
  } finally {
    server.close();
  }
});
