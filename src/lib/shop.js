import 'dotenv/config';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

/**
 * Turns a phone number into a dialable form.
 * Accepts +91 numbers, 10-digit Indian numbers and numbers with a leading 0
 * (STD landlines). Returns null when the value is empty or not a valid number.
 */
export function normalizePhone(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const digits = text.replace(/\D/g, '');
  let international;
  if (text.startsWith('+')) international = digits;
  else if (digits.length === 10) international = `91${digits}`;
  else if (digits.length === 11 && digits.startsWith('0')) international = `91${digits.slice(1)}`;
  else if (digits.length === 12 && digits.startsWith('91')) international = digits;
  else return null;
  if (international.length < 8 || international.length > 15) return null;

  let display = `+${international}`;
  const mobile = /^91(\d{5})(\d{5})$/.exec(international);
  if (mobile) display = `+91 ${mobile[1]} ${mobile[2]}`;
  else if (international.startsWith('91')) display = `+91 ${international.slice(2)}`;

  return { dial: `+${international}`, digits: international, display };
}

const asHttpUrl = (value) => {
  try {
    const url = new URL(String(value ?? '').trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
};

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

  const siteUrl = asHttpUrl(env.SITE_URL)?.replace(/\/+$/, '') ?? null;

  const findImage = (names) => {
    const found = names.find((name) => existsSync(join(publicDir, 'images', name)));
    return found ? `/images/${found}` : null;
  };

  const highlights = toLines(env.SHOP_HIGHLIGHTS).map((line) => {
    const [title, ...rest] = line.split('|');
    return { title: title.trim(), text: rest.join('|').trim() };
  });

  const enquiry =
    whatsapp && phone ? 'on WhatsApp or by phone'
      : whatsapp ? 'on WhatsApp'
        : phone ? 'by phone'
          : '';

  return Object.freeze({
    name: String(env.SHOP_NAME ?? '').trim() || 'Battery Mart',
    description: String(env.SHOP_DESCRIPTION ?? '').trim(),
    phone,
    whatsapp,
    address: toLines(env.SHOP_ADDRESS),
    hours: toLines(env.SHOP_HOURS),
    directionsUrl,
    about: toLines(env.SHOP_ABOUT),
    highlights: highlights.filter((item) => item.title),
    siteUrl,
    showStock: String(env.SHOW_STOCK_STATUS ?? '').toLowerCase() === 'true',
    logo: findImage(['logo.svg', 'logo.png', 'logo.webp']),
    heroImage: findImage(['hero.webp', 'hero.jpg', 'hero.jpeg', 'hero.png']),
    enquiry, // "on WhatsApp or by phone" | "on WhatsApp" | "by phone" | ""
    warnings,
  });
}

export const shop = loadShop();

if (process.env.NODE_ENV !== 'test') {
  for (const warning of shop.warnings) console.warn(`[website] ${warning}`);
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
