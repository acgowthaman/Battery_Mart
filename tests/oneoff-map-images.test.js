import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeDb } from './helpers/fake-db.js';
import { applyMapping, buildImageMapping, mappingCsv, urlBasename } from '../scripts/oneoff/map-images.js';

test('the file name is taken from an image link: decoded, without query or folders', () => {
  assert.equal(urlBasename('https://www.example.com/wp-content/uploads/2025/03/48PZTX7R-e1740813313449.jpg'), '48PZTX7R-e1740813313449.jpg');
  assert.equal(urlBasename('https://x.com/a/My%20Photo.png?ver=2#top'), 'My Photo.png');
  assert.equal(urlBasename('/uploads/a.jpg'), 'a.jpg');
  assert.equal(urlBasename(''), '');
  assert.equal(urlBasename(null), '');
});

const product = (n, sku, extra = {}) => ({ id: `p${n}`, sku, slug: sku.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name: `Product ${sku}`, imageUrl: null, ...extra });
const file = (name, size = 100) => ({ name, size });
const site = (name) => `https://www.example.com/wp-content/uploads/2025/03/${name}`;

test('products are mapped through the image link to the local file, whatever the SKU looks like', () => {
  const products = [product(1, 'AAM-BA-A48ATZ14R'), product(2, '12S-600L'), product(3, '200TT54'), product(4, 'STAR12V700'), product(5, 'NOLINK'), product(6, 'NOFILE'), product(7, 'LONELY')];
  const records = [
    { model: 'aam-ba-a48atz14r', image_main: site('48PZTZ14R-1.jpg'), images: [site('48PZTZ14R-1.jpg'), site('48PZTZ14R-2.jpg')] },
    { model: '12S-600L', image_main: site('FAT0-12S-600L-1.png') },
    { model: '200TT54', image_main: site('200TT54-1000x1000.jpg') }, // saved locally as .jpg.jpg
    { model: 'STAR12V700', image_main: site('STAR_INVERTER.jpg') },
    { model: 'NOLINK' },
    { model: 'NOFILE', image_main: site('gone.jpg') },
    { model: 'NOT-IN-DB', image_main: site('x.jpg') },
    { name: 'no model' },
  ];
  const files = [file('48PZTZ14R-1.jpg'), file('48pztz14r-2.jpg'), file('FAT0-12S-600L-1.png'), file('200TT54-1000x1000.jpg.jpg'), file('STAR_INVERTER.jpg'), file('stray.jpg'), file('.DS_Store'), file('notes.txt')];
  const { entries, report } = buildImageMapping({ records, files, products });

  assert.deepEqual(entries.map((e) => [e.sku, e.localFile, e.imageUrl, e.matchedBy]), [
    ['AAM-BA-A48ATZ14R', '48PZTZ14R-1.jpg', '/images/products/aam-ba-a48atz14r.jpg', 'same file name'],
    ['12S-600L', 'FAT0-12S-600L-1.png', '/images/products/12s-600l.png', 'same file name'],
    ['200TT54', '200TT54-1000x1000.jpg.jpg', '/images/products/200tt54.jpg', 'same name, different extension'],
    ['STAR12V700', 'STAR_INVERTER.jpg', '/images/products/star12v700.jpg', 'same file name'],
  ]);
  assert.deepEqual(entries[0].otherFiles, ['48pztz14r-2.jpg']);
  assert.deepEqual(report.noImageLink, ['NOLINK']);
  assert.deepEqual(report.fileNotInFolder, [{ sku: 'NOFILE', links: [site('gone.jpg')] }]);
  assert.deepEqual(report.recordsWithoutProduct, ['NOT-IN-DB']);
  assert.deepEqual(report.unusedFiles, ['stray.jpg']);
  assert.deepEqual(report.productsWithoutImage, ['NOLINK', 'NOFILE', 'LONELY']);
});

test('an image link whose name fits two local files is not guessed', () => {
  const { entries, report } = buildImageMapping({
    records: [{ model: 'A', image_main: site('pic.jpg') }],
    files: [file('pic.png'), file('pic.webp')],
    products: [product(1, 'A')],
  });
  assert.equal(entries.length, 0);
  assert.equal(report.fileNotInFolder.length, 1);
});

test('the main image is used first, and a later image is used when the main file is missing', () => {
  const records = [{ model: 'A', image_main: site('main.jpg'), images: [site('second.jpg')] }];
  const both = buildImageMapping({ records, files: [file('main.jpg'), file('second.jpg')], products: [product(1, 'A')] });
  assert.equal(both.entries[0].localFile, 'main.jpg');
  const onlySecond = buildImageMapping({ records, files: [file('second.jpg')], products: [product(1, 'A')] });
  assert.equal(onlySecond.entries[0].localFile, 'second.jpg');
});

test('the saved CSV quotes every cell', () => {
  const csv = mappingCsv([{ sku: 'A,1', name: 'He said "hi"', localFile: 'a.jpg', siteUrl: 'https://x/a.jpg', imageUrl: '/images/products/a.jpg', matchedBy: 'same file name' }]);
  assert.equal(csv.split('\n')[0], 'sku,name,local_file,site_url,image_url,matched_by');
  assert.equal(csv.split('\n')[1], '"A,1","He said ""hi""","a.jpg","https://x/a.jpg","/images/products/a.jpg","same file name"');
});

async function withFolders(run) {
  const dir = mkdtempSync(join(tmpdir(), 'bm-oneoff-'));
  const source = join(dir, 'images');
  mkdirSync(source);
  try {
    await run({ dir, source, dest: join(dir, 'public', 'images', 'products') });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('applying copies each photo, sets the image link, keeps existing images, and leaves the reviewed flag alone', async () => {
  await withFolders(async ({ source, dest }) => {
    writeFileSync(join(source, 'a.jpg'), 'AAA');
    writeFileSync(join(source, 'b.PNG'), 'BBB');
    writeFileSync(join(source, 'c.jpg'), 'CCC');
    const reviewedAt = new Date('2026-12-01');
    const db = createFakeDb({ categories: [], products: [
      { id: 'p1', sku: 'A1', slug: 'a-one', imageUrl: null, reviewedAt, createdAt: new Date() },
      { id: 'p2', sku: 'B2', slug: 'b-two', imageUrl: null, reviewedAt: null, createdAt: new Date() },
      { id: 'p3', sku: 'C3', slug: 'c-three', imageUrl: '/images/mine.jpg', reviewedAt: null, createdAt: new Date() },
    ] });
    const entries = [{ sku: 'a1', localFile: 'a.jpg' }, { sku: 'B2', localFile: 'b.PNG' }, { sku: 'C3', localFile: 'c.jpg' }, { sku: 'GONE', localFile: 'a.jpg' }];
    const result = await applyMapping({ entries, db, sourceDir: source, destDir: dest });

    assert.equal(result.done, 2);
    assert.deepEqual(result.keptExisting, ['C3']);
    assert.deepEqual(result.missingProduct, ['GONE']);
    assert.equal(readFileSync(join(dest, 'a-one.jpg'), 'utf8'), 'AAA');
    assert.equal(readFileSync(join(dest, 'b-two.png'), 'utf8'), 'BBB');
    assert.ok(!existsSync(join(dest, 'c-three.jpg')));
    const one = await db.product.findUnique({ where: { id: 'p1' } });
    assert.equal(one.imageUrl, '/images/products/a-one.jpg');
    assert.equal(one.reviewedAt.getTime(), reviewedAt.getTime());
    assert.equal((await db.product.findUnique({ where: { id: 'p3' } })).imageUrl, '/images/mine.jpg');

    const again = await applyMapping({ entries, db, sourceDir: source, destDir: dest, replace: true });
    assert.equal(again.done, 3);
    assert.equal((await db.product.findUnique({ where: { id: 'p3' } })).imageUrl, '/images/products/c-three.jpg');
  });
});

test('a missing or oversized file is reported and the others still go ahead', async () => {
  await withFolders(async ({ source, dest }) => {
    writeFileSync(join(source, 'ok.jpg'), 'ok');
    writeFileSync(join(source, 'big.jpg'), Buffer.alloc(8 * 1024 * 1024 + 1));
    const db = createFakeDb({ categories: [], products: ['OK', 'BIG', 'GONE'].map((sku, i) => ({ id: `p${i}`, sku, slug: sku.toLowerCase(), imageUrl: null, createdAt: new Date() })) });
    const result = await applyMapping({
      entries: [{ sku: 'GONE', localFile: 'gone.jpg' }, { sku: 'BIG', localFile: 'big.jpg' }, { sku: 'OK', localFile: 'ok.jpg' }],
      db, sourceDir: source, destDir: dest,
    });
    assert.equal(result.done, 1);
    assert.deepEqual(result.failed.map((f) => f.sku), ['GONE', 'BIG']);
    assert.match(result.failed[1].error, /over 8 MB/);
    assert.equal((await db.product.findUnique({ where: { id: 'p1' } })).imageUrl, null);
  });
});

test('the command stops with a clear message for a missing file, folder or option', () => {
  const run = (...args) => spawnSync('node', ['scripts/oneoff/map-images.js', ...args], { encoding: 'utf8' });
  assert.match(run('--images', 'no-such-folder').stderr, /Images folder not found/);
  assert.match(run('--json', 'no-such.json', '--images', 'tests').stderr, /Catalogue file not found/);
  assert.match(run('--from-mapping', 'no-such.json', '--images', 'tests').stderr, /Mapping file not found/);
  assert.match(run('--nope').stderr, /Unknown option/);
  assert.match(run('--json').stderr, /needs a value/);
  assert.equal(run('--nope').status, 1);
});
