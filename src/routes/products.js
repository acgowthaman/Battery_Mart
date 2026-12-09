
import { Router } from 'express';
import { prisma } from '../lib/db.js';
import { asyncRoute, httpError } from '../lib/http.js';

const router = Router();

router.get('/categories', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Products'] */
  /* #swagger.summary = 'Get all product categories' */

  res.json(await prisma.category.findMany({
    orderBy: { name: 'asc' },
  }));
}));

router.get('/', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Products'] */
  /* #swagger.summary = 'Get products with pagination and filters' */

  const page = Math.max(1, Math.min(100000, Number.parseInt(req.query.page, 10) || 1));
  const limit = Math.max(1, Math.min(50, Number.parseInt(req.query.limit, 10) || 12));

  const where = {
    active: true,
    ...(req.query.category ? {
      category: { slug: String(req.query.category) },
    } : {}),
    ...(req.query.search ? {
      name: {
        contains: String(req.query.search).slice(0, 100),
        mode: 'insensitive',
      },
    } : {}),
  };

  const [products, total] = await prisma.$transaction([
    prisma.product.findMany({
      where,
      include: { category: true },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.product.count({ where }),
  ]);

  res.json({ products, total, page, limit });
}));

router.get('/:id', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Products'] */
  /* #swagger.summary = 'Get a product by ID' */

  const product = await prisma.product.findFirst({
    where: { id: req.params.id, active: true },
    include: { category: true },
  });

  if (!product) throw httpError(404, 'Product not found');

  res.json(product);
}));

export default router;
