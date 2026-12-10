import 'dotenv/config';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePhone } from './phone.js';
import { readShopFile, dataDir } from './shop-store.js';

/**
 * Single source of truth for the shop's public details.
 *
 * Nothing here is invented: every value comes from environment variables
 * (see .env.example) or from files the shop drops into public/images/.
 * Anything that is not supplied is simply left out of the website.
 */

const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url));

// Multi-line values are written as "line one\nline two" in .env.
const toLines = (value) =>
  String(value ?? '')
    .split(/\\n|\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

export { normalizePhone };

const asHttpUrl = (value) => {
  try {
    const url = new URL(String(value ?? '').trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
};

/**
 * Builds the frozen shop object the views use, from plain shop details.
 * `fields` has the shape of data/shop.json (phone numbers as text, lists as arrays).
 */
function buildShop(fields, { siteUrl, publicDir, source, warnings = [] }) {
  const phone = normalizePhone(fields.phone);
  const whatsapp = normalizePhone(fields.whatsapp);

  const findImage = (names) => {
    const found = names.find((name) => existsSync(join(publicDir, 'images', name)));
    return found ? `/images/${found}` : null;
  };

  const enquiry =
    whatsapp && phone ? 'on WhatsApp or by phone'
      : whatsapp ? 'on WhatsApp'
        : phone ? 'by phone'
          : '';

  return Object.freeze({
    name: String(fields.name ?? '').trim() || 'Battery Mart',
    description: String(fields.description ?? '').trim(),
    phone,
    whatsapp,
    address: fields.address ?? [],
    hours: fields.hours ?? [],
    directionsUrl: fields.directionsUrl || null,
    about: fields.about ?? [],
    highlights: (fields.highlights ?? []).filter((item) => item.title),
    siteUrl,
    showStock: fields.showStock === true,
    logo: findImage(['logo.svg', 'logo.png', 'logo.webp']),
    heroImage: findImage(['hero.webp', 'hero.jpg', 'hero.jpeg', 'hero.png']),
    enquiry, // "on WhatsApp or by phone" | "on WhatsApp" | "by phone" | ""
    source, // 'file' (data/shop.json) or 'env' (SHOP_* settings)
    warnings,
  });
}

/** Shop details from the SHOP_* environment settings (the fallback when data/shop.json is not usable). */
export function loadShop(env = process.env, { publicDir = PUBLIC_DIR } = {}) {
  const warnings = [];

  const phone = normalizePhone(env.SHOP_PHONE);
  if (env.SHOP_PHONE && !phone) warnings.push('SHOP_PHONE is not a valid phone number, so the Call links are hidden.');
  const whatsapp = normalizePhone(env.SHOP_WHATSAPP_NUMBER);
  if (env.SHOP_WHATSAPP_NUMBER && !whatsapp) warnings.push('SHOP_WHATSAPP_NUMBER is not a valid phone number, so the WhatsApp links are hidden.');
  if (!env.SHOP_PHONE) warnings.push('SHOP_PHONE is not set, so the Call links are hidden.');
  if (!env.SHOP_WHATSAPP_NUMBER) warnings.push('SHOP_WHATSAPP_NUMBER is not set, so the WhatsApp links are hidden.');

  const directionsUrl = asHttpUrl(env.SHOP_DIRECTIONS_URL);
  if (env.SHOP_DIRECTIONS_URL && !directionsUrl) warnings.push('SHOP_DIRECTIONS_URL must be a full http(s) link and was ignored.');

  const highlights = toLines(env.SHOP_HIGHLIGHTS).map((line) => {
    const [title, ...rest] = line.split('|');
    return { title: title.trim(), text: rest.join('|').trim() };
  });

  return buildShop(
    {
      name: env.SHOP_NAME,
      description: env.SHOP_DESCRIPTION,
      phone: env.SHOP_PHONE,
      whatsapp: env.SHOP_WHATSAPP_NUMBER,
      address: toLines(env.SHOP_ADDRESS),
      hours: toLines(env.SHOP_HOURS),
      directionsUrl,
      about: toLines(env.SHOP_ABOUT),
      highlights,
      showStock: String(env.SHOW_STOCK_STATUS ?? '').toLowerCase() === 'true',
    },
    { siteUrl: asHttpUrl(env.SITE_URL)?.replace(/\/+$/, '') ?? null, publicDir, source: 'env', warnings },
  );
}

const warn = (message) => {
  if (process.env.NODE_ENV !== 'test') console.warn(`[website] ${message}`);
};

let cached = { key: null, shop: null };
let envCache = { env: null, publicDir: null, shop: null };

/** The SHOP_* based shop, rebuilt only when the settings object or image folder differ. */
function envShopFor(env, publicDir) {
  if (envCache.shop && envCache.env === env && envCache.publicDir === publicDir) return envCache.shop;
  envCache = { env, publicDir, shop: loadShop(env, { publicDir }) };
  return envCache.shop;
}

/**
 * The shop details to use for the current request.
 *
 * Reads data/shop.json when it is usable, so an edit shows up on the next request without a
 * restart (the file is only re-read when its modified time or size changes, so this is cheap
 * and also works when the app is restarted by a process manager). When the file is missing,
 * empty or invalid, the SHOP_* settings are used instead and a warning is logged once.
 * This function never throws.
 */
export function getShop({ dir = dataDir(), env = process.env, publicDir = PUBLIC_DIR } = {}) {
  try {
    const read = readShopFile(dir);
    const key = `${dir}|${read.status}|${read.stamp ?? ''}`;
    if (cached.key === key && cached.shop) return cached.shop;

    let shop;
    if (read.status === 'ok') {
      shop = buildShop(read.data, {
        siteUrl: asHttpUrl(env.SITE_URL)?.replace(/\/+$/, '') ?? null,
        publicDir,
        source: 'file',
      });
    } else {
      if (read.status === 'invalid') warn(`${read.reason}, so the SHOP_* settings are used instead. Fix or restore data/shop.json.`);
      shop = envShopFor(env, publicDir);
      if (read.status === 'missing' && cached.key === null) for (const message of shop.warnings) warn(message);
    }
    cached = { key, shop };
    return shop;
  } catch (error) {
    warn(`Could not load shop details (${error.message}), so safe defaults are used.`);
    return cached.shop ?? envShopFor({}, publicDir);
  }
}

export const GENERAL_ENQUIRY_TEXT = 'Hi, I would like to ask about a battery.';

export function productEnquiryText(product) {
  const sku = product.sku ? ` (${product.sku})` : '';
  return `Hi, I am interested in ${product.name}${sku}. Please share its availability and details.`;
}

/** wa.me link with a URL-encoded pre-filled message. Null when no WhatsApp number is configured. */
export function whatsappUrl(shopConfig, text) {
  if (!shopConfig.whatsapp) return null;
  return `https://wa.me/${shopConfig.whatsapp.digits}?text=${encodeURIComponent(text)}`;
}

/** tel: link. Null when no phone number is configured. */
export function telUrl(shopConfig) {
  return shopConfig.phone ? `tel:${shopConfig.phone.dial}` : null;
}
