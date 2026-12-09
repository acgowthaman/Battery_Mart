
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { asyncRoute, httpError } from '../lib/http.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { restoreOrder } from '../services/orders.js';

const router = Router();
router.use(requireAuth, requireAdmin);

const categorySchema = z.object({
  name: z.string().trim().min(2).max(80),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
});

const productSchema = z.object({
  name: z.string().trim().min(2).max(200),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  brand: z.string().trim().min(1).max(100),
  sku: z.string().trim().min(1).max(100),
  description: z.string().max(5000).nullable().optional(),
  imageUrl: z.string().url().max(2000).nullable().optional(),
  pricePaise: z.number().int().min(1).max(100000000),
  stock: z.number().int().min(0).max(1000000),
  active: z.boolean().optional(),
  categoryId: z.string().uuid(),
});

router.post('/categories', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Admin'] */
  /* #swagger.summary = 'Create a product category' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  res.status(201).json(
    await prisma.category.create({
      data: categorySchema.parse(req.body),
    })
  );
}));

router.get('/products', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Admin'] */
  /* #swagger.summary = 'Get all products including inactive products' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  res.json(await prisma.product.findMany({
    include: { category: true },
    orderBy: { createdAt: 'desc' },
    take: 500,
  }));
}));

router.post('/products', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Admin'] */
  /* #swagger.summary = 'Create a product' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  res.status(201).json(
    await prisma.product.create({
      data: productSchema.parse(req.body),
    })
  );
}));

router.patch('/products/:id', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Admin'] */
  /* #swagger.summary = 'Update a product' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  res.json(await prisma.product.update({
    where: { id: req.params.id },
    data: productSchema.partial().parse(req.body),
  }));
}));

router.delete('/products/:id', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Admin'] */
  /* #swagger.summary = 'Deactivate a product' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  res.json(await prisma.product.update({
    where: { id: req.params.id },
    data: { active: false },
  }));
}));

router.get('/orders', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Admin'] */
  /* #swagger.summary = 'Get all customer orders' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  res.json(await prisma.order.findMany({
    include: {
      items: true,
      payment: true,
      user: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: 500,
  }));
}));

router.patch('/orders/:id', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Admin'] */
  /* #swagger.summary = 'Update an order status' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  const { status } = z.object({
    status: z.enum([
      'PROCESSING',
      'SHIPPED',
      'DELIVERED',
      'CANCELLED',
    ]),
  }).parse(req.body);

  const order = await prisma.order.findUnique({
    where: { id: req.params.id },
  });

  if (!order) throw httpError(404, 'Order not found');

  if (status === 'CANCELLED') {
    if (order.status !== 'PENDING_PAYMENT') {
      throw httpError(
        409,
        'Paid orders require a separate verified refund workflow'
      );
    }

    return res.json(await restoreOrder(order.id));
  }

  const allowed = {
    PAID: 'PROCESSING',
    PROCESSING: 'SHIPPED',
    SHIPPED: 'DELIVERED',
  };

  if (allowed[order.status] !== status) {
    throw httpError(409, 'Invalid order status transition');
  }

  const changed = await prisma.order.updateMany({
    where: {
      id: order.id,
      status: order.status,
    },
    data: { status },
  });

  if (!changed.count) {
    throw httpError(409, 'Order changed concurrently');
  }

  res.json(await prisma.order.findUnique({
    where: { id: order.id },
  }));
}));

router.get('/stats', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Admin'] */
  /* #swagger.summary = 'Get admin dashboard statistics' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  const [products, customers, orders, revenue] = await Promise.all([
    prisma.product.count(),
    prisma.user.count({
      where: { role: 'CUSTOMER' },
    }),
    prisma.order.count(),
    prisma.order.aggregate({
      where: {
        status: {
          in: [
            'PAID',
            'PROCESSING',
            'SHIPPED',
            'DELIVERED',
          ],
        },
      },
      _sum: { totalPaise: true },
    }),
  ]);

  res.json({
    products,
    customers,
    orders,
    capturedOrderValuePaise: revenue._sum.totalPaise || 0,
  });
}));

export default router;
