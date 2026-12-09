import { prisma } from '../lib/db.js';
import { httpError } from '../lib/http.js';
export async function restoreOrder(orderId, nextStatus = 'CANCELLED') {
  return prisma.$transaction(async tx => {
    const order = await tx.order.findUnique({ where: { id: orderId }, include: { items: true } });
    if (!order) throw httpError(404, 'Order not found');
    if (order.status !== 'PENDING_PAYMENT' || order.stockRestored) return order;
    const changed = await tx.order.updateMany({ where: { id: orderId, status: 'PENDING_PAYMENT', stockRestored: false }, data: { status: nextStatus, stockRestored: true } });
    if (changed.count) for (const item of order.items) await tx.product.update({ where: { id: item.productId }, data: { stock: { increment: item.quantity } } });
    return tx.order.findUnique({ where: { id: orderId } });
  }, { isolationLevel: 'Serializable' });
}
export async function expireReservations() {
  const expired = await prisma.order.findMany({ where: { status: 'PENDING_PAYMENT', reservationUntil: { lt: new Date() } }, select: { id: true }, take: 100 });
  let count = 0;
  for (const order of expired) {
    try { await restoreOrder(order.id, 'PAYMENT_FAILED'); count++; } catch (error) { console.error('Reservation expiration failed', order.id, error); }
  }
  return count;
}
