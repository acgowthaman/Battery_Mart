
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { asyncRoute, httpError } from '../lib/http.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();
router.use(requireAuth);

const itemSchema = z.object({
  productId: z.string().uuid(),
  quantity: z.number().int().min(1).max(100),
});

async function showCart(userId) {
  const items = await prisma.cartItem.findMany({
    where: { userId },
    include: { product: true },
    orderBy: { id: 'asc' },
  });

  return {
    items,
    totalPaise: items.reduce(
      (sum, item) => sum + item.product.pricePaise * item.quantity,
      0
    ),
  };
}

router.get('/', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Cart'] */
  /* #swagger.summary = 'Get the current customer cart' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  res.json(await showCart(req.user.id));
}));

router.post('/items', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Cart'] */
  /* #swagger.summary = 'Add a product to the cart' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  const { productId, quantity } = itemSchema.parse(req.body);

  const product = await prisma.product.findFirst({
    where: { id: productId, active: true },
  });

  if (!product) throw httpError(404, 'Product unavailable');

  const existing = await prisma.cartItem.findUnique({
    where: {
      userId_productId: {
        userId: req.user.id,
        productId,
      },
    },
  });

  const newQuantity = (existing?.quantity || 0) + quantity;

  if (newQuantity > product.stock || newQuantity > 100) {
    throw httpError(409, 'Insufficient stock or cart limit exceeded');
  }

  await prisma.cartItem.upsert({
    where: {
      userId_productId: {
        userId: req.user.id,
        productId,
      },
    },
    create: {
      userId: req.user.id,
      productId,
      quantity,
    },
    update: { quantity: newQuantity },
  });

  res.status(201).json(await showCart(req.user.id));
}));

router.patch('/items/:productId', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Cart'] */
  /* #swagger.summary = 'Update cart item quantity' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  const { quantity } = itemSchema.pick({
    quantity: true,
  }).parse(req.body);

  const product = await prisma.product.findFirst({
    where: { id: req.params.productId, active: true },
  });

  if (!product || product.stock < quantity) {
    throw httpError(409, 'Product unavailable or insufficient stock');
  }

  await prisma.cartItem.update({
    where: {
      userId_productId: {
        userId: req.user.id,
        productId: req.params.productId,
      },
    },
    data: { quantity },
  });

  res.json(await showCart(req.user.id));
}));

router.delete('/items/:productId', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Cart'] */
  /* #swagger.summary = 'Remove a product from the cart' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  await prisma.cartItem.deleteMany({
    where: {
      userId: req.user.id,
      productId: req.params.productId,
    },
  });

  res.json(await showCart(req.user.id));
}));

export default router;
