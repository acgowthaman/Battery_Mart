/**
 * ONE-TIME JOB: give catalogue products their photos.
 *
 * The scraped catalogue file already holds each product's image link(s) from the source site (image_main,
 * images[]), and the photos in the local images folder are those same files, named as in the link. So the
 * match is exact: product (record.model = SKU) -> its image link -> the file name in the link -> your local
 * file. Nothing is guessed from SKUs, and the site is not contacted.
 *
 * Usage (from the project root, with the database running):
 *   node scripts/oneoff/map-images.js --dry-run         build the mapping, save it, change nothing else
 *   node scripts/oneoff/map-images.js                   same, then copy the photos and set the image links
 *   node scripts/oneoff/map-images.js --from-mapping data/import/image-mapping.json
 *                                                       re-apply a saved mapping (e.g. to another database)
 * Options: --replace (also replace images products already have), --images <folder> (default images),
 *          --json <file> (default data/import/madrasbattery_all_products.json), --out <folder> (default data/import)
 *
 * Saves data/import/image-mapping.json and image-mapping.csv (data/ is not committed).
 * To remove this job later: delete this file and tests/oneoff-map-images.test.js.
 */
import fs from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const IMAGE_EXT = /\.(?:jpe?g|png|webp)$/i;
const MAX_BYTES = 8 * 1024 * 1024;
const URL_PREFIX = '/images/products/';

/** The file name at the end of an image link, decoded: ".../uploads/2025/03/48PZTX7R-e1740.jpg?x=1" -> "48PZTX7R-e1740.jpg" */
export function urlBasename(url) {
  const last = String(url ?? '').trim().split(/[?#]/)[0].split('/').filter(Boolean).pop() ?? '';
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** A file name without any image extension (also handles ".jpg.jpg"), lower case. */
const stemKey = (name) => {
  let stem = String(name).toLowerCase();
  while (IMAGE_EXT.test(stem)) stem = stem.replace(IMAGE_EXT, '');
  return stem;
};

function indexFiles(names) {
  const exact = new Map();
  const byStem = new Map();
  for (const name of names) {
    exact.set(name.toLowerCase(), name);
    const key = stemKey(name);
    if (!byStem.has(key)) byStem.set(key, []);
    byStem.get(key).push(name);
  }
  return { exact, byStem };
}

function findLocal(index, url) {
  const base = urlBasename(url);
  if (!base) return null;
  const exact = index.exact.get(base.toLowerCase());
  if (exact) return { file: exact, matchedBy: 'same file name' };
  const sameStem = index.byStem.get(stemKey(base));
  if (sameStem?.length === 1) return { file: sameStem[0], matchedBy: 'same name, different extension' };
  return null;
}

/**
 * @param records  the scraped catalogue records
 * @param files    [{ name, size }] the local images folder
 * @param products [{ id, sku, slug, name }] from the database
 */
export function buildImageMapping({ records, files, products }) {
  const photos = files.filter((file) => IMAGE_EXT.test(file.name) && !file.name.startsWith('.'));
  const index = indexFiles(photos.map((file) => file.name));
  const bySku = new Map(products.map((product) => [String(product.sku ?? '').trim().toLowerCase(), product]));

  const entries = [];
  const report = { recordsWithoutProduct: [], noImageLink: [], fileNotInFolder: [], unusedFiles: [], productsWithoutImage: [] };
  const referenced = new Set();

  for (const record of records) {
    const sku = String(record?.model ?? '').trim();
    if (!sku) continue;
    const product = bySku.get(sku.toLowerCase());
    if (!product) {
      report.recordsWithoutProduct.push(sku);
      continue;
    }
    const links = [...new Set([record.image_main, ...(Array.isArray(record.images) ? record.images : [])].filter((u) => typeof u === 'string' && u.trim()))];
    if (!links.length) {
      report.noImageLink.push(sku);
      continue;
    }
    const found = [];
    for (const link of links) {
      const hit = findLocal(index, link);
      if (hit && !found.some((item) => item.file === hit.file)) found.push({ link, ...hit });
    }
    if (!found.length) {
      report.fileNotInFolder.push({ sku, links: links.slice(0, 3) });
      continue;
    }
    const [chosen, ...others] = found;
    for (const item of found) referenced.add(item.file);
    entries.push({
      sku: product.sku,
      name: product.name ?? '',
      localFile: chosen.file,
      siteUrl: chosen.link,
      imageUrl: `${URL_PREFIX}${product.slug}${extname(chosen.file).toLowerCase()}`,
      matchedBy: chosen.matchedBy,
      otherFiles: others.map((item) => item.file),
    });
  }

  const mapped = new Set(entries.map((entry) => entry.sku));
  report.unusedFiles = photos.map((file) => file.name).filter((name) => !referenced.has(name));
  report.productsWithoutImage = products.map((product) => product.sku).filter((sku) => !mapped.has(sku));
  return { entries, report };
}

/** Copies each mapped photo into the site's image folder and sets the product's image link. */
export async function applyMapping({ entries, db, sourceDir, destDir, replace = false }) {
  const products = await db.product.findMany({ select: { id: true, sku: true, slug: true, imageUrl: true } });
  const bySku = new Map(products.map((product) => [String(product.sku ?? '').trim().toLowerCase(), product]));
  fs.mkdirSync(destDir, { recursive: true });
  const result = { done: 0, keptExisting: [], missingProduct: [], failed: [] };
  for (const entry of entries) {
    const product = bySku.get(String(entry.sku).trim().toLowerCase());
    if (!product) {
      result.missingProduct.push(entry.sku);
      continue;
    }
    if (product.imageUrl && !replace) {
      result.keptExisting.push(entry.sku);
      continue;
    }
    try {
      const from = join(sourceDir, entry.localFile);
      if (fs.statSync(from).size > MAX_BYTES) throw new Error(`file is over ${MAX_BYTES / 1024 / 1024} MB`);
      const target = `${product.slug}${extname(entry.localFile).toLowerCase()}`;
      fs.copyFileSync(from, join(destDir, target));
      await db.product.update({ where: { id: product.id }, data: { imageUrl: `${URL_PREFIX}${target}` } }); // the reviewed flag is not touched
      result.done += 1;
    } catch (error) {
      result.failed.push({ sku: entry.sku, file: entry.localFile, error: error?.message ?? String(error) });
    }
  }
  return result;
}

const csvCell = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
export const mappingCsv = (entries) =>
  `${['sku', 'name', 'local_file', 'site_url', 'image_url', 'matched_by'].join(',')}\n${entries
    .map((e) => [e.sku, e.name, e.localFile, e.siteUrl, e.imageUrl, e.matchedBy].map(csvCell).join(','))
    .join('\n')}\n`;

function parseArgs(argv) {
  const opts = { dryRun: false, replace: false, images: 'images', json: 'data/import/madrasbattery_all_products.json', out: 'data/import', fromMapping: null };
  const withValue = { '--images': 'images', '--json': 'json', '--out': 'out', '--from-mapping': 'fromMapping' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--replace') opts.replace = true;
    else if (withValue[arg]) {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`${arg} needs a value`);
      opts[withValue[arg]] = argv[(i += 1)];
    } else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

const sample = (items, n = 10) => items.slice(0, n).map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(', ') + (items.length > n ? `, and ${items.length - n} more` : '');
const need = (path, what) => {
  if (!fs.existsSync(path)) {
    console.error(`${what} not found: ${path}`);
    process.exit(1);
  }
};

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const imagesDir = resolve(opts.images);
  const outDir = resolve(opts.out);
  need(imagesDir, 'Images folder');
  if (opts.fromMapping) need(resolve(opts.fromMapping), 'Mapping file');
  else need(resolve(opts.json), 'Catalogue file');

  await import('dotenv/config');
  const { prisma: db } = await import('../../src/lib/db.js');
  try {
    let entries;
    if (opts.fromMapping) {
      entries = JSON.parse(fs.readFileSync(resolve(opts.fromMapping), 'utf8')).entries ?? [];
      console.log(`Read ${entries.length} mappings from ${opts.fromMapping}`);
    } else {
      const records = JSON.parse(fs.readFileSync(resolve(opts.json), 'utf8'));
      if (!Array.isArray(records)) throw new Error('The catalogue file must be a list of products');
      if (!records.some((r) => r?.image_main || (Array.isArray(r?.images) && r.images.length))) {
        throw new Error('No image links found in the catalogue file (looked for image_main and images[])');
      }
      const files = fs.readdirSync(imagesDir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => ({ name: e.name, size: fs.statSync(join(imagesDir, e.name)).size }));
      const products = await db.product.findMany({ select: { id: true, sku: true, slug: true, name: true } });
      const built = buildImageMapping({ records, files, products });
      entries = built.entries;

      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(join(outDir, 'image-mapping.json'), `${JSON.stringify({ createdAt: new Date().toISOString(), source: opts.json, entries, report: built.report }, null, 2)}\n`);
      fs.writeFileSync(join(outDir, 'image-mapping.csv'), mappingCsv(entries));
      const r = built.report;
      console.log(`Mapping (${opts.dryRun ? 'dry-run' : 'live'}):`);
      console.log(`  Products with a photo found: ${entries.length} of ${products.length}`);
      console.log(`  Products whose image file is not in the folder: ${r.fileNotInFolder.length}${r.fileNotInFolder.length ? ` -> ${sample(r.fileNotInFolder.map((x) => x.sku))}` : ''}`);
      console.log(`  Products with no image link in the catalogue: ${r.noImageLink.length}${r.noImageLink.length ? ` -> ${sample(r.noImageLink)}` : ''}`);
      console.log(`  Catalogue products missing from the database: ${r.recordsWithoutProduct.length}${r.recordsWithoutProduct.length ? ` -> ${sample(r.recordsWithoutProduct)}` : ''}`);
      console.log(`  Photos in the folder not used by any product: ${r.unusedFiles.length}${r.unusedFiles.length ? ` -> ${sample(r.unusedFiles)}` : ''}`);
      console.log(`  Saved: ${join(outDir, 'image-mapping.json')} and image-mapping.csv`);
    }

    if (opts.dryRun) {
      console.log('Dry-run: no photos were copied and no products were changed.');
      return;
    }
    const result = await applyMapping({ entries, db, sourceDir: imagesDir, destDir: resolve('public/images/products'), replace: opts.replace });
    console.log(`Applied: ${result.done} products now have a photo.`);
    if (result.keptExisting.length) console.log(`  Kept their current image (use --replace to change): ${result.keptExisting.length}`);
    if (result.missingProduct.length) console.log(`  Not in this database: ${sample(result.missingProduct)}`);
    for (const f of result.failed) console.log(`  FAILED ${f.sku} (${f.file}): ${f.error}`);
    if (result.failed.length) process.exitCode = 1;
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err?.message ?? err);
    process.exit(1);
  });
}
