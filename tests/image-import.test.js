import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeDb } from './helpers/fake-db.js';
import { applyImageImport, filenameStems, formatImageSummary, normalizeKey, planImageImport } from '../src/lib/image-import.js';

const names = (file) => filenameStems(file).map((item) => item.stem);

test('file names are cleaned of doubled extensions, upload stamps, sizes and picture numbers', () => {
  assert.deepEqual(names('AAM-BL-0BL700LMF.jpg'), ['AAM-BL-0BL700LMF']);
  assert.deepEqual(names('AAM-BL-0BL600LMF-e1740812950155.jpg'), ['AAM-BL-0BL600LMF']);
  assert.deepEqual(names('200TT54-1000x1000.jpg.jpg'), ['200TT54']);
  assert.deepEqual(names('48PZTX7R-e1740813313449.jpg'), ['48PZTX7R']);
  assert.deepEqual(names('AAM-BL-0BL400LMF-3.jpg'), ['AAM-BL-0BL400LMF-3', 'AAM-BL-0BL400LMF']);
  assert.deepEqual(names('AAM-BL-0BL700RMF-3-e1740814132183.jpg'), ['AAM-BL-0BL700RMF-3', 'AAM-BL-0BL700RMF']);
  assert.deepEqual(names('12XL2.5L-C-1.jpg'), ['12XL2.5L-C-1', '12XL2.5L-C']);
  assert.deepEqual(names('48S-TZ5A.PNG'), ['48S-TZ5A']);
});

test('model numbers compare ignoring capitals, dashes, spaces and dots', () => {
  assert.equal(normalizeKey('12XL2.5L-C'), normalizeKey('12xl2.5l c'));
  assert.equal(normalizeKey(' - '), '');
});

const product = (id, sku, extra = {}) => ({ id: `p-${id}`, sku, slug: sku.toLowerCase().replace(/[^a-z0-9]+/g, '-'), imageUrl: null, ...extra });
const file = (name, size = 1000) => ({ name, size });

test('files are matched to products by model number, and noise on the file name is ignored', () => {
  const products = [product(1, 'AAM-BL-0BL700LMF'), product(2, '48PZTX7R'), product(3, '200TT54'), product(4, '12XL2.5L-C'), product(5, 'NO-PHOTO')];
  const plan = planImageImport({
    products,
    files: [file('AAM-BL-0BL700LMF.jpg'), file('48PZTX7R-e1740813313449.jpg'), file('200TT54-1000x1000.jpg.jpg'), file('12XL2.5L-C-1.jpg'), file('mystery.jpg'), file('.DS_Store'), file('notes.txt')],
  });
  assert.deepEqual(plan.assignments.map((a) => [a.product.sku, a.file, a.imageUrl]), [
    ['AAM-BL-0BL700LMF', 'AAM-BL-0BL700LMF.jpg', '/images/products/aam-bl-0bl700lmf.jpg'],
    ['48PZTX7R', '48PZTX7R-e1740813313449.jpg', '/images/products/48pztx7r.jpg'],
    ['200TT54', '200TT54-1000x1000.jpg.jpg', '/images/products/200tt54.jpg'],
    ['12XL2.5L-C', '12XL2.5L-C-1.jpg', '/images/products/12xl2-5l-c.jpg'],
  ]);
  assert.deepEqual(plan.unmatched, ['mystery.jpg']);
  assert.deepEqual(plan.withoutImage, ['NO-PHOTO']);
});

test('with several files for one model, the plain name wins, then the lowest picture number', () => {
  const plan = planImageImport({
    products: [product(1, 'ABC'), product(2, 'XYZ')],
    files: [file('ABC-3.jpg'), file('ABC.jpg'), file('ABC-2.jpg'), file('XYZ-3.jpg'), file('XYZ-2.jpg')],
  });
  assert.equal(plan.assignments.find((a) => a.product.sku === 'ABC').file, 'ABC.jpg');
  assert.equal(plan.assignments.find((a) => a.product.sku === 'XYZ').file, 'XYZ-2.jpg');
  assert.deepEqual(plan.alternates.find((a) => a.sku === 'ABC').others, ['ABC-2.jpg', 'ABC-3.jpg']);
});

test('a file whose full name is a model number beats the same name with the picture number removed', () => {
  const plan = planImageImport({ products: [product(1, 'AB'), product(2, 'AB-1')], files: [file('AB-1.jpg')] });
  assert.deepEqual(plan.assignments.map((a) => a.product.sku), ['AB-1']);
});

test('a model number shared by two products is not guessed', () => {
  const plan = planImageImport({ products: [product(1, 'AB-1'), product(2, 'AB1')], files: [file('AB-1.jpg')] });
  assert.equal(plan.assignments.length, 0);
  assert.deepEqual(plan.ambiguous, [{ file: 'AB-1.jpg', skus: ['AB-1', 'AB1'] }]);
});

test('a product keeps its current image unless --replace is used, and huge files are skipped', () => {
  const products = [product(1, 'ABC', { imageUrl: '/images/old.jpg' })];
  const keep = planImageImport({ products, files: [file('ABC.jpg')] });
  assert.deepEqual([keep.assignments.length, keep.keptExisting], [0, ['ABC']]);
  assert.equal(keep.withoutImage.length, 0);
  assert.equal(planImageImport({ products, files: [file('ABC.jpg')], replace: true }).assignments.length, 1);
  const big = planImageImport({ products: [product(2, 'BIG')], files: [file('BIG.jpg', 9 * 1024 * 1024)] });
  assert.deepEqual([big.assignments.length, big.tooLarge], [0, ['BIG.jpg']]);
});

test('applying copies the files into the site folder and saves the image link without touching the reviewed flag', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bm-images-'));
  try {
    const source = join(dir, 'source');
    const dest = join(dir, 'public', 'images', 'products');
    mkdirSync(source);
    writeFileSync(join(source, '200TT54-1000x1000.jpg.jpg'), 'PHOTO-A');
    writeFileSync(join(source, 'ZZ.png'), 'PHOTO-B');
    const reviewedAt = new Date('2026-12-01');
    const db = createFakeDb({
      categories: [],
      products: [
        { id: 'p1', sku: '200TT54', slug: 'tt-54', name: 'TT 54', brand: 'T', imageUrl: null, reviewedAt, active: true, pricePaise: 1, createdAt: new Date() },
        { id: 'p2', sku: 'ZZ', slug: 'zz-battery', name: 'ZZ', brand: 'T', imageUrl: null, reviewedAt: null, active: false, pricePaise: 1, createdAt: new Date() },
      ],
    });
    const products = await db.product.findMany({ select: { id: true, sku: true, slug: true, imageUrl: true } });
    const plan = planImageImport({ products, files: [file('200TT54-1000x1000.jpg.jpg'), file('ZZ.png')] });
    const result = await applyImageImport({ plan, db, sourceDir: source, destDir: dest });

    assert.deepEqual([result.done, result.failed], [2, []]);
    assert.equal(readFileSync(join(dest, 'tt-54.jpg'), 'utf8'), 'PHOTO-A');
    assert.equal(readFileSync(join(dest, 'zz-battery.png'), 'utf8'), 'PHOTO-B');
    const saved = await db.product.findUnique({ where: { id: 'p1' } });
    assert.equal(saved.imageUrl, '/images/products/tt-54.jpg');
    assert.equal(saved.reviewedAt.getTime(), reviewedAt.getTime());
    assert.match(formatImageSummary(plan, { dryRun: false, result }), /done: 2, failed: 0/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a file that cannot be copied is reported and the others still go ahead', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bm-images-fail-'));
  try {
    mkdirSync(join(dir, 'source'));
    writeFileSync(join(dir, 'source', 'GOOD.jpg'), 'x');
    const db = createFakeDb({ categories: [], products: [
      { id: 'a', sku: 'GONE', slug: 'gone', imageUrl: null, createdAt: new Date() },
      { id: 'b', sku: 'GOOD', slug: 'good', imageUrl: null, createdAt: new Date() },
    ] });
    const plan = planImageImport({ products: await db.product.findMany({}), files: [file('GONE.jpg'), file('GOOD.jpg')] }); // GONE.jpg is not on disk
    const result = await applyImageImport({ plan, db, sourceDir: join(dir, 'source'), destDir: join(dir, 'out') });
    assert.equal(result.done, 1);
    assert.equal(result.failed[0].sku, 'GONE');
    assert.equal((await db.product.findUnique({ where: { id: 'a' } })).imageUrl, null);
    assert.ok(existsSync(join(dir, 'out', 'good.jpg')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the command stops with a clear message for a missing folder or an unknown option', () => {
  const run = (...args) => spawnSync('node', ['scripts/import-images.js', ...args], { encoding: 'utf8' });
  const missing = run('definitely-not-a-folder');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Folder not found/);
  const unknown = run('--nope');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown option/);
});
