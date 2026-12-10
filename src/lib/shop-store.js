import {
  closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync,
  readFileSync, renameSync, statSync, unlinkSync, writeSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePhone } from './phone.js';

/**
 * Reads, validates, writes, backs up and restores data/shop.json.
 *
 * Reading never throws: a missing, empty or invalid file is reported as a status so the
 * website can fall back to the .env values. Writing is atomic (temporary file, then rename),
 * keeps the last 20 copies in data/backups/, and happens one save at a time.
 */

const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const FILE_VERSION = 1;
export const BACKUPS_TO_KEEP = 20;

/** Folder holding shop.json. SHOP_DATA_DIR may be absolute or relative to the working folder. */
export function dataDir(env = process.env) {
  return env.SHOP_DATA_DIR ? resolve(env.SHOP_DATA_DIR) : join(PROJECT_ROOT, 'data');
}

const filePath = (dir) => join(dir, 'shop.json');
const backupsDir = (dir) => join(dir, 'backups');

// ---------- validation ----------

const LIMITS = {
  name: 80,
  description: 160,
  line: 120,
  lines: 6,
  aboutParagraph: 1000,
  aboutParagraphs: 5,
  highlights: 6,
  highlightTitle: 80,
  highlightText: 300,
  url: 2000,
};

const asText = (value) => (typeof value === 'string' ? value : value == null ? '' : String(value));

/** A list of lines, given either as an array or as one text with a line per row. */
function toLines(value) {
  const items = Array.isArray(value) ? value : asText(value).split(/\r?\n/);
  return items.map((item) => asText(item).trim()).filter(Boolean);
}

/** Paragraphs, given either as an array or as one text separated by blank lines. */
function toParagraphs(value) {
  const items = Array.isArray(value) ? value : asText(value).split(/\r?\n\s*\r?\n/);
  return items.map((item) => asText(item).replace(/\s*\r?\n\s*/g, ' ').trim()).filter(Boolean);
}

function toBoolean(value) {
  if (typeof value === 'boolean') return value;
  return ['true', 'on', '1', 'yes'].includes(asText(value).toLowerCase());
}

function checkLines(errors, field, label, value) {
  const lines = toLines(value);
  if (lines.length > LIMITS.lines) errors[field] = `${label}: at most ${LIMITS.lines} lines.`;
  else if (lines.some((line) => line.length > LIMITS.line)) {
    errors[field] = `${label}: each line can have at most ${LIMITS.line} characters.`;
  }
  return lines;
}

/**
 * Checks and cleans shop details (from the admin form or from the file).
 * Returns { ok: true, value } with the data in stored form, or { ok: false, errors } where
 * errors maps a field name to a message. Never throws.
 */
export function validateShop(input) {
  const source = input && typeof input === 'object' ? input : {};
  const errors = {};

  const name = asText(source.name).trim();
  if (!name) errors.name = 'Shop name is required.';
  else if (name.length > LIMITS.name) errors.name = `Shop name can have at most ${LIMITS.name} characters.`;

  const description = asText(source.description).trim();
  if (description.length > LIMITS.description) {
    errors.description = `Description can have at most ${LIMITS.description} characters.`;
  }

  const phones = {};
  for (const [field, label] of [['phone', 'Phone number'], ['whatsapp', 'WhatsApp number']]) {
    const raw = asText(source[field]).trim();
    if (!raw) {
      phones[field] = '';
    } else {
      const parsed = normalizePhone(raw);
      if (!parsed) errors[field] = `${label} is not valid. Use a 10-digit number or one starting with +91.`;
      else phones[field] = parsed.dial;
    }
  }

  const address = checkLines(errors, 'address', 'Address', source.address);
  const hours = checkLines(errors, 'hours', 'Opening hours', source.hours);

  let directionsUrl = asText(source.directionsUrl).trim();
  if (directionsUrl) {
    let parsed = null;
    try { parsed = new URL(directionsUrl); } catch { /* reported below */ }
    if (!parsed || parsed.protocol !== 'https:' || directionsUrl.length > LIMITS.url) {
      errors.directionsUrl = 'Directions link must be a full link starting with https://';
    } else {
      directionsUrl = parsed.href;
    }
  }

  const about = toParagraphs(source.about);
  if (about.length > LIMITS.aboutParagraphs) errors.about = `About: at most ${LIMITS.aboutParagraphs} paragraphs.`;
  else if (about.some((paragraph) => paragraph.length > LIMITS.aboutParagraph)) {
    errors.about = `About: each paragraph can have at most ${LIMITS.aboutParagraph} characters.`;
  }

  const rawHighlights = Array.isArray(source.highlights) ? source.highlights : [];
  const highlights = [];
  for (const entry of rawHighlights) {
    const title = asText(entry?.title).trim();
    const text = asText(entry?.text).trim();
    if (!title && !text) continue; // an empty row is simply dropped
    if (!title) { errors.highlights = 'Each highlight with text needs a title.'; break; }
    if (title.length > LIMITS.highlightTitle || text.length > LIMITS.highlightText) {
      errors.highlights = `Highlights: titles up to ${LIMITS.highlightTitle} and text up to ${LIMITS.highlightText} characters.`;
      break;
    }
    highlights.push({ title, text });
  }
  if (!errors.highlights && highlights.length > LIMITS.highlights) {
    errors.highlights = `At most ${LIMITS.highlights} highlights.`;
  }

  if (Object.keys(errors).length) return { ok: false, errors };

  return {
    ok: true,
    value: {
      name,
      description,
      phone: phones.phone,
      whatsapp: phones.whatsapp,
      address,
      hours,
      directionsUrl,
      about,
      highlights,
      showStock: toBoolean(source.showStock),
    },
  };
}

// ---------- reading ----------

/**
 * Reads data/shop.json. Never throws.
 * Result: { status: 'missing' } | { status: 'invalid', reason, stamp } | { status: 'ok', data, stamp }
 * `stamp` identifies the exact file version (changes on every save) and is used for caching.
 */
export function readShopFile(dir = dataDir()) {
  const path = filePath(dir);
  let stat;
  try {
    stat = statSync(path);
  } catch (error) {
    if (error.code === 'ENOENT') return { status: 'missing' };
    return { status: 'invalid', reason: `cannot read shop.json (${error.code ?? error.message})`, stamp: `err:${error.code}` };
  }
  const stamp = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    return { status: 'invalid', reason: `cannot read shop.json (${error.code ?? error.message})`, stamp };
  }
  const parsed = parseShopText(text);
  return parsed.ok
    ? { status: 'ok', data: parsed.value, stamp }
    : { status: 'invalid', reason: parsed.reason, stamp };
}

/** Parses and validates the text of a shop.json file. */
export function parseShopText(text) {
  if (!String(text ?? '').trim()) return { ok: false, reason: 'shop.json is empty' };
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'shop.json is not valid JSON' };
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { ok: false, reason: 'shop.json is not an object' };
  if (json.version !== undefined && json.version !== FILE_VERSION) {
    return { ok: false, reason: `shop.json has an unsupported version (${json.version})` };
  }
  const checked = validateShop(json);
  if (!checked.ok) {
    return { ok: false, reason: `shop.json has invalid values (${Object.keys(checked.errors).join(', ')})` };
  }
  return { ok: true, value: { ...checked.value, updatedAt: asText(json.updatedAt) || null } };
}

// ---------- writing ----------

const pad = (n, width = 2) => String(n).padStart(width, '0');

function backupStamp(date) {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
    + `T${pad(date.getUTCHours())}-${pad(date.getUTCMinutes())}-${pad(date.getUTCSeconds())}-${pad(date.getUTCMilliseconds(), 3)}Z`;
}

const BACKUP_NAME = /^shop-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)(?:-(\d+))?\.json$/;

/** Backup file names, newest first. */
export function listBackups(dir = dataDir()) {
  let names;
  try {
    names = readdirSync(backupsDir(dir));
  } catch {
    return [];
  }
  return names
    .map((name) => ({ name, match: BACKUP_NAME.exec(name) }))
    .filter((item) => item.match)
    .sort((a, b) => {
      if (a.match[1] !== b.match[1]) return a.match[1] < b.match[1] ? 1 : -1;
      return Number(b.match[2] ?? 0) - Number(a.match[2] ?? 0);
    })
    .map((item) => item.name);
}

function writeBackup(dir, now) {
  const source = filePath(dir);
  if (!existsSync(source)) return null;
  const folder = backupsDir(dir);
  mkdirSync(folder, { recursive: true });
  const base = `shop-${backupStamp(now)}`;
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const name = attempt === 0 ? `${base}.json` : `${base}-${attempt}.json`;
    try {
      copyFileSync(source, join(folder, name), 1 /* COPYFILE_EXCL: never overwrite a backup */);
      return name;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  throw new Error('could not find a free backup name');
}

function pruneBackups(dir) {
  for (const name of listBackups(dir).slice(BACKUPS_TO_KEEP)) {
    try { unlinkSync(join(backupsDir(dir), name)); } catch { /* already gone */ }
  }
}

function writeAtomically(path, text) {
  const temp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const fd = openSync(temp, 'wx', 0o644);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } catch (error) {
    closeSync(fd);
    try { unlinkSync(temp); } catch { /* ignore */ }
    throw error;
  }
  closeSync(fd);
  try {
    renameSync(temp, path);
  } catch (error) {
    try { unlinkSync(temp); } catch { /* ignore */ }
    throw error;
  }
}

let queue = Promise.resolve();

function saveNow(input, { dir, now }) {
  const checked = validateShop(input);
  if (!checked.ok) return { ok: false, errors: checked.errors };

  const data = { version: FILE_VERSION, updatedAt: now.toISOString(), ...checked.value };
  mkdirSync(dir, { recursive: true });
  const backup = writeBackup(dir, now);
  writeAtomically(filePath(dir), `${JSON.stringify(data, null, 2)}\n`);
  pruneBackups(dir);
  return { ok: true, data, backup };
}

/**
 * Validates and saves shop details. Saves run one at a time, so two quick saves cannot
 * overwrite each other. The previous file is copied to data/backups/ first.
 * Resolves to { ok: true, data, backup } or { ok: false, errors }. Rejects only on disk errors.
 */
export function saveShop(input, { dir = dataDir(), now = new Date() } = {}) {
  const run = queue.then(() => saveNow(input, { dir, now }));
  queue = run.catch(() => {});
  return run;
}

/** Puts a backup back as the current shop.json (the current file is backed up first). */
export function restoreBackup(name, { dir = dataDir(), now = new Date() } = {}) {
  if (typeof name !== 'string' || !BACKUP_NAME.test(name)) {
    return Promise.resolve({ ok: false, errors: { backup: 'Unknown backup.' } });
  }
  const run = queue.then(() => {
    let text;
    try {
      text = readFileSync(join(backupsDir(dir), name), 'utf8');
    } catch {
      return { ok: false, errors: { backup: 'That backup could not be found.' } };
    }
    const parsed = parseShopText(text);
    if (!parsed.ok) return { ok: false, errors: { backup: `That backup cannot be used: ${parsed.reason}.` } };
    return saveNow(parsed.value, { dir, now });
  });
  queue = run.catch(() => {});
  return run;
}

// ---------- first-time creation from .env ----------

/** Shop details from the old SHOP_* settings, in the form the file stores. Invalid values are left empty. */
export function dataFromEnv(env = process.env) {
  const phone = normalizePhone(env.SHOP_PHONE);
  const whatsapp = normalizePhone(env.SHOP_WHATSAPP_NUMBER);
  const split = (value) => String(value ?? '').split(/\\n|\r?\n/).map((line) => line.trim()).filter(Boolean);
  let directionsUrl = '';
  try {
    const url = new URL(String(env.SHOP_DIRECTIONS_URL ?? '').trim());
    if (url.protocol === 'https:') directionsUrl = url.href;
  } catch { /* not a link */ }
  return {
    name: String(env.SHOP_NAME ?? '').trim() || 'Battery Mart',
    description: String(env.SHOP_DESCRIPTION ?? '').trim(),
    phone: phone?.dial ?? '',
    whatsapp: whatsapp?.dial ?? '',
    address: split(env.SHOP_ADDRESS),
    hours: split(env.SHOP_HOURS),
    directionsUrl,
    about: split(env.SHOP_ABOUT),
    highlights: split(env.SHOP_HIGHLIGHTS).map((line) => {
      const [title, ...rest] = line.split('|');
      return { title: title.trim(), text: rest.join('|').trim() };
    }),
    showStock: String(env.SHOW_STOCK_STATUS ?? '').toLowerCase() === 'true',
  };
}

/**
 * Creates data/shop.json from the SHOP_* settings when no file exists yet, so nothing is lost
 * when the file takes over. An existing file (even a broken one) is never touched.
 * Returns 'exists' | 'created' | 'failed'. Never throws.
 */
export async function ensureShopFile({ env = process.env, dir = dataDir(env), log = console } = {}) {
  try {
    if (existsSync(filePath(dir))) return 'exists';
    const result = await saveShop(dataFromEnv(env), { dir });
    if (!result.ok) {
      log.warn(`[website] Could not create shop.json from the SHOP_* settings (${Object.keys(result.errors).join(', ')}); the website keeps using the SHOP_* settings.`);
      return 'failed';
    }
    log.info?.('[website] Created data/shop.json from the SHOP_* settings. From now on, edit shop details in the admin page; the SHOP_* settings are ignored.');
    return 'created';
  } catch (error) {
    log.warn(`[website] Could not create shop.json: ${error.message}. The website keeps using the SHOP_* settings.`);
    return 'failed';
  }
}
