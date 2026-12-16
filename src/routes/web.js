import express, { Router } from 'express';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asyncRoute } from '../lib/http.js';
import { categoriesByGroup, findGroup } from '../lib/home-groups.js';
import { getShop, whatsappUrl, telUrl, productEnquiryText, GENERAL_ENQUIRY_TEXT } from '../lib/shop.js';
import {
  formatPrice, safeImageUrl, buildUrl, toParagraphs, summarize, stockLabel,
  listingPrice, pricingRows, visibleSpecs, descriptionParagraphs,
} from '../lib/view-helpers.js';

const VIEWS_DIR = fileURLToPath(new URL('../../views/', import.meta.url));
const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url));

export const PAGE_SIZE = 12; // divisible by 2, 3 and 4 so every grid layout ends on a full row
const HOME_PRODUCT_COUNT = 8;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/; // same rule the admin pages use

/** Latest modification time of the CSS/JS files, used to refresh browser caches after a deploy. */
function assetVersion() {
  let latest = 0;
  for (const dir of ['css', 'js']) {
    try {
      for (const file of readdirSync(join(PUBLIC_DIR, dir))) {
        latest = Math.max(latest, statSync(join(PUBLIC_DIR, dir, file)).mtimeMs);
      }
    } catch {
      /* folder missing: version stays 0 */
    }
  }
  return Math.floor(latest).toString(36);
}

/** View engine and static files. Call once, before the page routes. */
export function configureWeb(app) {
  app.set('view engine', 'ejs');
  app.set('views', VIEWS_DIR);
  app.locals.assetVersion = assetVersion();
  app.use(express.static(PUBLIC_DIR, {
    index: false,
    maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0,
  }));
}

const PAGE_DEFAULTS = {
  title: '',
  description: '',
  activeNav: '',
  canonical: null,
  robots: null,
  ogImage: null,
  ogType: 'website',
  bodyClass: '',
};

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** Renders a view into the shared layout. `onError` receives any render failure. */
function sendPage(res, onError, view, locals = {}, status = 200) {
  const data = { ...PAGE_DEFAULTS, ...locals };
  res.render(view, data, (viewError, body) => {
    if (viewError) return onError(viewError);
    res.render('layouts/main', { ...data, body }, (layoutError, html) => {
      if (layoutError) return onError(layoutError);
      res.status(status).send(html);
    });
  });
}

const toCategoryList = (rows) =>
  rows.map((row) => ({ id: row.id, name: row.name, slug: row.slug, count: row._count?.products ?? 0 }));

// The cards only need the option prices (to show "From ₹X").
const CARD_VARIATIONS = { select: { pricePaise: true } };

const DETAIL_INCLUDE = {
  category: true,
  variations: { orderBy: { position: 'asc' } },
  features: { orderBy: { position: 'asc' } },
  specs: { orderBy: { position: 'asc' } },
};

const toProduct = (row) => ({ ...row, imageUrl: safeImageUrl(row.imageUrl) });

const categorySelect = {
  id: true,
  name: true,
  slug: true,
  _count: { select: { products: { where: { active: true } } } },
};

/**
 * @param db a Prisma client (or any object with the same category/product methods)
 */
export function createWebRouter(db) {
  const router = Router();

  // `shop` is read per request (see getShop), so edits to data/shop.json show up without a restart.
  const canonicalFor = (shop, path) => (shop.siteUrl ? `${shop.siteUrl}${path}` : null);
  const absoluteUrl = (shop, value) => {
    if (!value) return null;
    if (value.startsWith('/')) return shop.siteUrl ? `${shop.siteUrl}${value}` : null;
    return value;
  };

  // Helpers every view can use.
  router.use((req, res, next) => {
    const shop = getShop();
    Object.assign(res.locals, {
      shop,
      assetVersion: req.app.locals.assetVersion ?? '',
      formatPrice,
      listingPrice,
      buildUrl,
      toParagraphs,
      stockLabel,
      productEnquiryText,
      GENERAL_ENQUIRY_TEXT,
      whatsappUrl: (message) => whatsappUrl(shop, message),
      telHref: telUrl(shop),
    });
    next();
  });

  const notFound = (res, next) =>
    sendPage(res, next, '404', { title: 'Page not found', robots: 'noindex' }, 404);

  router.get('/favicon.ico', (req, res) => {
    res.status(204).end();
  });

  // Home
  router.get('/', asyncRoute(async (req, res, next) => {
    const { shop } = res.locals;
    const [categoryRows, productRows, total] = await Promise.all([
      db.category.findMany({ orderBy: { name: 'asc' }, select: categorySelect }),
      db.product.findMany({
        where: { active: true },
        include: { category: true, variations: CARD_VARIATIONS },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: HOME_PRODUCT_COUNT,
      }),
      db.product.count({ where: { active: true } }),
    ]);

    sendPage(res, next, 'home', {
      title: 'Battery catalogue',
      description:
        shop.description ||
        `Browse the ${shop.name} battery catalogue${shop.enquiry ? ` and ask about any product ${shop.enquiry}` : ''}.`,
      activeNav: 'home',
      canonical: canonicalFor(shop, '/'),
      groups: categoriesByGroup(toCategoryList(categoryRows))
        .map((group) => ({
          name: group.label,
          count: group.categories.reduce((sum, category) => sum + category.count, 0),
          href: buildUrl('/products', { group: group.key }),
        }))
        .filter((group) => group.count > 0),
      products: productRows.map(toProduct),
      total,
    });
  }));

  // Product list with simple filters: category, brand and search.
  router.get('/products', asyncRoute(async (req, res, next) => {
    const { shop } = res.locals;
    const category = SLUG.test(text(req.query.category, 80)) ? text(req.query.category, 80) : '';
    const brand = text(req.query.brand, 100);
    const q = text(req.query.q, 100);
    const requestedPage = Number.parseInt(req.query.page, 10);
    const page = Number.isFinite(requestedPage) ? Math.min(100000, Math.max(1, requestedPage)) : 1;

    const group = category ? null : findGroup(text(req.query.group, 40));

    // Categories are few (about 15), so they are read first: a group is the categories whose names match it.
    const categoryRows = await db.category.findMany({ orderBy: { name: 'asc' }, select: categorySelect });

    const where = { active: true };
    if (category) where.category = { slug: category };
    else if (group) {
      const members = categoriesByGroup(toCategoryList(categoryRows)).find((item) => item.key === group.key);
      where.category = { slug: { in: members.categories.map((item) => item.slug) } };
    }
    if (brand) where.brand = { equals: brand, mode: 'insensitive' };
    const terms = q.split(/\s+/).filter(Boolean).slice(0, 5);
    if (terms.length) {
      // Every word must match the name, brand or model/SKU.
      where.AND = terms.map((term) => ({
        OR: [
          { name: { contains: term, mode: 'insensitive' } },
          { brand: { contains: term, mode: 'insensitive' } },
          { sku: { contains: term, mode: 'insensitive' } },
          { category: { name: { contains: term, mode: 'insensitive' } } },
        ],
      }));
    }

    const [brandRows, total, productRows] = await Promise.all([
      db.product.findMany({
        where: { active: true },
        select: { brand: true },
        distinct: ['brand'],
        orderBy: { brand: 'asc' },
      }),
      db.product.count({ where }),
      db.product.findMany({
        where,
        include: { category: true, variations: CARD_VARIATIONS },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
      }),
    ]);

    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (page > totalPages) {
      return res.redirect(302, buildUrl('/products', { category, group: group?.key, brand, q, page: totalPages }));
    }

    // One entry per brand, ignoring capitalisation differences in the data.
    const seen = new Set();
    const brands = [];
    for (const { brand: name } of brandRows) {
      const clean = String(name ?? '').trim();
      const key = clean.toLowerCase();
      if (!clean || seen.has(key)) continue;
      seen.add(key);
      brands.push(clean);
    }

    const categories = toCategoryList(categoryRows);
    const selectedCategory = categories.find((item) => item.slug === category) ?? null;
    const hasFilters = Boolean(category || group || brand || q);
    const heading = selectedCategory ? selectedCategory.name : group ? group.heading : 'Products';

    sendPage(res, next, 'products', {
      title: page > 1 ? `${heading}, page ${page}` : heading,
      description: `Browse ${selectedCategory ? selectedCategory.name.toLowerCase() : group ? group.heading.toLowerCase() : 'batteries'} from ${shop.name}${shop.enquiry ? ` and ask about any product ${shop.enquiry}` : ''}.`,
      activeNav: 'products',
      robots: q || brand ? 'noindex,follow' : null,
      canonical: canonicalFor(shop, buildUrl('/products', { category, group: group?.key, page })),
      heading,
      categories: categories.filter((item) => item.count > 0),
      selectedCategory,
      brands,
      filters: { category, group: group?.key ?? '', brand, q },
      selectedGroup: group,
      hasFilters,
      products: productRows.map(toProduct),
      total,
      currentPage: page,
      totalPages,
      catalogueIsEmpty: total === 0 && !hasFilters,
    });
  }));

  // Product details, addressed by the product's unique slug.
  router.get('/products/:slug', asyncRoute(async (req, res, next) => {
    const { shop } = res.locals;
    const { slug } = req.params;
    const row = SLUG.test(slug) && slug.length <= 200
      ? await db.product.findFirst({ where: { slug, active: true }, include: DETAIL_INCLUDE })
      : null;
    if (!row) return notFound(res, next);

    const product = toProduct(row);
    const paragraphs = descriptionParagraphs(product);
    sendPage(res, next, 'product-details', {
      title: `${product.name} by ${product.brand}`,
      description:
        summarize(paragraphs.join(' ')) ||
        `${product.name} by ${product.brand}${shop.enquiry ? `. Ask about availability ${shop.enquiry}.` : '.'}`,
      activeNav: 'products',
      canonical: canonicalFor(shop, `/products/${product.slug}`),
      ogImage: absoluteUrl(shop, product.imageUrl),
      bodyClass: shop.whatsapp || shop.phone ? 'has-enquiry-bar' : '',
      product,
      descriptionParagraphs: paragraphs,
      pricingRows: pricingRows(product),
      specs: visibleSpecs(product),
    });
  }));

  // About
  router.get('/about', asyncRoute(async (req, res, next) => {
    const { shop } = res.locals;
    let catalogue = null;
    if (!shop.about.length) {
      // No approved shop introduction yet: describe only what the database actually holds.
      try {
        const [categoryRows, total] = await Promise.all([
          db.category.findMany({ orderBy: { name: 'asc' }, select: categorySelect }),
          db.product.count({ where: { active: true } }),
        ]);
        catalogue = { total, categories: toCategoryList(categoryRows).filter((item) => item.count > 0) };
      } catch (error) {
        console.error(error);
      }
    }
    sendPage(res, next, 'about', {
      title: 'About',
      description: summarize(shop.about[0]) || shop.description || `About ${shop.name}.`,
      activeNav: 'about',
      canonical: canonicalFor(shop, '/about'),
      catalogue,
    });
  }));

  // Contact
  router.get('/contact', (req, res, next) => {
    const { shop } = res.locals;
    sendPage(res, next, 'contact', {
      title: 'Contact',
      description: `Phone, WhatsApp, address and opening hours for ${shop.name}.`,
      activeNav: 'contact',
      canonical: canonicalFor(shop, '/contact'),
    });
  });

  // Unknown website URLs get the HTML 404. Other methods fall through to the plain 404 in app.js.
  router.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    return notFound(res, next);
  });

  // Website errors render a clean page. Details go to the server log only.
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err?.status >= 400 && err?.status < 500 ? err.status : 500;
    if (status === 500) console.error(err);
    const plain = () => res.status(status).type('text/plain').send(status === 500 ? 'Something went wrong.' : 'Page not found.');
    sendPage(res, plain, status === 500 ? 'error' : '404', { title: status === 500 ? 'Something went wrong' : 'Page not found', robots: 'noindex' }, status);
  });

  return router;
}
