/**
 * A tiny in-memory stand-in for the Prisma calls the website and admin pages make.
 * It exists so the page tests run without PostgreSQL. It supports only the query shapes used
 * in src/routes/web.js and src/routes/admin-pages.js: equality, `in`, equals/contains
 * (optionally case-insensitive), AND/OR, category slug, distinct, select, include,
 * ordering, skip and take, plus create/update/updateMany with unique checks (error code P2002).
 *
 * `db.setDown(true)` makes every call fail like an unreachable database.
 */
export function createFakeDb({ categories = [], products = [] } = {}) {
  let down = false;
  let counter = 0;
  const newId = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;

  const guard = (fn) => async (...args) => {
    if (down) throw Object.assign(new Error("Can't reach database server"), { code: 'P1001' });
    return fn(...args);
  };

  const CHILD_RELATIONS = ['variations', 'features', 'specs', 'labels'];

  const sortChildRows = (rows = [], spec) => {
    const withDefaults = rows.map((item, index) => ({ position: index, ...item }));
    const orderBy = spec && typeof spec === 'object' && spec.orderBy ? spec.orderBy : { position: 'asc' };
    return sortBy(withDefaults, orderBy);
  };

  const applyInclude = (row, include) => {
    if (!include) return row;
    const result = { ...row };
    if (include.category) {
      result.category = categories.find((category) => category.id === row.categoryId);
    }
    for (const rel of CHILD_RELATIONS) {
      if (include[rel]) result[rel] = sortChildRows(row[rel] ?? [], include[rel]);
    }
    return result;
  };

  const test = (value, condition) => {
    if (condition === null) return value == null; // a column that was never set reads as null
    if (condition && typeof condition === 'object') {
      if ('in' in condition) return condition.in.includes(value);
      const a = String(value ?? '');
      const b = String(condition.equals ?? condition.contains ?? '');
      const [left, right] = condition.mode === 'insensitive' ? [a.toLowerCase(), b.toLowerCase()] : [a, b];
      if ('equals' in condition) return left === right;
      if ('contains' in condition) return left.includes(right);
    }
    return value === condition;
  };

  const matchesRow = (row, where = {}, categoryOf) => {
    for (const [key, condition] of Object.entries(where)) {
      if (key === 'AND') {
        if (!condition.every((part) => matchesRow(row, part, categoryOf))) return false;
      } else if (key === 'OR') {
        if (!condition.some((part) => matchesRow(row, part, categoryOf))) return false;
      } else if (key === 'category') {
        const category = categoryOf?.(row);
        if (!category || !matchesRow(category, condition)) return false;
      } else if (!test(row[key], condition)) {
        return false;
      }
    }
    return true;
  };

  const productMatches = (product, where) =>
    matchesRow(product, where, (row) => categories.find((item) => item.id === row.categoryId));

  const sortBy = (rows, orderBy) => {
    const rules = [].concat(orderBy ?? []);
    return [...rows].sort((a, b) => {
      for (const rule of rules) {
        const [field, direction] = Object.entries(rule)[0];
        const left = a[field] instanceof Date ? a[field].getTime() : a[field];
        const right = b[field] instanceof Date ? b[field].getTime() : b[field];
        if (left < right) return direction === 'desc' ? 1 : -1;
        if (left > right) return direction === 'desc' ? -1 : 1;
      }
      return 0;
    });
  };

  const unique = (field) => Object.assign(new Error(`Unique constraint failed on the fields: (\`${field}\`)`), { code: 'P2002', meta: { target: [field] } });

  const productCount = (category, where) =>
    products.filter((p) => p.categoryId === category.id && (where ? productMatches(p, where) : true)).length;

  const db = {
    setDown(value) { down = Boolean(value); },
    _categories: categories,
    _products: products,
    category: {
      findMany: guard(async ({ orderBy, select } = {}) =>
        sortBy(categories, orderBy).map((category) => {
          const productsSpec = select?._count?.select?.products;
          const counted = productsSpec && typeof productsSpec === 'object'
            ? productCount(category, productsSpec.where)
            : productsSpec === true
              ? productCount(category)
              : products.filter((p) => p.categoryId === category.id && p.active).length;
          return { ...category, _count: { products: counted } };
        })),
      findFirst: guard(async ({ where } = {}) => { const found = categories.find((item) => matchesRow(item, where)); return found ? { ...found } : null; }),
      findUnique: guard(async ({ where }) => { const found = categories.find((item) => matchesRow(item, where)); return found ? { ...found } : null; }),
      update: guard(async ({ where, data }) => {
        const row = categories.find((item) => matchesRow(item, where));
        if (!row) throw Object.assign(new Error('Record not found'), { code: 'P2025' });
        if (data.name && categories.some((item) => item !== row && item.name === data.name)) throw unique('name');
        Object.assign(row, data);
        return { ...row };
      }),
      create: guard(async ({ data }) => {
        if (categories.some((item) => item.slug === data.slug)) throw unique('slug');
        if (categories.some((item) => item.name === data.name)) throw unique('name');
        const created = { id: newId(), createdAt: new Date(), ...data };
        categories.push(created);
        return created;
      }),
    },
    // A transaction given a list of calls (already started) or a function; the fake has no rollback.
    $transaction: guard(async (work) => (typeof work === 'function' ? work(db) : Promise.all(work))),
    productVariation: {
      update: guard(async ({ where, data }) => {
        for (const product of products) {
          const row = (product.variations ?? []).find((item) => item.id === where.id);
          if (row) { Object.assign(row, data); return { ...row }; }
        }
        throw Object.assign(new Error('Record not found'), { code: 'P2025' });
      }),
    },
    product: {
      findMany: guard(async ({ where, orderBy, skip = 0, take, select, distinct, include } = {}) => {
        let rows = sortBy(products.filter((p) => productMatches(p, where)), orderBy);
        if (distinct) {
          const seen = new Set();
          rows = rows.filter((row) => {
            const key = distinct.map((field) => row[field]).join('|');
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        }
        rows = rows.slice(skip, take === undefined ? undefined : skip + take).map((row) => ({ ...row })); // copies, like a real database
        if (select) return rows.map((row) => Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])));
        return include ? rows.map((row) => applyInclude(row, include)) : rows;
      }),
      findFirst: guard(async ({ where, include } = {}) => {
        const found = products.find((p) => productMatches(p, where));
        return found ? applyInclude({ ...found }, include) : null;
      }),
      findUnique: guard(async ({ where, include }) => {
        const found = products.find((p) => productMatches(p, where));
        return found ? applyInclude({ ...found }, include) : null;
      }),
      count: guard(async ({ where } = {}) => products.filter((p) => productMatches(p, where)).length),
      create: guard(async ({ data }) => {
        if (products.some((p) => p.sku === data.sku)) throw unique('sku');
        if (products.some((p) => p.slug === data.slug)) throw unique('slug');
        const created = { id: newId(), stock: 0, createdAt: new Date(), updatedAt: new Date(), ...data };
        products.push(created);
        return created;
      }),
      update: guard(async ({ where, data }) => {
        const row = products.find((p) => productMatches(p, where));
        if (!row) throw Object.assign(new Error('Record not found'), { code: 'P2025' });
        if (data.sku && products.some((p) => p !== row && p.sku === data.sku)) throw unique('sku');
        Object.assign(row, data, { updatedAt: new Date() });
        return { ...row };
      }),
      updateMany: guard(async ({ where, data }) => {
        const rows = products.filter((p) => productMatches(p, where));
        for (const row of rows) Object.assign(row, data, { updatedAt: new Date() });
        return { count: rows.length };
      }),
    },
  };
  return db;
}
