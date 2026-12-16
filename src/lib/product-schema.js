/**
 * Product and category rules for the admin pages: validation, rupee-to-paise conversion
 * and slug generation. Plain functions, no database and no web framework.
 */

export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/; // the same rule the public site uses
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MAX_PRICE_PAISE = 100_000_000; // ₹10,00,000
const MAX_STOCK = 1_000_000;
const MAX_WARRANTY_MONTHS = 600;

const text = (value) => (typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim());

/** "12V 35Ah Car Battery" -> "12v-35ah-car-battery". Never empty. */
export function slugify(name, fallback = 'item') {
  const slug = String(name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100)
    .replace(/-+$/g, '');
  return slug || fallback;
}

/** The slug with a number added when the first choice is taken: "name", "name-2", "name-3"... */
export function slugCandidate(base, attempt) {
  return attempt <= 1 ? base : `${base}-${attempt}`;
}

/**
 * Rupees typed by the owner -> whole paise, with integer arithmetic only.
 * Blank means "Ask for price" and is stored as 0.
 * Returns { ok: true, paise } or { ok: false, error }.
 */
export function rupeesToPaise(input) {
  const raw = text(input).replace(/^₹\s*/, '').replace(/,/g, '').replace(/\s+/g, '');
  if (!raw) return { ok: true, paise: 0 };
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) return { ok: false, error: 'Enter the price in rupees, for example 4999 or 499.90.' };
  const paise = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0') || 0);
  if (paise <= 0) return { ok: false, error: 'Leave the price blank for "Ask for price", or enter an amount above zero.' };
  if (paise > MAX_PRICE_PAISE) return { ok: false, error: 'That price is too high. Check for an extra digit.' };
  return { ok: true, paise };
}

/** Paise -> the text for the price field: 0 -> "", 49990 -> "499.90", 499900 -> "4999". */
export function paiseToRupees(paise) {
  if (!Number.isInteger(paise) || paise <= 0) return '';
  const rupees = Math.trunc(paise / 100);
  const rest = paise % 100;
  return rest ? `${rupees}.${String(rest).padStart(2, '0')}` : String(rupees);
}

const isChecked = (value) => ['on', 'true', '1', 'yes'].includes(text(value).toLowerCase());

function checkImageUrl(raw) {
  if (!raw) return { ok: true, value: null };
  if (raw.length > 2000) return { ok: false };
  if (/^\/images\/[\w./-]+$/.test(raw) && !raw.includes('..')) return { ok: true, value: raw }; // a file already on the site
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:') return { ok: true, value: url.href };
  } catch { /* not a link */ }
  return { ok: false };
}

/**
 * Checks the product form. `showStock` says whether the stock field is on the form.
 * Returns { ok: true, value } with the fields ready for the database (slug is never included),
 * or { ok: false, errors } with one message per field.
 */
export function validateProductForm(input, { showStock = false } = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const errors = {};

  const name = text(source.name);
  if (name.length < 2) errors.name = 'Enter the product name (at least 2 characters).';
  else if (name.length > 200) errors.name = 'The name can have at most 200 characters.';

  const brand = text(source.brand).replace(/\s+/g, ' ');
  if (!brand) errors.brand = 'Enter the brand.';
  else if (brand.length > 100) errors.brand = 'The brand can have at most 100 characters.';

  const sku = text(source.sku);
  if (!sku) errors.sku = 'Enter the model or SKU.';
  else if (sku.length > 100) errors.sku = 'The model can have at most 100 characters.';

  const categoryId = text(source.categoryId);
  if (!categoryId) errors.categoryId = 'Choose a category.';
  else if (!UUID.test(categoryId)) errors.categoryId = 'Choose a category from the list.';

  const price = rupeesToPaise(source.price);
  if (!price.ok) errors.price = price.error;

  const description = text(source.description);
  if (description.length > 5000) errors.description = 'The description can have at most 5000 characters.';

  const image = checkImageUrl(text(source.imageUrl));
  if (!image.ok) errors.imageUrl = 'The image link must start with https://';

  let stock;
  if (showStock) {
    const raw = text(source.stock);
    if (raw === '') stock = 0;
    else if (!/^\d{1,7}$/.test(raw) || Number(raw) > MAX_STOCK) errors.stock = 'Enter the stock as a whole number, 0 or more.';
    else stock = Number(raw);
  }

  // Warranty and capacity are optional and only read when the form sends them, so older forms keep working.
  const extra = {};
  if ('warrantyText' in source) {
    const warranty = text(source.warrantyText).replace(/\s+/g, ' ');
    if (warranty.length > 100) errors.warrantyText = 'The warranty text can have at most 100 characters.';
    else extra.warrantyText = warranty || null;
  }
  if ('warrantyMonths' in source) {
    const raw = text(source.warrantyMonths);
    if (raw === '') extra.warrantyMonths = null;
    else if (!/^\d{1,3}$/.test(raw) || Number(raw) > MAX_WARRANTY_MONTHS) errors.warrantyMonths = 'Enter the warranty as whole months, for example 24.';
    else extra.warrantyMonths = Number(raw);
  }
  if ('capacityLabel' in source) {
    const capacity = text(source.capacityLabel).replace(/\s+/g, ' ');
    if (capacity.length > 50) errors.capacityLabel = 'The capacity can have at most 50 characters.';
    else extra.capacityLabel = capacity || null;
  }

  if (Object.keys(errors).length) return { ok: false, errors };

  const value = {
    ...extra,
    name,
    brand,
    sku,
    categoryId,
    pricePaise: price.paise,
    description: description || null,
    imageUrl: image.value,
    active: isChecked(source.active),
  };
  if (showStock) value.stock = stock;
  return { ok: true, value };
}

/** Checks the "Add category" form. The slug is generated from the name. */
export function validateCategoryForm(input) {
  const name = text(input?.name).replace(/\s+/g, ' ');
  if (name.length < 2) return { ok: false, errors: { name: 'Enter the category name (at least 2 characters).' } };
  if (name.length > 80) return { ok: false, errors: { name: 'The name can have at most 80 characters.' } };
  const slug = slugify(name, '');
  if (!slug) return { ok: false, errors: { name: 'Use some letters or numbers in the name.' } };
  return { ok: true, value: { name, slug } };
}

/**
 * Checks the option prices on the product form. Each option has a field named `vprice_<id>`;
 * an option whose field is missing is left alone. A blank price means "this option has no price".
 * Returns { ok, errors, updates: [{ id, label, from, to }] } (prices in paise, or null).
 */
export function validateVariationPrices(variations = [], source = {}) {
  const errors = {};
  const updates = [];
  for (const variation of variations ?? []) {
    const key = `vprice_${variation.id}`;
    if (!(key in (source ?? {}))) continue;
    const parsed = rupeesToPaise(source[key]);
    if (!parsed.ok) errors[key] = parsed.error;
    else updates.push({ id: variation.id, label: variation.label, from: variation.pricePaise ?? null, to: parsed.paise > 0 ? parsed.paise : null });
  }
  return { ok: Object.keys(errors).length === 0, errors, updates };
}

/** The price shown for a product with options: its lowest option price, or 0 ("Ask for price") when none is priced. */
export function headlinePaise(variations = []) {
  const prices = (variations ?? []).map((v) => v?.pricePaise).filter((price) => Number.isInteger(price) && price > 0);
  return prices.length ? Math.min(...prices) : 0;
}
