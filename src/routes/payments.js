
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/db.js';
import { config } from '../lib/config.js';
import {
  verifyCheckoutSignature,
} from '../lib/razorpay.js';
import { asyncRoute, httpError } from '../lib/http.js';
import { requireAuth } from '../middleware/auth.js';
import { capturePayment } from '../services/payments.js';

const router = Router();

router.post('/verify', requireAuth, asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Payments'] */
  /* #swagger.summary = 'Verify Razorpay checkout payment' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  const input = z.object({
    orderId: z.string().uuid(),
    razorpay_payment_id: z.string().min(1),
    razorpay_order_id: z.string().min(1),
    razorpay_signature: z.string().min(1),
  }).parse(req.body);

  const order = await prisma.order.findFirst({
    where: {
      id: input.orderId,
      userId: req.user.id,
    },
  });

  if (!order || order.razorpayOrderId !== input.razorpay_order_id) {
    throw httpError(404, 'Order not found');
  }

  if (!verifyCheckoutSignature(
    input.razorpay_order_id,
    input.razorpay_payment_id,
    input.razorpay_signature
  )) {
    throw httpError(400, 'Invalid payment signature');
  }

  res.json({
    order: await capturePayment(
      order.id,
      input.razorpay_payment_id
    ),
  });
}));

router.post('/dev-confirm/:orderId', requireAuth, asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Payments'] */
  /* #swagger.summary = 'Confirm a development fake payment' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  if (!config.fakePayments) {
    throw httpError(404, 'Not found');
  }

  const order = await prisma.order.findFirst({
    where: {
      id: req.params.orderId,
      userId: req.user.id,
      status: 'PENDING_PAYMENT',
    },
  });

  if (!order) throw httpError(404, 'Pending order not found');

  const updated = await prisma.$transaction(async tx => {
    const changed = await tx.order.updateMany({
      where: {
        id: order.id,
        status: 'PENDING_PAYMENT',
        stockRestored: false,
      },
      data: {
        status: 'PAID',
        reservationUntil: null,
      },
    });

    if (!changed.count) {
      throw httpError(409, 'Order no longer pending');
    }

    await tx.payment.update({
      where: { orderId: order.id },
      data: { status: 'CAPTURED' },
    });

    return tx.order.findUnique({
      where: { id: order.id },
    });
  });

  res.json({ order: updated });
}));

export default router;