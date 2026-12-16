/**
 * Small, dependency-free helpers used by the EJS views.
 * They are pure functions so they are easy to test and reuse.
 */

/**
 * Formats an integer paise amount as rupees using Indian digit grouping.
 * Integer arithmetic only: the stored paise value is never turned into a float.
 * Returns null for values that are not a positive integer, so callers can omit the price.
 */
export function formatPrice(pricePaise) {
  if (!Number.isInteger(pricePaise) || pricePaise <= 0) return null;
  const rupees = Math.trunc(pricePaise / 100);
  const paise = pricePaise % 100;
  const whole = new Intl.NumberFormat('en-IN').format(rupees);
  return `₹${whole}${paise ? `.${String(paise).padStart(2, '0')}` : ''}`;
}

/**
 * Only same-site paths and https URLs are allowed as image sources.
 * Anything else (http, data:, javascript:, garbage) falls back to the local placeholder.
 */
export function safeImageUrl(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (text.startsWith('/') && !text.startsWith('//')) return text;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Builds "/path?a=1&b=2", dropping empty values and page 1. */
export function buildUrl(path, params = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    if (key === 'page' && Number(value) <= 1) continue;
    query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

/** Splits free text into paragraphs on blank lines. */
export function toParagraphs(text) {
  return String(text ?? '')
    .split(/\r?\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** One-line plain-text summary for meta descriptions. */
export function summarize(text, max = 155) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}

/** Customer-facing stock wording. Never exposes the stock count. */
export function stockLabel(stock) {
  return Number(stock) > 0 ? 'In stock' : 'Out of stock';
}

const positivePrices = (variations) =>
  (variations ?? []).map((v) => v?.pricePaise).filter((p) => Number.isInteger(p) && p > 0);

/**
 * Price shown on cards and at the top of the product page:
 * "From ₹X" when the product has two or more different option prices, otherwise the plain price.
 * Returns null when there is no price (callers then show "Ask for price").
 */
export function listingPrice(product) {
  const prices = positivePrices(product?.variations);
  if (prices.length >= 2 && Math.min(...prices) !== Math.max(...prices)) {
    return `From ${formatPrice(Math.min(...prices))}`;
  }
  return formatPrice(product?.pricePaise);
}

/** Rows for the "Pricing" section: each priced option, then the MRP. Empty when there is nothing to show. */
export function pricingRows(product) {
  const rows = (product?.variations ?? [])
    .filter((v) => Number.isInteger(v?.pricePaise) && v.pricePaise > 0 && String(v?.label ?? '').trim())
    .map((v) => ({ label: String(v.label).trim(), value: formatPrice(v.pricePaise) }));
  const mrp = formatPrice(product?.mrpPaise);
  if (mrp) rows.push({ label: 'MRP', value: mrp });
  return rows;
}

/** Specs worth showing. A spec named "Price" only repeats the option names, so it is left out. */
export function visibleSpecs(product) {
  return (product?.specs ?? []).filter(
    (spec) => String(spec?.name ?? '').trim() && String(spec?.value ?? '').trim() && String(spec.name).trim().toLowerCase() !== 'price',
  );
}

const normalizeLine = (text) =>
  String(text ?? '')
    .toLowerCase()
    .replace(/\s*\([^)]*\)\s*$/, '') // a trailing "(MODEL)"
    .replace(/[\s.:;,-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Description paragraphs for display. The imported description repeats the product name and
 * the feature lines, which the page now shows on their own, so those lines are left out here.
 * The stored text is not changed.
 */
export function descriptionParagraphs(product) {
  const skip = new Set(
    [
      product?.name,
      product?.sku,
      `${product?.brand ?? ''} ${product?.sku ?? ''}`,
      `${product?.brand ?? ''} ${product?.name ?? ''}`,
      ...(product?.features ?? []).map((feature) => feature?.text),
    ]
      .map(normalizeLine)
      .filter(Boolean),
  );
  return toParagraphs(product?.description)
    .map((paragraph) =>
      paragraph
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !skip.has(normalizeLine(line)))
        .join('\n'),
    )
    .filter(Boolean);
}
