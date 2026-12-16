import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeDb } from './helpers/fake-db.js';

process.env.NODE_ENV = 'test';
for (const key of Object.keys(process.env)) if (key.startsWith('SHOP_')) delete process.env[key];
process.env.SHOP_DATA_DIR = mkdtempSync(join(tmpdir(), 'battery-mart-groups-'));
process.env.SHOP_NAME = 'Test Shop';

const { configureWeb, createWebRouter } = await import('../src/routes/web.js');
const { categoriesByGroup } = await import('../src/lib/home-groups.js');

const names = [
  '2 Wheeler Battery', '3 Wheeler Battery', 'Accessories', 'Bus/Van/Truck Battery', 'CAR / SUV / MPV Battery',
  'e-rickshaw battery', 'High Capacity Inverters', 'Home Inverters', 'Inverter Battery',
  'Line Interactive UPS', 'Lithium Battery', 'On-line / Off-Line UPS', 'Truck Inverter Combo',
];
const slugOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const categories = names.map((name, i) => ({ id: `c${i}`, name, slug: slugOf(name) }));
let n = 0;
const make = (categoryName, count, extra = {}) =>
  Array.from({ length: count }, () => {
    n += 1;
    const category = categories.find((c) => c.name === categoryName);
    return {
      id: `p${n}`, slug: `item-${n}`, name: `${categoryName} item ${n}`, brand: 'Voltra', sku: `SKU-${n}`, description: null,
      imageUrl: null, pricePaise: 100000, stock: 1, active: true, categoryId: category.id, createdAt: new Date(2026, 0, 1 + (n % 28)), ...extra,
    };
  });
const products = [
  ...make('2 Wheeler Battery', 3), ...make('3 Wheeler Battery', 2), ...make('CAR / SUV / MPV Battery', 4),
  ...make('Bus/Van/Truck Battery', 2), ...make('Home Inverters', 3), ...make('High Capacity Inverters', 2),
  ...make('Inverter Battery', 1), ...make('Line Interactive UPS', 2), ...make('Lithium Battery', 1),
  ...make('Home Inverters', 5, { active: false }), // hidden ones never count
  ...make('Truck Inverter Combo', 1),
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
const tiles = (body) => [...body.matchAll(/<a class="category-card" href="([^"]+)">\s*<span class="category-card__name">([^<]+)<\/span>\s*<span class="category-card__count">([^<]+)<\/span>/g)]
  .map((m) => ({ href: m[1], name: m[2], count: m[3].trim() }));

test('groups: a category joins the first group whose words are in its name', () => {
  const by = Object.fromEntries(categoriesByGroup(categories).map((g) => [g.key, g.categories.map((c) => c.name)]));
  assert.deepEqual(by['two-wheeler'], ['2 Wheeler Battery']);
  assert.deepEqual(by.car, ['CAR / SUV / MPV Battery']);
  assert.deepEqual(by.truck, ['Bus/Van/Truck Battery', 'Truck Inverter Combo']); // first match wins, so not also Inverter
  assert.deepEqual(by.inverter, ['High Capacity Inverters', 'Home Inverters', 'Inverter Battery']);
  const used = Object.values(by).flat();
  for (const left of ['3 Wheeler Battery', 'Accessories', 'e-rickshaw battery', 'Line Interactive UPS', 'Lithium Battery', 'On-line / Off-Line UPS']) {
    assert.ok(!used.includes(left), left);
  }
});

test('home shows only the four group tiles, with counts summed over their categories', async () => {
  const { body } = await html('/');
  assert.deepEqual(tiles(body), [
    { href: '/products?group=two-wheeler', name: 'Two-wheeler', count: '3 products' },
    { href: '/products?group=car', name: 'Car', count: '4 products' },
    { href: '/products?group=truck', name: 'Truck', count: '3 products' },
    { href: '/products?group=inverter', name: 'Inverter', count: '6 products' },
  ]);
  const section = body.slice(body.indexOf('id="categories-title"'), body.indexOf('id="latest-title"'));
  assert.ok(section.length > 0);
  assert.doesNotMatch(section, /3 Wheeler|UPS|Lithium|Accessories|e-rickshaw/);
});

test('a group tile is left out when none of its categories has a visible product', async () => {
  const bare = express();
  configureWeb(bare);
  bare.use(createWebRouter(createFakeDb({ categories, products: products.filter((p) => !/Truck/.test(p.name)) })));
  const srv = bare.listen(0);
  try {
    const body = await (await fetch(`http://127.0.0.1:${srv.address().port}/`)).text();
    assert.deepEqual(tiles(body).map((t) => t.name), ['Two-wheeler', 'Car', 'Inverter']);
  } finally {
    srv.close();
  }
});

test('a group page lists the products of all its categories and nothing else', async () => {
  const { res, body } = await html('/products?group=inverter');
  assert.equal(res.status, 200);
  assert.match(body, /6 products in inverters and inverter batteries/);
  assert.match(body, /Home Inverters item/);
  assert.match(body, /Inverter Battery item/);
  assert.doesNotMatch(body, /2 Wheeler Battery item|UPS item|Lithium Battery item/);
  assert.match(body, /<h1[^>]*>Inverters and inverter batteries<\/h1>/);
});

test('the sidebar on the Products page still lists every category with products, and a search keeps the group', async () => {
  const { body } = await html('/products?group=car');
  for (const name of ['3 Wheeler Battery', 'Line Interactive UPS', 'Lithium Battery', 'Home Inverters']) {
    assert.ok(body.includes(`>${name}</a>`), name);
  }
  assert.match(body, /<input type="hidden" name="group" value="car">/);
  assert.doesNotMatch(body, /On-line \/ Off-Line UPS/); // no visible products: not listed
});

test('other categories are found by searching their name, and an unknown group is ignored', async () => {
  const search = await html('/products?q=UPS');
  assert.match(search.body, /2 products matching/);
  assert.match(search.body, /Line Interactive UPS item/);
  const unknown = await html('/products?group=nonsense');
  assert.equal(unknown.res.status, 200);
  assert.match(unknown.body, /\d+ products/);
  assert.doesNotMatch(unknown.body, / in /);
  const category = await html('/products?category=lithium-battery&group=car');
  assert.match(category.body, /1 product in Lithium Battery/); // a chosen category wins over a group
});
