
import { Router } from 'express';
import { prisma } from '../lib/db.js';
import { verifyWebhookSignature } from '../lib/razorpay.js';
import { asyncRoute, httpError } from '../lib/http.js';
import { capturePayment } from '../services/payments.js';

const webhookRouter = Router();

webhookRouter.post('/razorpay', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Payments'] */
  /* #swagger.summary = 'Receive verified Razorpay webhook events' */
  /* #swagger.description = 'Validates the Razorpay webhook signature and processes payment.captured and payment.failed events.' */

  if (
    !Buffer.isBuffer(req.body) ||
    !verifyWebhookSignature(
      req.body,
      req.get('x-razorpay-signature')
    )
  ) {
    throw httpError(400, 'Invalid webhook signature');
  }

  const event = JSON.parse(req.body.toString('utf8'));
  const eventId = req.get('x-razorpay-event-id');

  if (!eventId || eventId.length > 200) {
    throw httpError(400, 'Missing event ID');
  }

  const seen = await prisma.webhookEvent.findUnique({
    where: { id: eventId },
  });

  if (seen) {
    return res.json({ ok: true, duplicate: true });
  }

  if (event.event === 'payment.captured') {
    const payment = event.payload?.payment?.entity;

    const order = payment?.order_id
      ? await prisma.order.findUnique({
          where: { razorpayOrderId: payment.order_id },
        })
      : null;

    if (order) {
      await capturePayment(order.id, payment.id);
    }
  }

  if (event.event === 'payment.failed') {
    // Keep the reservation pending until its expiration time.
  }

  await prisma.webhookEvent.create({
    data: { id: eventId },
  });

  res.json({ ok: true });
}));

export default webhookRouter;
