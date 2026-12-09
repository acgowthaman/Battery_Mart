
import { Router } from 'express';
import { prisma } from '../lib/db.js';
import { asyncRoute, httpError } from '../lib/http.js';
import { requireAuth } from '../middleware/auth.js';
import { restoreOrder } from '../services/orders.js';

const router = Router();
router.use(requireAuth);

router.get('/', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Orders'] */
  /* #swagger.summary = 'Get all orders for the current customer' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  res.json(await prisma.order.findMany({
    where: { userId: req.user.id },
    include: {
      items: true,
      payment: true,
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  }));
}));

router.get('/:id', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Orders'] */
  /* #swagger.summary = 'Get a specific customer order' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  const order = await prisma.order.findFirst({
    where: {
      id: req.params.id,
      userId: req.user.id,
    },
    include: {
      items: true,
      payment: true,
    },
  });

  if (!order) throw httpError(404, 'Order not found');

  res.json(order);
}));

router.post('/:id/cancel', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Orders'] */
  /* #swagger.summary = 'Cancel a pending payment order' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  const order = await prisma.order.findFirst({
    where: {
      id: req.params.id,
      userId: req.user.id,
    },
  });

  if (!order) throw httpError(404, 'Order not found');

  if (order.status !== 'PENDING_PAYMENT') {
    throw httpError(
      409,
      'Contact support for cancellation or refund after payment'
    );
  }

  res.json(await restoreOrder(order.id));
}));

export default router;
