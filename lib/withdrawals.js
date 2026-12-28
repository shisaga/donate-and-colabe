import { randomUUID } from 'node:crypto';
import { getRazorpay } from './razorpay';
import { assertCaptured, chargedAmount, fail } from './settlement.mjs';

const day = 86400000;
const boost = { version: 2, kind: { $in: ['SELF_PAY', 'FAN'] } };
const transaction = { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } };

// Before event eligibility was recorded, use the earliest paid boost as
// the original join time. Do not grant a fresh window on the next boost.
export async function withdrawalWindow(db, listing, session) {
  if (listing.status !== 'APPROVED') return {};
  const joined = await db.collection('payments').findOne({
    ...boost, listingId: listing.id, provider: { $in: ['RAZORPAY','WALLET'] },
    status: 'SUCCESS', creditedAt: { $type: 'date' }, eventEligible: { $ne: false },
  }, { session, sort: { creditedAt: 1 }, projection: { creditedAt: 1 } });
  const start = new Date(joined?.creditedAt || listing.createdAt).getTime();
  return Number.isFinite(start) ? { withdrawUntil: new Date(start + day), joinedEvent: !!joined } : {};
}

// The listing write conflicts with both settlement and registration of a
// checkout. A captured boost is either included here or seen by the late
// capture worker. No provider requests occur inside a retryable transaction.
export async function withdraw(db, ownerId, listingId) {
  return db.client.withSession(session => session.withTransaction(async () => {
    const listings = db.collection('listings');
    const payments = db.collection('payments');
    const listing = await listings.findOne({ id: listingId, ownerId }, { session });
    if (!listing) fail(404, 'Listing unavailable.');
    if (listing.status === 'WITHDRAWN') return { removed: true, duplicate: true };
    const now = new Date();
    const { withdrawUntil } = await withdrawalWindow(db, listing, session);
    if (!(withdrawUntil > now && withdrawUntil - now <= day)) {
      fail(409, 'The 24-hour removal window is closed.');
    }
    await listings.updateOne({ _id: listing._id }, { $set: {
      status: 'WITHDRAWN', withdrawnAt: now, totalRaised: 0, selfPaid: 0, donated: 0,
      backers: 0, numberOneSince: null,
    } }, { session });
    const paid = await payments.find({ ...boost, listingId, status: 'SUCCESS' }, { session }).toArray();
    if (paid.reduce((sum,p) => sum + p.amount, 0) !== (listing.totalRaised || 0)) {
      fail(409, 'Support needs to check the boost records before removal.');
    }
    for (const order of paid) {
      chargedAmount(order);
      if (!Number.isSafeInteger(order.amount) || order.amount <= 0 || order.amount * 100 !== order.amountPaise ||
          order.currency !== 'INR' || !order.creditedAt || !['WALLET', 'RAZORPAY'].includes(order.provider)) {
        fail(409, 'Support needs to check a payment before removal.');
      }
      const wallet = order.provider === 'WALLET';
      if (wallet) {
        const credit = await db.collection('users').updateOne({ id: order.userId },
          { $inc: { verifiedBalance: order.amount } }, { session });
        if (!credit.modifiedCount) fail(409, 'Support needs to check a wallet before removal.');
        await db.collection('wallet_transactions').insertOne({
          id: 'refund:' + order.id, userId: order.userId, type: 'REFUND',
          amount: order.amount, providerRef: order.id, createdAt: now,
        }, { session });
      }
      const status = wallet ? 'REFUNDED' : 'REFUND_PENDING';
      await payments.updateOne({ _id: order._id }, { $set: { status, withdrawnAt: now,
        ...(wallet ? { refundedAt: now } : { refundDue: now }) } }, { session });
      await db.collection('contributions').updateOne({ paymentId: order.id }, { $set: { status } }, { session });
    }
    // Checkout windows opened before withdrawal may still capture funds.
    await payments.updateMany({ ...boost, listingId, provider: 'RAZORPAY', status: 'PENDING' },
      { $set: { status: 'REFUND_CHECK', withdrawnAt: now, refundDue: now } }, { session });
    await db.collection('rank_events').updateMany({ listingId }, { $set: { withdrawn: true } }, { session });
    return { removed: true, boosts: paid.length };
  }, transaction));
}

// A lease covers concurrent callbacks, owner retries and scheduled work.
// Always check the provider before issuing a full refund, including after
// a lost HTTP response. Never refund a different amount or a different order.
async function checkRefund(order, gateway) {
  let ref = order.providerRef;
  if (!ref) {
    const { items } = await gateway.orders.fetchPayments(order.orderId);
    const captured = items.find(p => p.status === 'captured' || p.status === 'refunded');
    if (!captured) return { status: 'REFUND_CHECK' };
    ref = captured.id;
  }
  if (!/^pay_[a-zA-Z0-9]+$/.test(ref)) throw Error('Invalid reference');
  const payment = await gateway.payments.fetch(ref);
  const charge = chargedAmount(order);
  if (payment.id !== ref || payment.order_id !== order.orderId || payment.amount !== charge.amount ||
      payment.currency !== charge.currency) throw Error('Payment mismatch');
  const refunds = (await gateway.payments.fetchMultipleRefund(ref, { count: 100 })).items;
  let refund = refunds.find(r => r.status !== 'failed' && r.amount === charge.amount);
  if (!refund) {
    if (refunds.length || order.refundId || payment.amount_refunded) return { status: 'REFUND_REVIEW', providerRef: ref };
    assertCaptured(order, payment);
    refund = await gateway.payments.refund(ref, {
      amount: charge.amount, speed: 'normal', receipt: order.id,
    });
  }
  if (!refund?.id || refund.payment_id !== ref || refund.amount !== charge.amount ||
      refund.currency !== charge.currency) throw Error('Refund mismatch');
  const status = refund.status === 'processed' ? 'REFUNDED'
    : refund.status === 'pending' ? 'REFUND_PENDING' : 'REFUND_REVIEW';
  return { status, providerRef: ref, refundId: refund.id, ...(status === 'REFUNDED' ? { refundedAt: new Date() } : {}) };
}

export async function processRefunds(db, filter = {}, limit = 20) {
  const payments = db.collection('payments');
  const started = Date.now();
  let checked = 0;
  while (checked < limit && Date.now() - started < 24000) {
    const lease = randomUUID();
    const order = await payments.findOneAndUpdate({
      ...filter, ...boost, provider: 'RAZORPAY', status: { $in: ['REFUND_CHECK','REFUND_PENDING'] },
      refundDue: { $lte: new Date() },
    }, { $set: { lease, refundDue: new Date(Date.now() + 120000) } },
    { sort: { refundDue: 1 }, returnDocument: 'after' });
    if (!order) break;
    checked++;
    let update;
    try {
      update = await checkRefund(order, getRazorpay());
    } catch {
      console.error('Listing refund check failed', order.id);
      update = { status: order.status, refundErrors: (order.refundErrors || 0) + 1 };
    }
    const delay = update.status === 'REFUND_CHECK' && Date.now() - order.withdrawnAt > day ? day : 60000;
    await db.client.withSession(session => session.withTransaction(async () => {
      const result = await payments.updateOne({ _id: order._id, lease },
        { $set: { ...update, refundDue: new Date(Date.now() + delay) }, $unset: { lease: '' } }, { session });
      if (!result.modifiedCount || update.status === 'REFUND_CHECK') return;
      await db.collection('contributions').updateOne({ paymentId: order.id }, {
        $set: { status: update.status },
        $setOnInsert: { id: order.id, userId: order.userId, listingId: order.listingId, listingName: order.listingName,
          provider: order.provider, amount: order.amount, kind: order.kind, createdAt: order.createdAt,
          checkoutCurrency: order.checkoutCurrency || 'INR', checkoutMinor: order.checkoutMinor ?? order.amountPaise },
      }, { session, upsert: true });
    }, transaction));
  }
  return checked;
}
