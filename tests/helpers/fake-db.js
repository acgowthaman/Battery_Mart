/**
 * A tiny in-memory stand-in for the Prisma calls the website router makes.
 * It exists so the page tests run without PostgreSQL. It supports only the query
 * shapes used in src/routes/web.js: active/slug/category/brand filters, AND/OR "contains"
 * search, distinct brands, relation counts, ordering, skip and take.
 */
export function createFakeDb({ categories = [], products = [] } = {}) {
  const withCategory = (product) => ({
    ...product,
    category: categories.find((category) => category.id === product.categoryId),
  });

  const test = (value, condition) => {
    if (condition && typeof condition === 'object') {
      const a = String(value ?? '');
      const b = String(condition.equals ?? condition.contains ?? '');
      const [left, right] = condition.mode === 'insensitive' ? [a.toLowerCase(), b.toLowerCase()] : [a, b];
      if ('equals' in condition) return left === right;
      if ('contains' in condition) return left.includes(right);
    }
    return value === condition;
  };

  const matches = (product, where = {}) => {
    for (const [key, condition] of Object.entries(where)) {
      if (key === 'AND') {
        if (!condition.every((part) => matches(product, part))) return false;
      } else if (key === 'OR') {
        if (!condition.some((part) => matches(product, part))) return false;
      } else if (key === 'category') {
        const category = categories.find((item) => item.id === product.categoryId);
        if (!category || category.slug !== condition.slug) return false;
      } else if (!test(product[key], condition)) {
        return false;
      }
    }
    return true;
  };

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

  return {
    category: {
      async findMany({ orderBy } = {}) {
        return sortBy(categories, orderBy).map((category) => ({
          ...category,
          _count: { products: products.filter((p) => p.categoryId === category.id && p.active).length },
        }));
      },
    },
    product: {
      async findMany({ where, orderBy, skip = 0, take, select, distinct, include } = {}) {
        let rows = sortBy(products.filter((p) => matches(p, where)), orderBy);
        if (distinct) {
          const seen = new Set();
          rows = rows.filter((row) => {
            const key = distinct.map((field) => row[field]).join('|');
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        }
        rows = rows.slice(skip, take === undefined ? undefined : skip + take);
        if (select) return rows.map((row) => Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])));
        return include?.category ? rows.map(withCategory) : rows;
      },
      async findFirst({ where, include } = {}) {
        const row = products.find((p) => matches(p, where));
        if (!row) return null;
        return include?.category ? withCategory(row) : row;
      },
      async count({ where } = {}) {
        return products.filter((p) => matches(p, where)).length;
      },
    },
  };
}
