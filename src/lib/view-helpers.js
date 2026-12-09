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
