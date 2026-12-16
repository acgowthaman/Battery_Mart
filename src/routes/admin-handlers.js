import {
  COOKIE_NAME, RECOVERY_WARNING_AT, clearedSessionCookie, createAdminAuth, parseCookies, sessionCookie,
} from '../lib/admin-auth.js';
import { createAdminLog, diffFields } from '../lib/admin-log.js';
import {
  SLUG, UUID, headlinePaise, paiseToRupees, rupeesToPaise, slugCandidate, slugify, validateCategoryForm, validateProductForm,
  validateVariationPrices,
} from '../lib/product-schema.js';
import { dataDir, listBackups, readShopFile, restoreBackup, saveShop } from '../lib/shop-store.js';
import { getShop } from '../lib/shop.js';
import { buildUrl, formatPrice } from '../lib/view-helpers.js';

/**
 * The /admin/* page handlers (no web framework needed here). Everything the handlers need (database, sign-in, audit log, shop files)
 * is passed in, so tests can run them without a database or a web server.
 *
 * One process only: see src/lib/admin-auth.js.
 */

export const PAGE_SIZE = 25;
const SHOP_SAVED_FIELDS = ['name', 'description', 'phone', 'whatsapp', 'address', 'hours', 'directionsUrl', 'about', 'highlights', 'showStock'];
const PRODUCT_AUDIT_FIELDS = [
  'name', 'brand', 'sku', 'categoryId', 'pricePaise', 'description', 'imageUrl', 'active', 'stock',
  'capacityLabel', 'warrantyText', 'warrantyMonths',
];
// Everything shown read-only on the product form, in the order the form lists it.
const CHILD_ROWS = { orderBy: { position: 'asc' } };
const PRODUCT_WITH_DETAILS = { variations: CHILD_ROWS, features: CHILD_ROWS, specs: CHILD_ROWS, labels: CHILD_ROWS };
const HIGHLIGHT_ROWS = 6;

/** The first text value of a form field (a repeated field arrives as an array). */
const str = (value) => (Array.isArray(value) ? str(value[0]) : typeof value === 'string' ? value : '');
const list = (value) => (Array.isArray(value) ? value.map(str) : value === undefined ? [] : [str(value)]);

const isUniqueError = (error, field) =>
  error?.code === 'P2002' && (field ? String(error.meta?.target ?? '').toLowerCase().includes(field) || !error.meta?.target : true);

export function createAdminHandlers({
  db,
  env = process.env,
  dir = dataDir(env),
  auth = createAdminAuth({ env, dir }),
  audit = createAdminLog({ dir }),
  log = console,
  requireHttps = env.NODE_ENV === 'production',
} = {}) {
  const currentShop = () => getShop({ dir, env });

  // ---------- rendering ----------

  /** Renders admin/<view> inside admin/layout. */
  function page(req, res, next, view, locals = {}, status = 200) {
    const shop = currentShop();
    const data = {
      title: '',
      nav: '',
      notice: null,
      error: null,
      shopName: shop.name,
      assetVersion: res.app?.locals?.assetVersion ?? '',
      signedIn: Boolean(req.admin),
      csrfToken: auth.csrfToken(req.admin?.sid ?? null),
      formatPrice,
      buildUrl,
      ...locals,
    };
    res.status(status);
    res.render(`admin/${view}`, data, (viewError, body) => {
      if (viewError) return next(viewError);
      res.render('admin/layout', { ...data, body }, (layoutError, html) => {
        if (layoutError) return next(layoutError);
        res.send(html);
      });
    });
  }

  const message = (req, res, next, status, title, text, actions = []) =>
    page(req, res, next, 'message', { title, text, actions }, status);

  const unavailable = (req, res, next, error) => {
    log.error('[admin] Database problem:', error?.message ?? error);
    page(req, res, next, 'unavailable', { title: 'Database unavailable' }, 503);
  };

  const expired = (req, res, next) =>
    message(req, res, next, 403, 'This page has expired', 'For safety the form could not be saved. Go back, reload the page and try again.', [
      { href: '/admin', label: 'Back to the dashboard' },
    ]);

  // ---------- guards ----------

  const headers = (req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-store');
    next();
  };

  const sessionOf = (req) => auth.readSession(parseCookies(req.headers?.cookie)[COOKIE_NAME]);

  const requireSession = (req, res, next) => {
    const session = sessionOf(req);
    if (!session) return res.redirect(303, '/admin/login');
    req.admin = session;
    return next();
  };

  const csrfOk = (req) => auth.verifyCsrf(str(req.body?._csrf), req.admin?.sid ?? null);

  // ---------- sign in and out ----------

  const loginForm = (req, res, next) => {
    if (sessionOf(req)) return res.redirect(303, '/admin');
    return page(req, res, next, 'login', { title: 'Sign in' });
  };

  async function login(req, res, next) {
    const show = (status, error) => page(req, res, next, 'login', { title: 'Sign in', error }, status);
    if (requireHttps && !req.secure) {
      return show(400, 'Signing in needs a secure connection. Open this page with https:// and try again.');
    }
    if (!auth.verifyCsrf(str(req.body?._csrf), null)) return show(400, 'The page expired. Please try again.');

    const result = await auth.login({
      password: str(req.body?.password),
      code: str(req.body?.code),
      visitor: req.ip ?? 'unknown',
    });
    if (result.ok) {
      audit.record('login.success', { visitor: req.ip, recoveryCode: result.usedRecoveryCode });
      res.append('Set-Cookie', sessionCookie(result.session.token, { maxAgeSeconds: result.session.maxAgeSeconds, secure: Boolean(req.secure) }));
      return res.redirect(303, result.usedRecoveryCode ? '/admin?recovery=used' : '/admin');
    }
    audit.record(result.locked ? 'login.blocked' : 'login.failure', { visitor: req.ip });
    if (result.locked) {
      const minutes = Math.max(1, Math.ceil(result.retryMs / 60_000));
      return show(429, `Too many failed attempts. Try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`);
    }
    return show(401, 'Incorrect password or code.');
  }

  function logout(req, res, next) {
    if (!csrfOk(req)) return expired(req, res, next);
    audit.record('logout', { visitor: req.ip });
    res.append('Set-Cookie', clearedSessionCookie({ secure: Boolean(req.secure) }));
    return res.redirect(303, '/admin/login');
  }

  // ---------- dashboard ----------

  async function dashboard(req, res, next) {
    const shop = currentShop();
    let counts = null;
    try {
      const [shown, hidden, needsPrice] = await Promise.all([
        db.product.count({ where: { active: true } }),
        db.product.count({ where: { active: false } }),
        db.product.count({ where: { pricePaise: 0 } }),
        db.product.count({ where: { reviewedAt: null } }),
      ]);
      counts = { shown, hidden, needsPrice };
    } catch (error) {
      log.error('[admin] Dashboard counts unavailable:', error?.message ?? error);
    }
    const recoveryLeft = auth.recoveryCodesLeft();
    return page(req, res, next, 'dashboard', {
      title: 'Dashboard',
      nav: 'dashboard',
      shop,
      counts,
      recoveryLeft,
      recoveryLow: recoveryLeft <= RECOVERY_WARNING_AT,
      notice: req.query?.recovery === 'used' ? 'You signed in with a recovery code. Each one works only once.' : null,
    });
  }

  // ---------- shop information ----------

  const padHighlights = (items) => {
    const rows = items.map((item) => ({ title: item.title ?? '', text: item.text ?? '' }));
    while (rows.length < HIGHLIGHT_ROWS) rows.push({ title: '', text: '' });
    return rows.slice(0, Math.max(HIGHLIGHT_ROWS, rows.length));
  };

  const shopValues = (shop) => ({
    name: shop.name,
    description: shop.description,
    phone: shop.phone?.display ?? '',
    whatsapp: shop.whatsapp?.display ?? '',
    address: shop.address.join('\n'),
    hours: shop.hours.join('\n'),
    directionsUrl: shop.directionsUrl ?? '',
    about: shop.about.join('\n\n'),
    highlights: padHighlights(shop.highlights),
    showStock: shop.showStock,
  });

  const storedForm = (shop) => ({
    name: shop.name,
    description: shop.description,
    phone: shop.phone?.dial ?? '',
    whatsapp: shop.whatsapp?.dial ?? '',
    address: shop.address,
    hours: shop.hours,
    directionsUrl: shop.directionsUrl ?? '',
    about: shop.about,
    highlights: shop.highlights.map(({ title, text }) => ({ title, text })),
    showStock: shop.showStock,
  });

  const formatBackup = (name) => {
    const match = /^shop-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(name);
    if (!match) return name;
    const date = new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${match[7]}Z`);
    try {
      return date.toLocaleString('en-IN', { timeZone: env.ADMIN_TIMEZONE || 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    } catch {
      return date.toISOString();
    }
  };

  async function shopPage(req, res, next, { values, errors = {}, status = 200, error = null, notice = null }) {
    const shop = currentShop();
    const file = readShopFile(dir);
    let zeroStock = null;
    if (shop.showStock) {
      try {
        zeroStock = await db.product.count({ where: { stock: 0, active: true } });
      } catch { /* the page works without the database */ }
    }
    return page(req, res, next, 'shop', {
      title: 'Shop information',
      nav: 'shop',
      shop,
      values: values ?? shopValues(shop),
      errors,
      error,
      notice,
      fromEnv: shop.source === 'env',
      fileDamaged: file.status === 'invalid' ? file.reason : null,
      zeroStock,
      backups: listBackups(dir).map((name) => ({ name, label: formatBackup(name) })),
    }, status);
  }

  async function shopForm(req, res, next) {
    const notice = req.query?.saved === '1' ? 'Saved. The website now shows these details.'
      : req.query?.restored === '1' ? 'Restored. The website now shows the restored details.' : null;
    return shopPage(req, res, next, { notice });
  }

  async function shopSave(req, res, next) {
    if (!csrfOk(req)) return expired(req, res, next);
    const body = req.body ?? {};
    const titles = list(body.hTitle);
    const texts = list(body.hText);
    const input = {
      name: str(body.name),
      description: str(body.description),
      phone: str(body.phone),
      whatsapp: str(body.whatsapp),
      address: str(body.address),
      hours: str(body.hours),
      directionsUrl: str(body.directionsUrl),
      about: str(body.about),
      highlights: Array.from({ length: Math.max(titles.length, texts.length, HIGHLIGHT_ROWS) }, (_, i) => ({ title: titles[i] ?? '', text: texts[i] ?? '' })).slice(0, 12),
      showStock: str(body.showStock),
    };
    const before = storedForm(currentShop());
    const result = await saveShop(input, { dir });
    if (!result.ok) {
      return shopPage(req, res, next, {
        values: { ...input, highlights: padHighlights(input.highlights), showStock: ['on', 'true', '1'].includes(input.showStock) },
        errors: result.errors,
        error: 'Nothing was saved. Please fix the marked fields.',
        status: 422,
      });
    }
    audit.record('shop.update', { changes: diffFields(before, result.data, SHOP_SAVED_FIELDS) });
    return res.redirect(303, '/admin/shop?saved=1');
  }

  async function shopRestore(req, res, next) {
    if (!csrfOk(req)) return expired(req, res, next);
    const name = str(req.body?.backup);
    const before = storedForm(currentShop());
    const result = await restoreBackup(name, { dir });
    if (!result.ok) {
      return shopPage(req, res, next, { error: result.errors?.backup ?? 'That backup could not be restored.', status: 422 });
    }
    audit.record('shop.restore', { backup: name, changes: diffFields(before, result.data, SHOP_SAVED_FIELDS) });
    return res.redirect(303, '/admin/shop?restored=1');
  }

  // ---------- products ----------

  const listQuery = (query = {}) => {
    const category = str(query.category).slice(0, 80);
    const requestedPage = Number.parseInt(str(query.page), 10);
    return {
      q: str(query.q).trim().slice(0, 100),
      status: ['shown', 'hidden'].includes(str(query.status)) ? str(query.status) : '',
      filter: ['needs-price', 'not-reviewed'].includes(str(query.filter)) ? str(query.filter) : '',
      category: SLUG.test(category) ? category : '',
      brand: str(query.brand).trim().slice(0, 100),
      page: Number.isFinite(requestedPage) ? Math.min(100000, Math.max(1, requestedPage)) : 1,
    };
  };

  async function productList(req, res, next) {
    const filters = listQuery(req.query);
    const where = {};
    if (filters.status === 'shown') where.active = true;
    if (filters.status === 'hidden') where.active = false;
    if (filters.filter === 'needs-price') where.pricePaise = 0;
    if (filters.filter === 'not-reviewed') where.reviewedAt = null;
    if (filters.category) where.category = { slug: filters.category };
    if (filters.brand) where.brand = { equals: filters.brand, mode: 'insensitive' };
    const terms = filters.q.split(/\s+/).filter(Boolean).slice(0, 5);
    if (terms.length) {
      where.AND = terms.map((term) => ({
        OR: [
          { name: { contains: term, mode: 'insensitive' } },
          { brand: { contains: term, mode: 'insensitive' } },
          { sku: { contains: term, mode: 'insensitive' } },
        ],
      }));
    }

    try {
      const [rows, total, needsPrice, notReviewed, hidden, shown, categories, brandRows] = await Promise.all([
        db.product.findMany({
          where,
          include: { category: true },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          skip: (filters.page - 1) * PAGE_SIZE,
          take: PAGE_SIZE,
        }),
        db.product.count({ where }),
        db.product.count({ where: { pricePaise: 0 } }),
        db.product.count({ where: { reviewedAt: null } }),
        db.product.count({ where: { active: false } }),
        db.product.count({ where: { active: true } }),
        db.category.findMany({ orderBy: { name: 'asc' } }),
        db.product.findMany({ select: { brand: true }, distinct: ['brand'], orderBy: { brand: 'asc' } }),
      ]);

      const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      if (filters.page > totalPages) return res.redirect(302, buildUrl('/admin/products', { ...filters, page: totalPages }));

      const seen = new Set();
      const brands = [];
      for (const { brand } of brandRows) {
        const clean = String(brand ?? '').trim();
        if (clean && !seen.has(clean.toLowerCase())) { seen.add(clean.toLowerCase()); brands.push(clean); }
      }

      let notice = null;
      const saved = str(req.query?.saved);
      if (SLUG.test(saved)) {
        const product = await db.product.findFirst({ where: { slug: saved } });
        if (product) notice = { text: `Saved "${product.name}".`, slug: product.active ? product.slug : null };
      }
      const bulk = str(req.query?.bulk);
      const bulkCount = Number.parseInt(str(req.query?.n), 10);
      if (['shown', 'hidden'].includes(bulk) && bulkCount > 0) {
        notice = { text: `${bulkCount} product${bulkCount === 1 ? '' : 's'} ${bulk === 'shown' ? 'now shown on' : 'hidden from'} the website.`, slug: null };
      }

      return page(req, res, next, 'products', {
        title: 'Products',
        nav: 'products',
        filters,
        products: rows.map((row) => ({
          id: row.id, name: row.name, brand: row.brand, sku: row.sku, active: row.active,
          category: row.category?.name ?? '', price: formatPrice(row.pricePaise), reviewed: Boolean(row.reviewedAt),
        })),
        total,
        totalPages,
        counts: { needsPrice, notReviewed, hidden, shown },
        categories: categories.map((item) => ({ slug: item.slug, name: item.name })),
        brands,
        pageSize: PAGE_SIZE,
        noticeInfo: notice,
        hasFilters: Boolean(filters.q || filters.status || filters.filter || filters.category || filters.brand),
      });
    } catch (error) {
      return unavailable(req, res, next, error);
    }
  }

  const emptyProduct = {
    name: '', brand: '', sku: '', categoryId: '', price: '', description: '', imageUrl: '', active: true, stock: '',
    capacityLabel: '', warrantyText: '', warrantyMonths: '', variationPrices: {},
  };

  const productValues = (row) => ({
    name: row.name, brand: row.brand, sku: row.sku, categoryId: row.categoryId,
    price: paiseToRupees(row.pricePaise), description: row.description ?? '', imageUrl: row.imageUrl ?? '',
    active: row.active, stock: String(row.stock ?? 0),
    capacityLabel: row.capacityLabel ?? '', warrantyText: row.warrantyText ?? '',
    warrantyMonths: row.warrantyMonths == null ? '' : String(row.warrantyMonths),
    variationPrices: Object.fromEntries((row.variations ?? []).map((v) => [v.id, paiseToRupees(v.pricePaise)])),
  });

  const submittedValues = (body) => ({
    name: str(body.name), brand: str(body.brand), sku: str(body.sku), categoryId: str(body.categoryId),
    price: str(body.price), description: str(body.description), imageUrl: str(body.imageUrl),
    active: ['on', 'true', '1', 'yes'].includes(str(body.active).toLowerCase()), stock: str(body.stock),
    capacityLabel: str(body.capacityLabel), warrantyText: str(body.warrantyText), warrantyMonths: str(body.warrantyMonths),
    variationPrices: Object.fromEntries(
      Object.keys(body).filter((key) => key.startsWith('vprice_')).map((key) => [key.slice('vprice_'.length), str(body[key])]),
    ),
  });

  /** What the edit form needs to know about a stored product. */
  const productSummary = (row) => ({
    id: row.id, name: row.name, slug: row.slug, active: row.active, reviewedAt: row.reviewedAt ?? null,
    variations: (row.variations ?? []).map((v) => ({ id: v.id, label: v.label, pricePaise: v.pricePaise ?? null })),
    imported: { features: row.features ?? [], specs: row.specs ?? [], labels: row.labels ?? [] },
  });

  async function productFormData() {
    const [categories, brandRows] = await Promise.all([
      db.category.findMany({ orderBy: { name: 'asc' } }),
      db.product.findMany({ select: { brand: true }, distinct: ['brand'], orderBy: { brand: 'asc' } }),
    ]);
    const seen = new Set();
    const brands = [];
    for (const { brand } of brandRows) {
      const clean = String(brand ?? '').trim();
      if (clean && !seen.has(clean.toLowerCase())) { seen.add(clean.toLowerCase()); brands.push(clean); }
    }
    return { categories: categories.map((item) => ({ id: item.id, name: item.name })), brands };
  }

  const pricePreview = (value) => {
    const parsed = rupeesToPaise(value);
    return parsed.ok && parsed.paise > 0 ? formatPrice(parsed.paise) : '';
  };

  async function renderProductForm(req, res, next, { product = null, values, errors = {}, error = null, status = 200, offline = false }) {
    const shop = currentShop();
    let data;
    if (offline) {
      // The database just failed during a save: show the form again from what was typed, so nothing is lost.
      data = {
        categories: values.categoryId ? [{ id: values.categoryId, name: 'Your selected category' }] : [],
        brands: [],
      };
    } else {
      try {
        data = await productFormData();
      } catch (dbError) {
        return unavailable(req, res, next, dbError);
      }
    }
    return page(req, res, next, 'product-form', {
      title: product ? `Edit ${product.name}` : 'New product',
      nav: 'products',
      mode: product ? 'edit' : 'new',
      product,
      values,
      errors,
      error,
      showStock: shop.showStock,
      pricePreview: pricePreview(values.price),
      ...data,
    }, status);
  }

  const productNew = (req, res, next) => renderProductForm(req, res, next, { values: { ...emptyProduct } });

  const loadProduct = async (id) => (UUID.test(id) ? db.product.findUnique({ where: { id }, include: PRODUCT_WITH_DETAILS }) : null);

  async function productEdit(req, res, next) {
    let product;
    try {
      product = await loadProduct(req.params.id);
    } catch (error) {
      return unavailable(req, res, next, error);
    }
    if (!product) {
      return message(req, res, next, 404, 'Product not found', 'This product does not exist. It may have been removed.', [{ href: '/admin/products', label: 'Back to products' }]);
    }
    return renderProductForm(req, res, next, {
      product: productSummary(product),
      values: productValues(product),
    });
  }

  /** Looks for another product using the same model/SKU (ignoring capital letters). */
  async function skuTaken(sku, exceptId) {
    const rows = await db.product.findMany({ where: { sku: { equals: sku, mode: 'insensitive' } }, take: 3 });
    return rows.find((row) => row.id !== exceptId) ?? null;
  }

  async function productCreate(req, res, next) {
    if (!csrfOk(req)) return expired(req, res, next);
    const shop = currentShop();
    const values = submittedValues(req.body ?? {});
    const form = (extra) => renderProductForm(req, res, next, { values, ...extra });

    const checked = validateProductForm(req.body, { showStock: shop.showStock });
    if (!checked.ok) return form({ errors: checked.errors, error: 'Nothing was saved. Please fix the marked fields.', status: 422 });

    try {
      const category = await db.category.findUnique({ where: { id: checked.value.categoryId } });
      if (!category) return form({ errors: { categoryId: 'That category no longer exists. Choose another.' }, error: 'Nothing was saved. Please fix the marked fields.', status: 422 });
      const clash = await skuTaken(checked.value.sku);
      if (clash) return form({ errors: { sku: `Another product ("${clash.name}") already uses this model/SKU.` }, error: 'Nothing was saved. Please fix the marked fields.', status: 422 });

      const base = slugify(checked.value.name, 'product');
      for (let attempt = 1; attempt <= 25; attempt += 1) {
        const slug = slugCandidate(base, attempt);
        if (await db.product.findFirst({ where: { slug } })) continue;
        try {
          const created = await db.product.create({ data: { ...checked.value, slug, reviewedAt: new Date() } });
          audit.record('product.create', { sku: created.sku, name: created.name, slug, pricePaise: created.pricePaise, active: created.active });
          return res.redirect(303, `/admin/products?saved=${slug}`);
        } catch (error) {
          if (isUniqueError(error, 'sku')) {
            return form({ errors: { sku: 'Another product already uses this model/SKU.' }, error: 'Nothing was saved. Please fix the marked fields.', status: 422 });
          }
          if (!isUniqueError(error, 'slug')) throw error; // slug taken in the meantime: try the next one
        }
      }
      return form({ error: 'Could not create a page address for this name. Change the name a little and try again.', status: 422 });
    } catch (error) {
      log.error('[admin] Could not save the product:', error?.message ?? error);
      return form({ error: 'The database is unavailable, so nothing was saved. Try again shortly. Your entries are still in the form.', status: 503, offline: true });
    }
  }

  async function productUpdate(req, res, next) {
    if (!csrfOk(req)) return expired(req, res, next);
    const shop = currentShop();
    let existing;
    try {
      existing = await loadProduct(req.params.id);
    } catch (error) {
      return unavailable(req, res, next, error);
    }
    if (!existing) {
      return message(req, res, next, 404, 'Product not found', 'This product does not exist. It may have been removed.', [{ href: '/admin/products', label: 'Back to products' }]);
    }
    const values = submittedValues(req.body ?? {});
    const product = productSummary(existing);
    const form = (extra) => renderProductForm(req, res, next, { product, values, ...extra });

    const checked = validateProductForm(req.body, { showStock: shop.showStock });
    const options = validateVariationPrices(existing.variations, req.body);
    if (!checked.ok || !options.ok) {
      return form({ errors: { ...(checked.errors ?? {}), ...options.errors }, error: 'Nothing was saved. Please fix the marked fields.', status: 422 });
    }

    try {
      const category = await db.category.findUnique({ where: { id: checked.value.categoryId } });
      if (!category) return form({ errors: { categoryId: 'That category no longer exists. Choose another.' }, error: 'Nothing was saved. Please fix the marked fields.', status: 422 });
      const clash = await skuTaken(checked.value.sku, existing.id);
      if (clash) return form({ errors: { sku: `Another product ("${clash.name}") already uses this model/SKU.` }, error: 'Nothing was saved. Please fix the marked fields.', status: 422 });

      // Saving marks the product as reviewed, which protects it from catalogue re-imports.
      const data = { ...checked.value, reviewedAt: new Date() };
      if (options.updates.length) {
        // With options on the form, the shown price is the lowest option price (the single price field is not used).
        const merged = existing.variations.map((v) => options.updates.find((item) => item.id === v.id) ?? v);
        data.pricePaise = headlinePaise(merged.map((v) => ({ pricePaise: v.to !== undefined ? v.to : v.pricePaise })));
      } else if (existing.variations.length) {
        delete data.pricePaise; // options exist but the form did not send them: never replace their price with a blank
      }
      const optionChanges = options.updates.filter((item) => item.from !== item.to);

      let updated;
      try {
        // One transaction: the product and its changed options are saved together or not at all.
        [updated] = await db.$transaction([
          db.product.update({ where: { id: existing.id }, data }), // the slug is never changed
          ...optionChanges.map((item) => db.productVariation.update({ where: { id: item.id }, data: { pricePaise: item.to } })),
        ]);
      } catch (error) {
        if (isUniqueError(error, 'sku')) {
          return form({ errors: { sku: 'Another product already uses this model/SKU.' }, error: 'Nothing was saved. Please fix the marked fields.', status: 422 });
        }
        throw error;
      }
      const changes = diffFields(existing, updated, PRODUCT_AUDIT_FIELDS);
      const optionLog = optionChanges.map(({ label, from, to }) => ({ label, from, to }));
      if (Object.keys(changes).length || optionLog.length) {
        audit.record('product.update', { sku: updated.sku, slug: updated.slug, changes, ...(optionLog.length ? { options: optionLog } : {}) });
      }
      return res.redirect(303, `/admin/products?saved=${existing.slug}`);
    } catch (error) {
      log.error('[admin] Could not save the product:', error?.message ?? error);
      return form({ error: 'The database is unavailable, so nothing was saved. Try again shortly. Your entries are still in the form.', status: 503, offline: true });
    }
  }

  async function productBulk(req, res, next) {
    if (!csrfOk(req)) return expired(req, res, next);
    const action = str(req.body?.action);
    const ids = [...new Set(list(req.body?.ids).filter((id) => UUID.test(id)))].slice(0, 100);
    const back = (extra = {}) => buildUrl('/admin/products', { ...listQuery(req.query), ...extra });
    if (!['show', 'hide'].includes(action) || !ids.length) return res.redirect(303, back());
    try {
      const active = action === 'show';
      const rows = await db.product.findMany({ where: { id: { in: ids } }, select: { id: true, sku: true, active: true } });
      const result = await db.product.updateMany({ where: { id: { in: ids } }, data: { active } });
      audit.record('product.bulk', { action, count: result.count, skus: rows.filter((row) => row.active !== active).map((row) => row.sku) });
      return res.redirect(303, back({ bulk: active ? 'shown' : 'hidden', n: result.count }));
    } catch (error) {
      return unavailable(req, res, next, error);
    }
  }

  // ---------- categories ----------

  async function categoryPage(req, res, next, { values = { name: '' }, errors = {}, error = null, status = 200, offline = false }) {
    let categories = [];
    if (!offline) {
      try {
        categories = await db.category.findMany({
          orderBy: { name: 'asc' },
          select: { id: true, name: true, slug: true, _count: { select: { products: true } } },
        });
      } catch (dbError) {
        return unavailable(req, res, next, dbError);
      }
    }
    return page(req, res, next, 'category', {
      title: 'Add category',
      nav: 'category',
      values,
      errors,
      error,
      categories: categories.map((item) => ({ id: item.id, name: item.name, slug: item.slug, count: item._count?.products ?? 0 })),
      notice: req.query?.added === '1'
        ? 'Category added. You can now choose it when adding a product.'
        : req.query?.renamed === '1' ? 'Category renamed.' : null,
    }, status);
  }

  const categoryForm = (req, res, next) => categoryPage(req, res, next, {});

  async function categoryCreate(req, res, next) {
    if (!csrfOk(req)) return expired(req, res, next);
    const values = { name: str(req.body?.name) };
    const checked = validateCategoryForm(values);
    if (!checked.ok) return categoryPage(req, res, next, { values, errors: checked.errors, error: 'Nothing was saved.', status: 422 });
    const clash = (errors) => categoryPage(req, res, next, { values, errors, error: 'Nothing was saved.', status: 422 });
    try {
      if (await db.category.findFirst({ where: { name: { equals: checked.value.name, mode: 'insensitive' } } })) {
        return clash({ name: 'A category with this name already exists.' });
      }
      if (await db.category.findFirst({ where: { slug: checked.value.slug } })) {
        return clash({ name: 'A category with a very similar name already exists. Use a different name.' });
      }
      try {
        await db.category.create({ data: checked.value });
      } catch (error) {
        if (isUniqueError(error)) return clash({ name: 'A category with this name already exists.' });
        throw error;
      }
      audit.record('category.create', checked.value);
      return res.redirect(303, '/admin/categories/new?added=1');
    } catch (error) {
      log.error('[admin] Could not save the category:', error?.message ?? error);
      return categoryPage(req, res, next, { values, error: 'The database is unavailable, so nothing was saved. Try again shortly.', status: 503, offline: true });
    }
  }

  const loadCategory = async (id) => (UUID.test(id) ? db.category.findUnique({ where: { id } }) : null);
  const categoryMissing = (req, res, next) =>
    message(req, res, next, 404, 'Category not found', 'This category does not exist.', [{ href: '/admin/categories/new', label: 'Back to categories' }]);

  async function categoryEditPage(req, res, next, category, { values, errors = {}, error = null, status = 200 }) {
    return page(req, res, next, 'category-edit', {
      title: `Rename ${category.name}`, nav: 'category', category, values, errors, error,
    }, status);
  }

  async function categoryEdit(req, res, next) {
    let category;
    try {
      category = await loadCategory(req.params.id);
    } catch (error) {
      return unavailable(req, res, next, error);
    }
    if (!category) return categoryMissing(req, res, next);
    return categoryEditPage(req, res, next, category, { values: { name: category.name } });
  }

  async function categoryRename(req, res, next) {
    if (!csrfOk(req)) return expired(req, res, next);
    let category;
    try {
      category = await loadCategory(req.params.id);
    } catch (error) {
      return unavailable(req, res, next, error);
    }
    if (!category) return categoryMissing(req, res, next);

    const previousName = category.name;
    const values = { name: str(req.body?.name) };
    const fail = (errors, status = 422) => categoryEditPage(req, res, next, category, { values, errors, error: 'Nothing was saved.', status });
    const checked = validateCategoryForm(values);
    if (!checked.ok) return fail(checked.errors);
    if (checked.value.name === category.name) return res.redirect(303, '/admin/categories/new?renamed=1');

    try {
      const all = await db.category.findMany({ orderBy: { name: 'asc' } });
      if (all.some((item) => item.id !== category.id && item.name.toLowerCase() === checked.value.name.toLowerCase())) {
        return fail({ name: 'A category with this name already exists.' });
      }
      try {
        await db.category.update({ where: { id: category.id }, data: { name: checked.value.name } }); // the page address (slug) stays the same
      } catch (error) {
        if (isUniqueError(error)) return fail({ name: 'A category with this name already exists.' });
        throw error;
      }
      audit.record('category.update', { slug: category.slug, changes: { name: { from: previousName, to: checked.value.name } } });
      return res.redirect(303, '/admin/categories/new?renamed=1');
    } catch (error) {
      log.error('[admin] Could not rename the category:', error?.message ?? error);
      return categoryEditPage(req, res, next, category, { values, error: 'The database is unavailable, so nothing was saved. Try again shortly.', status: 503 });
    }
  }

  // ---------- errors ----------

  // eslint-disable-next-line no-unused-vars
  const errorPage = (error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error?.status >= 400 && error?.status < 500 ? error.status : 500;
    if (status === 500) log.error('[admin]', error);
    return message(req, res, (renderError) => {
      log.error('[admin] Could not show the error page:', renderError?.message);
      res.status(status).type('text/plain').send('Something went wrong.');
    }, status, status === 500 ? 'Something went wrong' : 'Request refused',
    status === 500 ? 'The error was logged. Try again, and if it keeps happening check the server log.' : 'The request could not be understood or was too large.',
    [{ href: '/admin', label: 'Back to the dashboard' }]);
  };

  return {
    enabled: auth.enabled,
    auth,
    audit,
    headers,
    requireSession,
    loginForm,
    login,
    logout,
    dashboard,
    shopForm,
    shopSave,
    shopRestore,
    productList,
    productNew,
    productCreate,
    productEdit,
    productUpdate,
    productBulk,
    categoryForm,
    categoryCreate,
    categoryEdit,
    categoryRename,
    errorPage,
  };
}
