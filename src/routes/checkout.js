
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { config } from '../lib/config.js';
import { razorpay } from '../lib/razorpay.js';
import { asyncRoute, httpError } from '../lib/http.js';
import { requireAuth } from '../middleware/auth.js';
import { restoreOrder } from '../services/orders.js';

const router = Router();
router.use(requireAuth);

const shippingSchema = z.object({
  shippingName: z.string().trim().min(2).max(100),
  shippingPhone: z.string().regex(/^[0-9+ -]{10,18}$/),
  shippingAddress: z.string().trim().min(10).max(500),
  shippingCity: z.string().trim().min(2).max(100),
  shippingState: z.string().trim().min(2).max(100),
  shippingPincode: z.string().regex(/^\d{6}$/),
});

router.post('/', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Checkout'] */
  /* #swagger.summary = 'Create an order from the current cart' */
  /* #swagger.description = 'Reserves stock and creates a Razorpay payment order, or a development fake-payment order when enabled.' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  const shipping = shippingSchema.parse(req.body);

  if (!razorpay && !config.fakePayments) {
    throw httpError(503, 'Razorpay is not configured');
  }

  const order = await prisma.$transaction(async tx => {
    const cart = await tx.cartItem.findMany({
      where: { userId: req.user.id },
      include: { product: true },
    });

    if (!cart.length) throw httpError(400, 'Cart is empty');

    let totalPaise = 0;

    for (const item of cart) {
      if (!item.product.active || item.product.pricePaise < 1) {
        throw httpError(409, 'Product unavailable');
      }

      const result = await tx.product.updateMany({
        where: {
          id: item.productId,
          active: true,
          stock: { gte: item.quantity },
        },
        data: {
          stock: { decrement: item.quantity },
        },
      });

      if (!result.count) {
        throw httpError(409, `Insufficient stock for ${item.product.name}`);
      }

      totalPaise += item.product.pricePaise * item.quantity;
    }

    if (!Number.isSafeInteger(totalPaise) || totalPaise > 100000000) {
      throw httpError(400, 'Order total exceeds allowed limit');
    }

    const created = await tx.order.create({
      data: {
        userId: req.user.id,
        ...shipping,
        totalPaise,
        reservationUntil: new Date(
          Date.now() + config.reservationMinutes * 60000
        ),
        items: {
          create: cart.map(item => ({
            productId: item.productId,
            name: item.product.name,
            sku: item.product.sku,
            quantity: item.quantity,
            unitPricePaise: item.product.pricePaise,
          })),
        },
        payment: { create: {} },
      },
    });

    await tx.cartItem.deleteMany({
      where: { userId: req.user.id },
    });

    return created;
  }, {
    isolationLevel: 'Serializable',
    timeout: 10000,
  });

  if (config.fakePayments) {
    return res.status(201).json({
      orderId: order.id,
      amount: order.totalPaise,
      currency: 'INR',
      devFakePayments: true,
    });
  }

  try {
    const gatewayOrder = await razorpay.orders.create({
      amount: order.totalPaise,
      currency: 'INR',
      receipt: order.id,
      notes: { internalOrderId: order.id },
    });

    await prisma.order.update({
      where: { id: order.id },
      data: { razorpayOrderId: gatewayOrder.id },
    });

    res.status(201).json({
      orderId: order.id,
      razorpayOrderId: gatewayOrder.id,
      razorpayKeyId: config.razorpayKeyId,
      amount: order.totalPaise,
      currency: 'INR',
    });
  } catch (error) {
    console.error('Gateway order creation failed', error);

    await restoreOrder(order.id).catch(
      e => console.error('Stock restore failed', e)
    );

    throw httpError(
      502,
      'Payment gateway unavailable; order cancelled. Re-add products to cart and retry.'
    );
  }
}));

export default router;
