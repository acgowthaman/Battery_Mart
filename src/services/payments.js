import { prisma } from '../lib/db.js';
import { razorpay } from '../lib/razorpay.js';
import { httpError } from '../lib/http.js';
export async function capturePayment(orderId, paymentId) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw httpError(404, 'Order not found');
  if (order.status === 'PAID' || order.status === 'PROCESSING' || order.status === 'SHIPPED' || order.status === 'DELIVERED') return order;
  if (order.status !== 'PENDING_PAYMENT') throw httpError(409, 'Order no longer accepts payment; manual refund/reconciliation may be required');
  if (!razorpay) throw httpError(503, 'Razorpay not configured');
  const payment = await razorpay.payments.fetch(paymentId);
  if (payment.order_id !== order.razorpayOrderId || payment.status !== 'captured' || Number(payment.amount) !== order.totalPaise || payment.currency !== 'INR') throw httpError(409, 'Payment not captured or payment details mismatch');
  return prisma.$transaction(async tx => {
    const changed = await tx.order.updateMany({ where: { id: orderId, status: 'PENDING_PAYMENT', stockRestored: false }, data: { status: 'PAID', reservationUntil: null } });
    if (changed.count) await tx.payment.update({ where: { orderId }, data: { status: 'CAPTURED', razorpayPaymentId: paymentId } });
    return tx.order.findUnique({ where: { id: orderId } });
  }, { isolationLevel: 'Serializable' });
}
