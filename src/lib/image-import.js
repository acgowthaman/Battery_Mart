import fs from 'node:fs';
import { basename, extname, join } from 'node:path';

const IMAGE_EXT = /\.(?:jpe?g|png|webp)$/i;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const IMAGE_URL_PREFIX = '/images/products/';

/** Compares model numbers regardless of capitals, dashes, spaces and dots. */
export const normalizeKey = (value) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * The names a file could stand for, most specific first. Photo files carry noise after the model:
 * a doubled extension (".jpg.jpg"), a web-upload stamp ("-e1740813313449"), a size ("-1000x1000")
 * and a picture number ("-3"). The first name is the file name without the first three; the second
 * also drops the picture number.
 */
export function filenameStems(filename) {
  let stem = String(filename ?? '');
  while (IMAGE_EXT.test(stem)) stem = stem.replace(IMAGE_EXT, '');
  for (let previous = null; previous !== stem; ) {
    previous = stem;
    stem = stem.replace(/[-_]e\d{9,}$/i, '').replace(/[-_]\d{2,4}x\d{2,4}$/i, '');
  }
  const names = [{ stem, variant: 0 }];
  const numbered = /^(.+?)[-_ ](\d{1,2})$/.exec(stem);
  if (numbered) names.push({ stem: numbered[1], variant: Number(numbered[2]) });
  return names;
}

/**
 * Decides which image goes to which product. Pure: nothing is read or written.
 * @param files    [{ name, size }] the image folder's files
 * @param products [{ id, sku, slug, imageUrl }]
 * @param replace  also replace images that products already have
 */
export function planImageImport({ files, products, replace = false }) {
  const bySku = new Map();
  for (const product of products) {
    const key = normalizeKey(product.sku);
    if (!key) continue;
    if (!bySku.has(key)) bySku.set(key, []);
    bySku.get(key).push(product);
  }

  const candidates = new Map(); // product id -> [{ file, rank, variant }]
  const unmatched = [];
  const ambiguous = [];
  const tooLarge = [];

  for (const file of files) {
    if (!IMAGE_EXT.test(file.name) || file.name.startsWith('.')) continue; // not a photo: ignored quietly
    if (file.size > MAX_IMAGE_BYTES) {
      tooLarge.push(file.name);
      continue;
    }
    let hit = null;
    for (const [rank, { stem, variant }] of filenameStems(file.name).entries()) {
      const owners = bySku.get(normalizeKey(stem));
      if (owners) { hit = { owners, rank, variant }; break; }
    }
    if (!hit) unmatched.push(file.name);
    else if (hit.owners.length > 1) ambiguous.push({ file: file.name, skus: hit.owners.map((owner) => owner.sku) });
    else {
      const [owner] = hit.owners;
      if (!candidates.has(owner.id)) candidates.set(owner.id, []);
      candidates.get(owner.id).push({ file: file.name, rank: hit.rank, variant: hit.variant });
    }
  }

  const byId = new Map(products.map((product) => [product.id, product]));
  const assignments = [];
  const alternates = [];
  const keptExisting = [];
  for (const [id, list] of candidates) {
    const product = byId.get(id);
    list.sort((a, b) => a.rank - b.rank || a.variant - b.variant || a.file.localeCompare(b.file));
    const [best, ...others] = list;
    if (product.imageUrl && !replace) {
      keptExisting.push(product.sku);
      continue;
    }
    assignments.push({ product, file: best.file, imageUrl: `${IMAGE_URL_PREFIX}${product.slug}${extname(best.file).toLowerCase()}` });
    if (others.length) alternates.push({ sku: product.sku, used: best.file, others: others.map((other) => other.file) });
  }

  const withoutImage = products
    .filter((product) => !product.imageUrl && !candidates.has(product.id))
    .map((product) => product.sku);

  return { assignments, alternates, keptExisting, unmatched, ambiguous, tooLarge, withoutImage };
}

/** Copies the chosen files into the site's image folder and points each product at its copy. */
export async function applyImageImport({ plan, db, sourceDir, destDir }) {
  fs.mkdirSync(destDir, { recursive: true });
  let done = 0;
  const failed = [];
  for (const item of plan.assignments) {
    try {
      fs.copyFileSync(join(sourceDir, item.file), join(destDir, basename(item.imageUrl)));
      await db.product.update({ where: { id: item.product.id }, data: { imageUrl: item.imageUrl } }); // never touches the reviewed flag
      done += 1;
    } catch (error) {
      failed.push({ sku: item.product.sku, file: item.file, error: error?.message ?? String(error) });
    }
  }
  return { done, failed };
}

const list = (items, max = 25) =>
  items.slice(0, max).join(', ') + (items.length > max ? `, and ${items.length - max} more` : '');

export function formatImageSummary(plan, { dryRun, result = null } = {}) {
  const lines = [`Image import (${dryRun ? 'dry-run' : 'live'}):`];
  lines.push(`  Products to get an image: ${plan.assignments.length}${dryRun ? '' : ` (done: ${result?.done ?? 0}, failed: ${result?.failed.length ?? 0})`}`);
  if (plan.keptExisting.length) lines.push(`  Kept their current image (use --replace to change): ${plan.keptExisting.length}`);
  lines.push(`  Products still without an image: ${plan.withoutImage.length}`);
  lines.push(`  Files that match no product: ${plan.unmatched.length}${plan.unmatched.length ? ` -> ${list(plan.unmatched)}` : ''}`);
  if (plan.ambiguous.length) lines.push(`  Files that match more than one product (skipped): ${plan.ambiguous.map((a) => `${a.file} -> ${a.skus.join(' / ')}`).join('; ')}`);
  if (plan.alternates.length) lines.push(`  Products with several files (first one used): ${plan.alternates.length} -> ${list(plan.alternates.map((a) => `${a.sku} [used ${a.used}; also ${a.others.join(', ')}]`), 10)}`);
  if (plan.tooLarge.length) lines.push(`  Files over ${MAX_IMAGE_BYTES / 1024 / 1024} MB (skipped): ${list(plan.tooLarge)}`);
  for (const failure of result?.failed ?? []) lines.push(`  FAILED ${failure.sku} (${failure.file}): ${failure.error}`);
  return lines.join('\n');
}
