/**
 * Catalogue JSON import: pure mapping, validation, text hygiene scan, dry-run summary,
 * and transactional Prisma persistence.
 */

import { MAX_PRICE_PAISE, slugCandidate, slugify } from './product-schema.js';

export const PRIMARY_CATEGORY_NAMES = [
  'CAR / SUV / MPV Battery',
  'Inverter Battery',
  'Home Inverters',
  'Bus/Van/Truck Battery',
  '2 Wheeler Battery',
  'High Capacity Inverters',
  'SMF / VRLA Battery',
  'Tractor Battery',
  'Lithium Battery',
  '3 Wheeler Battery',
  'e-rickshaw battery',
  'Solar Battery',
  'On-line / Off-Line UPS',
  'Accessories',
  'Line Interactive UPS',
];

export const CATEGORY_OVERRIDES_BY_SKU = {
  'AAM-BL-0BL700LMF': 'CAR / SUV / MPV Battery',
  DRIVE700R: 'CAR / SUV / MPV Battery',
  DRIVE700RF: 'CAR / SUV / MPV Battery',
  RIDE700R: 'CAR / SUV / MPV Battery',
  '48S-70RF': 'CAR / SUV / MPV Battery',
};

const PRIMARY_CATEGORY_SET = new Set(PRIMARY_CATEGORY_NAMES);
const OVERRIDE_BY_LOWER_SKU = new Map(
  Object.entries(CATEGORY_OVERRIDES_BY_SKU).map(([sku, category]) => [sku.toLowerCase(), category]),
);

const URL_PATTERN = /https?:\/\/|www\./i;
const EMAIL_PATTERN = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const PHONE_PATTERN = /(?:\+?91[\s-]?)?[6-9]\d{9}\b|\b\d{3,5}[-\s]\d{6,8}\b/;

const cleanText = (value) => (value == null ? '' : String(value).replace(/\u00a0/g, ' ').trim());

/** Convert a whole or decimal rupee value into integer paise without float drift. */
export function rupeesValueToPaise(value) {
  if (value == null || value === '') return { ok: true, value: null };
  if (typeof value === 'boolean' || (typeof value !== 'number' && typeof value !== 'string')) {
    return { ok: false, error: 'Price must be a number' };
  }
  const raw = String(value).trim();
  if (!raw) return { ok: true, value: null };
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) return { ok: false, error: `Invalid price "${raw}"` };
  const paise = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0') || 0);
  if (paise > MAX_PRICE_PAISE) {
    return { ok: false, error: `Price "${raw}" is above the maximum of ${MAX_PRICE_PAISE / 100} rupees` };
  }
  return { ok: true, value: paise };
}

/** Resolve canonical brand spellings by merging case variants (most frequent wins). */
export function buildBrandMap(records) {
  const counts = new Map();
  for (const record of records) {
    const raw = cleanText(record?.brand).replace(/\s+/g, ' ');
    if (!raw) continue;
    const key = raw.toLowerCase();
    let group = counts.get(key);
    if (!group) {
      group = new Map();
      counts.set(key, group);
    }
    group.set(raw, (group.get(raw) ?? 0) + 1);
  }

  const canonical = new Map();
  const merges = [];
  for (const [key, variants] of counts.entries()) {
    const sorted = [...variants.entries()].sort((a, b) => b[1] - a[1]);
    const winner = sorted[0][0];
    canonical.set(key, winner);
    for (const [variant, count] of sorted.slice(1)) {
      merges.push({ from: variant, to: winner, count });
    }
  }
  return { canonical, merges };
}

function checkHygiene(record, skuLabel) {
  const fields = [
    ['name', record.name],
    ['brand', record.brand],
    ['model', record.model],
    ['description', record.description],
    ['warranty', record.warranty],
    ['capacity', record.capacity],
    ...(Array.isArray(record.categories) ? record.categories.map((c, i) => [`categories[${i}]`, c]) : []),
    ...(Array.isArray(record.features) ? record.features.map((f, i) => [`features[${i}]`, f]) : []),
    ...(record.specs_other && typeof record.specs_other === 'object'
      ? Object.entries(record.specs_other).flatMap(([k, v]) => [[`specs_other.${k}(key)`, k], [`specs_other.${k}`, v]])
      : []),
  ];

  const violations = [];
  for (const [field, value] of fields) {
    const str = cleanText(value);
    if (!str) continue;
    if (URL_PATTERN.test(str)) violations.push({ sku: skuLabel, field, kind: 'link' });
    if (EMAIL_PATTERN.test(str)) violations.push({ sku: skuLabel, field, kind: 'email' });
    if (PHONE_PATTERN.test(str)) violations.push({ sku: skuLabel, field, kind: 'phone' });
  }
  return violations;
}

function resolvePrimaryCategory(labels, sku) {
  const matched = labels.find((label) => PRIMARY_CATEGORY_SET.has(label));
  if (matched) return { name: matched, override: false };
  const override = OVERRIDE_BY_LOWER_SKU.get(sku.toLowerCase());
  if (override) return { name: override, override: true };
  return null;
}

function mapVariations(rawVariations) {
  if (!Array.isArray(rawVariations)) return { ok: true, items: [] };
  const items = [];
  for (let i = 0; i < rawVariations.length; i += 1) {
    const v = rawVariations[i];
    const label = cleanText(v?.label);
    if (!label) return { ok: false, error: `Variation ${i} is missing a label` };

    const price = rupeesValueToPaise(v?.price);
    if (!price.ok) return { ok: false, error: `Variation "${label}": ${price.error}` };

    const mrp = rupeesValueToPaise(v?.mrp);
    if (!mrp.ok) return { ok: false, error: `Variation "${label}" MRP: ${mrp.error}` };

    const sourceVariationId = v?.variation_id == null || v?.variation_id === ''
      ? null
      : Number.isInteger(v.variation_id) ? v.variation_id : null;

    items.push({
      label,
      exchangeType: cleanText(v?.exchange) || null,
      pricePaise: price.value,
      mrpPaise: mrp.value,
      sku: cleanText(v?.sku) || null,
      inStock: typeof v?.in_stock === 'boolean' ? v.in_stock : null,
      sourceVariationId,
      position: i,
    });
  }
  return { ok: true, items };
}

function parseHeadlinePrice(record, variations) {
  const positiveVariationPrices = variations
    .map((v) => v.pricePaise)
    .filter((p) => Number.isInteger(p) && p > 0);
  if (variations.length > 0) {
    return {
      ok: true,
      paise: positiveVariationPrices.length > 0 ? Math.min(...positiveVariationPrices) : 0,
    };
  }
  const minPrice = rupeesValueToPaise(record.price_min);
  if (!minPrice.ok) return { ok: false, error: minPrice.error };
  return { ok: true, paise: minPrice.value ?? 0 };
}

function parseOptionalInt(value, fieldName) {
  if (value == null || value === '') return { ok: true, value: null };
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    return { ok: false, error: `Invalid ${fieldName}` };
  }
  return { ok: true, value };
}

function parseOptionalFloat(value, fieldName) {
  if (value == null || value === '') return { ok: true, value: null };
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return { ok: false, error: `Invalid ${fieldName}` };
  }
  return { ok: true, value };
}

function parseScrapedAt(value) {
  const raw = cleanText(value);
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Validate and map raw JSON records into database-ready product payloads without touching a database.
 */
export function prepareCatalogueImport(
  records,
  { publish = false, existingSlugs = new Set(), existingByLowerSku = new Map() } = {},
) {
  if (!Array.isArray(records)) {
    throw new Error('Catalogue JSON must be an array of product records.');
  }

  const { canonical: brandMap, merges: brandMerges } = buildBrandMap(records);
  const takenSlugs = new Set(existingSlugs);
  const seenSkus = new Set();

  const items = [];
  const skipped = [];
  const hygieneViolations = [];
  const overridesUsed = [];
  const slugCollisions = [];

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record || typeof record !== 'object') {
      skipped.push({ index, sku: '(invalid)', reason: 'Record is not an object' });
      continue;
    }

    const sku = cleanText(record.model);
    if (!sku) {
      skipped.push({ index, sku: '(missing)', reason: 'Missing model/SKU' });
      continue;
    }

    const skuKey = sku.toLowerCase();
    if (seenSkus.has(skuKey)) {
      skipped.push({ index, sku, reason: 'Duplicate model/SKU in input file' });
      continue;
    }
    seenSkus.add(skuKey);

    hygieneViolations.push(...checkHygiene(record, sku));

    const name = cleanText(record.name);
    if (!name) {
      skipped.push({ index, sku, reason: 'Missing product name' });
      continue;
    }

    const rawBrand = cleanText(record.brand).replace(/\s+/g, ' ');
    const brand = brandMap.get(rawBrand.toLowerCase()) ?? rawBrand;
    if (!brand) {
      skipped.push({ index, sku, reason: 'Missing brand' });
      continue;
    }

    const labels = (Array.isArray(record.categories) ? record.categories : [])
      .map((label) => cleanText(label))
      .filter(Boolean);

    const primaryCategory = resolvePrimaryCategory(labels, sku);
    if (!primaryCategory) {
      skipped.push({ index, sku, reason: 'No primary category label and no override' });
      continue;
    }
    if (primaryCategory.override) {
      overridesUsed.push({ sku, categoryName: primaryCategory.name });
    }

    const variationsResult = mapVariations(record.variations);
    if (!variationsResult.ok) {
      skipped.push({ index, sku, reason: variationsResult.error });
      continue;
    }

    const headlinePrice = parseHeadlinePrice(record, variationsResult.items);
    if (!headlinePrice.ok) {
      skipped.push({ index, sku, reason: headlinePrice.error });
      continue;
    }

    const mrp = rupeesValueToPaise(record.mrp);
    if (!mrp.ok) {
      skipped.push({ index, sku, reason: `MRP: ${mrp.error}` });
      continue;
    }

    const discountPct = parseOptionalInt(record.discount_pct, 'discount_pct');
    if (!discountPct.ok) {
      skipped.push({ index, sku, reason: discountPct.error });
      continue;
    }

    const warrantyMonths = parseOptionalInt(record.warranty_total_months, 'warranty_total_months');
    if (!warrantyMonths.ok) {
      skipped.push({ index, sku, reason: warrantyMonths.error });
      continue;
    }

    const capacityAh = parseOptionalFloat(record.capacity_ah, 'capacity_ah');
    if (!capacityAh.ok) {
      skipped.push({ index, sku, reason: capacityAh.error });
      continue;
    }

    const existing = existingByLowerSku.get(skuKey);
    let slug;
    if (existing) {
      slug = existing.slug;
      takenSlugs.add(slug);
    } else {
      const baseSlug = slugify(name, 'product');
      let attempt = 1;
      slug = slugCandidate(baseSlug, attempt);
      while (takenSlugs.has(slug)) {
        attempt += 1;
        slug = slugCandidate(baseSlug, attempt);
      }
      takenSlugs.add(slug);
      if (attempt > 1) {
        slugCollisions.push({ sku, name, slug });
      }
    }

    const features = (Array.isArray(record.features) ? record.features : [])
      .map((line) => cleanText(line))
      .filter(Boolean)
      .map((text, position) => ({ position, text }));

    const specs = record.specs_other && typeof record.specs_other === 'object' && !Array.isArray(record.specs_other)
      ? Object.entries(record.specs_other)
          .map(([specName, specValue]) => [cleanText(specName), cleanText(specValue)])
          .filter(([specName, specValue]) => specName && specValue)
          .map(([specName, specValue], position) => ({ position, name: specName, value: specValue }))
      : [];

    const labelRows = labels.map((label, position) => ({ position, label }));

    items.push({
      sku,
      slug,
      primaryCategoryName: primaryCategory.name,
      productData: {
        name,
        slug,
        brand,
        sku,
        description: cleanText(record.description) || null,
        imageUrl: null,
        pricePaise: headlinePrice.paise,
        stock: 0,
        active: Boolean(publish),
        mrpPaise: mrp.value,
        discountPct: discountPct.value,
        capacityLabel: cleanText(record.capacity) || null,
        capacityAh: capacityAh.value,
        warrantyText: cleanText(record.warranty) || null,
        warrantyMonths: warrantyMonths.value,
        sourceInStock: typeof record.in_stock === 'boolean' ? record.in_stock : null,
        sourceScrapedAt: parseScrapedAt(record.scraped_at),
      },
      variations: variationsResult.items,
      features,
      specs,
      labels: labelRows,
    });
  }

  const stats = computeStats(items, skipped);

  return {
    items,
    skipped,
    hygieneViolations,
    brandMerges,
    overridesUsed,
    slugCollisions,
    stats,
  };
}

function computeStats(items, skipped) {
  const categories = new Set();
  const distinctLabels = new Set();
  const distinctSpecNames = new Set();
  const brands = new Set();

  let labelRows = 0;
  let variationRows = 0;
  let twoPriceProducts = 0;
  let onePriceProducts = 0;
  let unpricedProducts = 0;
  let featureRows = 0;
  let specRows = 0;
  let warrantyTextCount = 0;
  let warrantyMonthsCount = 0;
  let capacityCount = 0;

  for (const item of items) {
    categories.add(item.primaryCategoryName);
    brands.add(item.productData.brand);
    labelRows += item.labels.length;
    for (const row of item.labels) distinctLabels.add(row.label);
    variationRows += item.variations.length;
    if (item.variations.length === 2) twoPriceProducts += 1;
    else if (item.productData.pricePaise > 0) onePriceProducts += 1;
    else unpricedProducts += 1;
    featureRows += item.features.length;
    specRows += item.specs.length;
    for (const row of item.specs) distinctSpecNames.add(row.name);
    if (item.productData.warrantyText) warrantyTextCount += 1;
    if (item.productData.warrantyMonths != null) warrantyMonthsCount += 1;
    if (item.productData.capacityLabel || item.productData.capacityAh != null) capacityCount += 1;
  }

  return {
    products: items.length,
    skipped: skipped.length,
    primaryCategories: categories.size,
    labelRows,
    distinctLabels: distinctLabels.size,
    variationRows,
    twoPriceProducts,
    onePriceProducts,
    pricedProducts: twoPriceProducts + onePriceProducts,
    unpricedProducts,
    featureRows,
    specRows,
    distinctSpecNames: distinctSpecNames.size,
    warrantyTextCount,
    warrantyMonthsCount,
    capacityCount,
    brands: brands.size,
  };
}

async function resolveCategoryIds(db, categoryNames) {
  const existing = await db.category.findMany();
  const byLowerName = new Map(existing.map((c) => [c.name.toLowerCase(), c]));
  const bySlug = new Map(existing.map((c) => [c.slug, c]));
  const takenSlugs = new Set(existing.map((c) => c.slug));

  const categoryIdByName = new Map();
  const categoriesCreated = [];

  for (const name of categoryNames) {
    const found = byLowerName.get(name.toLowerCase()) ?? bySlug.get(slugify(name, 'category'));
    if (found) {
      categoryIdByName.set(name, found.id);
      continue;
    }

    const baseSlug = slugify(name, 'category');
    let attempt = 1;
    let slug = slugCandidate(baseSlug, attempt);
    while (takenSlugs.has(slug)) {
      attempt += 1;
      slug = slugCandidate(baseSlug, attempt);
    }
    takenSlugs.add(slug);

    const created = await db.category.create({ data: { name, slug } });
    byLowerName.set(created.name.toLowerCase(), created);
    bySlug.set(created.slug, created);
    categoryIdByName.set(name, created.id);
    categoriesCreated.push(created.name);
  }

  return { categoryIdByName, categoriesCreated };
}

/**
 * Run a dry-run or live database import for parsed JSON records.
 */
export async function importCatalogue({ db, records, dryRun = false, publish = false }) {
  const existingProducts = dryRun
    ? []
    : await db.product.findMany({ select: { id: true, sku: true, slug: true, reviewedAt: true } });
  const byLowerSku = new Map(existingProducts.map((p) => [p.sku.toLowerCase(), p]));

  const prepared = prepareCatalogueImport(records, {
    publish,
    existingSlugs: new Set(existingProducts.map((p) => p.slug)),
    existingByLowerSku: byLowerSku,
  });

  if (prepared.hygieneViolations.length > 0) {
    return {
      ...prepared,
      dryRun,
      created: 0,
      updated: 0,
      skippedReviewed: [],
      failed: [],
      categoriesCreated: [],
      ok: false,
    };
  }

  if (dryRun) {
    return {
      ...prepared,
      dryRun: true,
      created: 0,
      updated: 0,
      skippedReviewed: [],
      failed: [],
      categoriesCreated: [],
      ok: prepared.skipped.length === 0,
    };
  }

  const neededCategories = [...new Set(prepared.items.map((item) => item.primaryCategoryName))];
  const { categoryIdByName, categoriesCreated } = await resolveCategoryIds(db, neededCategories);

  let created = 0;
  let updated = 0;
  const skippedReviewed = [];
  const failed = [];

  for (const item of prepared.items) {
    const existing = byLowerSku.get(item.sku.toLowerCase());
    if (existing?.reviewedAt) {
      skippedReviewed.push(item.sku);
      continue;
    }

    const categoryId = categoryIdByName.get(item.primaryCategoryName);

    try {
      const outcome = await db.$transaction(async (tx) => {
        let productId;
        let kind;
        if (existing) {
          const { slug: _ignoreSlug, stock: _ignoreStock, active: _ignoreActive, ...rest } = item.productData;
          const updateData = {
            ...rest,
            categoryId,
            ...(publish ? { active: true } : {}),
          };
          const saved = await tx.product.update({ where: { id: existing.id }, data: updateData });
          productId = saved.id;
          await tx.productVariation.deleteMany({ where: { productId } });
          await tx.productFeature.deleteMany({ where: { productId } });
          await tx.productSpec.deleteMany({ where: { productId } });
          await tx.productLabel.deleteMany({ where: { productId } });
          kind = 'updated';
        } else {
          const saved = await tx.product.create({
            data: { ...item.productData, categoryId },
          });
          productId = saved.id;
          byLowerSku.set(saved.sku.toLowerCase(), saved);
          kind = 'created';
        }

        if (item.variations.length) {
          await tx.productVariation.createMany({
            data: item.variations.map((row) => ({ ...row, productId })),
          });
        }
        if (item.features.length) {
          await tx.productFeature.createMany({
            data: item.features.map((row) => ({ ...row, productId })),
          });
        }
        if (item.specs.length) {
          await tx.productSpec.createMany({
            data: item.specs.map((row) => ({ ...row, productId })),
          });
        }
        if (item.labels.length) {
          await tx.productLabel.createMany({
            data: item.labels.map((row) => ({ ...row, productId })),
          });
        }
        return kind;
      });
      if (outcome === 'created') created += 1;
      else updated += 1;
    } catch (err) {
      failed.push({ sku: item.sku, reason: err?.message ?? String(err) });
    }
  }

  return {
    ...prepared,
    dryRun: false,
    created,
    updated,
    skippedReviewed,
    failed,
    categoriesCreated,
    ok: prepared.skipped.length === 0 && failed.length === 0,
  };
}

/** Format human-readable summary of section 3 totals, merges, overrides, collisions, and skips. */
export function formatImportSummary(result) {
  const { stats } = result;
  const lines = [
    `Catalogue import (${result.dryRun ? 'dry-run' : 'live'}):`,
    `  Products: ${stats.products} (priced: ${stats.pricedProducts} [${stats.twoPriceProducts} two-price, ${stats.onePriceProducts} one-price], unpriced: ${stats.unpricedProducts})`,
    `  Primary categories: ${stats.primaryCategories}`,
    `  Labels: ${stats.labelRows} (${stats.distinctLabels} distinct)`,
    `  Variations: ${stats.variationRows}`,
    `  Features: ${stats.featureRows}`,
    `  Specs: ${stats.specRows} (${stats.distinctSpecNames} distinct names)`,
    `  Warranty text: ${stats.warrantyTextCount}, months: ${stats.warrantyMonthsCount}`,
    `  Capacity: ${stats.capacityCount}`,
    `  Brands: ${stats.brands}`,
  ];

  if (!result.dryRun) {
    lines.push(
      `  DB changes: created=${result.created}, updated=${result.updated}, skippedReviewed=${result.skippedReviewed.length}, failed=${result.failed.length}, categoriesCreated=${result.categoriesCreated.length}`,
    );
  }
  if (result.brandMerges.length) {
    lines.push(`  Brand merges: ${result.brandMerges.map((m) => `${m.from} -> ${m.to} (${m.count})`).join(', ')}`);
  }
  if (result.overridesUsed.length) {
    lines.push(`  Category overrides (${result.overridesUsed.length}): ${result.overridesUsed.map((o) => `${o.sku} -> ${o.categoryName}`).join(', ')}`);
  }
  if (result.slugCollisions.length) {
    lines.push(`  Slug collisions (${result.slugCollisions.length}): ${result.slugCollisions.map((c) => `${c.sku} -> ${c.slug}`).join(', ')}`);
  }
  if (result.hygieneViolations.length) {
    lines.push(`  Hygiene failures (${result.hygieneViolations.length}):`);
    for (const v of result.hygieneViolations) lines.push(`    - ${v.sku} [${v.field}]: contains ${v.kind}`);
  }
  if (result.skipped.length) {
    lines.push(`  Skipped (${result.skipped.length}):`);
    for (const s of result.skipped) lines.push(`    - ${s.sku}: ${s.reason}`);
  }
  if (result.failed.length) {
    lines.push(`  Failed (${result.failed.length}):`);
    for (const f of result.failed) lines.push(`    - ${f.sku}: ${f.reason}`);
  }
  return lines.join('\n');
}
