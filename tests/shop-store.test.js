import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';

const store = await import('../src/lib/shop-store.js');
const { getShop, loadShop } = await import('../src/lib/shop.js');
const { validateShop, saveShop, readShopFile, restoreBackup, listBackups, ensureShopFile, dataFromEnv, BACKUPS_TO_KEEP } = store;

const tempDir = () => mkdtempSync(join(tmpdir(), 'battery-mart-shop-'));
const valid = (extra = {}) => ({
  name: 'Sample Shop',
  phone: '9876543210',
  whatsapp: '+91 98765 43211',
  address: '12 Sample Street\nSample Town 600000',
  hours: ['Mon to Sat: 9 am to 8 pm'],
  ...extra,
});
const silent = { warn() {}, info() {} };

// ---------- validation ----------

test('validateShop cleans values into stored form', () => {
  const result = validateShop(valid({ about: 'First paragraph.\n\nSecond one,\nover two lines.', showStock: 'on' }));
  assert.equal(result.ok, true);
  assert.equal(result.value.phone, '+919876543210');
  assert.equal(result.value.whatsapp, '+919876543211');
  assert.deepEqual(result.value.address, ['12 Sample Street', 'Sample Town 600000']);
  assert.deepEqual(result.value.about, ['First paragraph.', 'Second one, over two lines.']);
  assert.equal(result.value.showStock, true);
});

test('validateShop rejects bad values with a message per field', () => {
  const result = validateShop({
    name: '',
    phone: '12345',
    whatsapp: 'abc',
    address: Array.from({ length: 7 }, (_, i) => `line ${i}`),
    hours: ['x'.repeat(121)],
    directionsUrl: 'http://maps.example.com/a',
    about: Array.from({ length: 6 }, () => 'p'),
    highlights: [{ title: '', text: 'text without title' }],
    description: 'd'.repeat(161),
  });
  assert.equal(result.ok, false);
  for (const field of ['name', 'phone', 'whatsapp', 'address', 'hours', 'directionsUrl', 'about', 'highlights', 'description']) {
    assert.ok(result.errors[field], `expected an error for ${field}`);
  }
});

test('validateShop limits: name 80, about paragraph 1000, 6 highlights', () => {
  assert.equal(validateShop(valid({ name: 'n'.repeat(80) })).ok, true);
  assert.equal(validateShop(valid({ name: 'n'.repeat(81) })).ok, false);
  assert.equal(validateShop(valid({ about: ['a'.repeat(1000)] })).ok, true);
  assert.equal(validateShop(valid({ about: ['a'.repeat(1001)] })).ok, false);
  const six = Array.from({ length: 6 }, (_, i) => ({ title: `t${i}`, text: '' }));
  assert.equal(validateShop(valid({ highlights: six })).ok, true);
  assert.equal(validateShop(valid({ highlights: [...six, { title: 'x', text: '' }] })).ok, false);
});

test('validateShop drops empty highlight rows and keeps an https directions link', () => {
  const result = validateShop(valid({
    highlights: [{ title: '', text: '' }, { title: 'Genuine batteries', text: 'With warranty' }],
    directionsUrl: 'https://maps.example.com/place',
  }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.value.highlights, [{ title: 'Genuine batteries', text: 'With warranty' }]);
  assert.equal(result.value.directionsUrl, 'https://maps.example.com/place');
});

test('validateShop keeps markup as plain text (it is escaped when shown)', () => {
  const result = validateShop(valid({ name: '<script>alert(1)</script>' }));
  assert.equal(result.ok, true);
  assert.equal(result.value.name, '<script>alert(1)</script>');
});

test('validateShop never throws on odd input', () => {
  for (const input of [null, undefined, 5, 'x', [], { name: { a: 1 } }]) {
    assert.doesNotThrow(() => validateShop(input));
  }
});

// ---------- saving, backups, restore ----------

test('saveShop writes shop.json atomically and leaves no temporary files', async () => {
  const dir = tempDir();
  const result = await saveShop(valid(), { dir });
  assert.equal(result.ok, true);
  assert.equal(result.backup, null); // nothing to back up on the first save
  const saved = JSON.parse(readFileSync(join(dir, 'shop.json'), 'utf8'));
  assert.equal(saved.version, 1);
  assert.equal(saved.name, 'Sample Shop');
  assert.ok(saved.updatedAt);
  assert.deepEqual(readdirSync(dir).filter((name) => name.endsWith('.tmp')), []);
});

test('saveShop with invalid data changes nothing', async () => {
  const dir = tempDir();
  await saveShop(valid(), { dir });
  const before = readFileSync(join(dir, 'shop.json'), 'utf8');
  const result = await saveShop(valid({ phone: 'nope' }), { dir });
  assert.equal(result.ok, false);
  assert.ok(result.errors.phone);
  assert.equal(readFileSync(join(dir, 'shop.json'), 'utf8'), before);
  assert.equal(listBackups(dir).length, 0);
});

test('each save backs up the previous file, even within the same millisecond', async () => {
  const dir = tempDir();
  const now = new Date('2026-12-10T10:00:00.000Z');
  await saveShop(valid({ name: 'One' }), { dir, now });
  await saveShop(valid({ name: 'Two' }), { dir, now });
  await saveShop(valid({ name: 'Three' }), { dir, now });
  const backups = listBackups(dir);
  assert.equal(backups.length, 2);
  const names = backups.map((name) => JSON.parse(readFileSync(join(dir, 'backups', name), 'utf8')).name);
  assert.deepEqual(names.sort(), ['One', 'Two']);
});

test('only the last 20 backups are kept', async () => {
  const dir = tempDir();
  for (let i = 0; i < BACKUPS_TO_KEEP + 5; i += 1) {
    await saveShop(valid({ name: `Shop ${i}` }), { dir, now: new Date(Date.UTC(2026, 11, 10, 10, 0, i)) });
  }
  const backups = listBackups(dir);
  assert.equal(backups.length, BACKUPS_TO_KEEP);
  // newest backup first: it holds the details from just before the last save
  const newest = JSON.parse(readFileSync(join(dir, 'backups', backups[0]), 'utf8'));
  assert.equal(newest.name, `Shop ${BACKUPS_TO_KEEP + 3}`);
});

test('two saves started together both complete, one after the other', async () => {
  const dir = tempDir();
  await saveShop(valid({ name: 'Start' }), { dir });
  const results = await Promise.all([
    saveShop(valid({ name: 'A' }), { dir }),
    saveShop(valid({ name: 'B' }), { dir }),
  ]);
  assert.ok(results.every((result) => result.ok));
  assert.equal(readShopFile(dir).data.name, 'B');
  assert.equal(listBackups(dir).length, 2);
});

test('restoreBackup brings an older version back and backs up the current one', async () => {
  const dir = tempDir();
  await saveShop(valid({ name: 'Original' }), { dir });
  await saveShop(valid({ name: 'Mistake' }), { dir });
  const [backup] = listBackups(dir);
  const result = await restoreBackup(backup, { dir });
  assert.equal(result.ok, true);
  assert.equal(readShopFile(dir).data.name, 'Original');
  const names = listBackups(dir).map((name) => JSON.parse(readFileSync(join(dir, 'backups', name), 'utf8')).name);
  assert.ok(names.includes('Mistake'), 'the file replaced by the restore is itself backed up');
});

test('restoreBackup refuses names that are not backups (no path tricks)', async () => {
  const dir = tempDir();
  for (const name of ['../shop.json', 'shop.json', 'shop-x.json', '', null, '/etc/passwd']) {
    assert.equal((await restoreBackup(name, { dir })).ok, false);
  }
});

test('restoreBackup refuses an unusable backup file', async () => {
  const dir = tempDir();
  mkdirSync(join(dir, 'backups'));
  const name = 'shop-2026-12-10T10-00-00-000Z.json';
  writeFileSync(join(dir, 'backups', name), '{not json');
  const result = await restoreBackup(name, { dir });
  assert.equal(result.ok, false);
  assert.match(result.errors.backup, /cannot be used/);
});

// ---------- reading ----------

test('readShopFile reports missing, empty, corrupt and invalid files without throwing', () => {
  const dir = tempDir();
  assert.equal(readShopFile(dir).status, 'missing');

  writeFileSync(join(dir, 'shop.json'), '   \n');
  assert.match(readShopFile(dir).reason, /empty/);

  writeFileSync(join(dir, 'shop.json'), '{"name": "Half written');
  assert.match(readShopFile(dir).reason, /not valid JSON/);

  writeFileSync(join(dir, 'shop.json'), '[]');
  assert.equal(readShopFile(dir).status, 'invalid');

  writeFileSync(join(dir, 'shop.json'), JSON.stringify({ version: 1, name: '' }));
  assert.match(readShopFile(dir).reason, /invalid values \(name\)/);

  writeFileSync(join(dir, 'shop.json'), JSON.stringify({ version: 99, name: 'X' }));
  assert.match(readShopFile(dir).reason, /unsupported version/);
});

// ---------- getShop ----------

const noImages = { publicDir: '/nonexistent' };

test('getShop uses the file when it is valid, and picks up edits without a restart', async () => {
  const dir = tempDir();
  const env = { SHOP_NAME: 'From env', SHOP_PHONE: '9000000000' };
  await saveShop(valid({ name: 'First name' }), { dir });
  const first = getShop({ dir, env, ...noImages });
  assert.equal(first.source, 'file');
  assert.equal(first.name, 'First name');
  assert.equal(first.phone.dial, '+919876543210');
  assert.equal(getShop({ dir, env, ...noImages }), first, 'unchanged file reuses the cached object');

  await saveShop(valid({ name: 'Second name', phone: '9123456780' }), { dir });
  const second = getShop({ dir, env, ...noImages });
  assert.equal(second.name, 'Second name');
  assert.equal(second.phone.dial, '+919123456780');
});

test('getShop falls back to the SHOP_* settings when the file is missing or broken, and never throws', async () => {
  const dir = tempDir();
  const env = { SHOP_NAME: 'From env', SHOP_PHONE: '9000000000' };
  const missing = getShop({ dir, env, ...noImages });
  assert.equal(missing.source, 'env');
  assert.equal(missing.name, 'From env');

  writeFileSync(join(dir, 'shop.json'), '{"name": "Half written');
  const broken = getShop({ dir, env, ...noImages });
  assert.equal(broken.source, 'env');
  assert.equal(broken.name, 'From env');

  // with nothing at all, safe defaults
  const bare = getShop({ dir: tempDir(), env: {}, ...noImages });
  assert.equal(bare.name, 'Battery Mart');
  assert.equal(bare.phone, null);

  // and it recovers once the file is fixed
  await saveShop(valid({ name: 'Fixed' }), { dir });
  assert.equal(getShop({ dir, env, ...noImages }).name, 'Fixed');
});

test('a file shop keeps the existing rules: empty values are left out, bad numbers hide the links', async () => {
  const dir = tempDir();
  await saveShop({ name: 'Bare Shop' }, { dir });
  const shop = getShop({ dir, env: {}, ...noImages });
  assert.equal(shop.phone, null);
  assert.equal(shop.whatsapp, null);
  assert.deepEqual(shop.address, []);
  assert.equal(shop.directionsUrl, null);
  assert.equal(shop.enquiry, '');
  assert.equal(shop.showStock, false);
});

test('siteUrl and images still come from .env and public/images', async () => {
  const dir = tempDir();
  await saveShop(valid(), { dir });
  const shop = getShop({ dir, env: { SITE_URL: 'https://example.com/' }, ...noImages });
  assert.equal(shop.siteUrl, 'https://example.com');
  assert.equal(shop.logo, null);
});

// ---------- first-time creation ----------

test('ensureShopFile creates shop.json from the SHOP_* settings once, then leaves it alone', async () => {
  const dir = tempDir();
  const env = {
    SHOP_NAME: 'Env Shop',
    SHOP_PHONE: '9876543210',
    SHOP_WHATSAPP_NUMBER: 'not a number',
    SHOP_ADDRESS: 'Line one\\nLine two',
    SHOP_HIGHLIGHTS: 'Warranty|On every battery',
    SHOW_STOCK_STATUS: 'true',
  };
  assert.equal(await ensureShopFile({ env, dir, log: silent }), 'created');
  const data = readShopFile(dir).data;
  assert.equal(data.name, 'Env Shop');
  assert.equal(data.phone, '+919876543210');
  assert.equal(data.whatsapp, '', 'an invalid number is left empty, not copied');
  assert.deepEqual(data.address, ['Line one', 'Line two']);
  assert.deepEqual(data.highlights, [{ title: 'Warranty', text: 'On every battery' }]);
  assert.equal(data.showStock, true);

  await saveShop(valid({ name: 'Edited later' }), { dir });
  assert.equal(await ensureShopFile({ env, dir, log: silent }), 'exists');
  assert.equal(readShopFile(dir).data.name, 'Edited later');
});

test('ensureShopFile never overwrites a broken file', async () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'shop.json'), '{broken');
  assert.equal(await ensureShopFile({ env: { SHOP_NAME: 'X' }, dir, log: silent }), 'exists');
  assert.equal(readFileSync(join(dir, 'shop.json'), 'utf8'), '{broken');
});

test('ensureShopFile reports failure instead of throwing when the folder cannot be written', async () => {
  const dir = tempDir();
  const blocker = join(dir, 'blocker');
  writeFileSync(blocker, 'a file where a folder is needed');
  assert.equal(await ensureShopFile({ env: { SHOP_NAME: 'X' }, dir: join(blocker, 'data'), log: silent }), 'failed');
});

test('dataFromEnv matches what loadShop shows for the same settings', () => {
  const env = { SHOP_NAME: 'Same', SHOP_PHONE: '9876543210', SHOP_ADDRESS: 'A\\nB' };
  const fromEnv = loadShop(env, noImages);
  const stored = dataFromEnv(env);
  assert.equal(stored.name, fromEnv.name);
  assert.equal(stored.phone, fromEnv.phone.dial);
  assert.deepEqual(stored.address, fromEnv.address);
});
