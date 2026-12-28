import { liveAtCredit } from './events.mjs';

// Only server-created orders are eligible. Use the same transaction for a
// checkout response, a delayed capture and a retry after a lost response.
export function fail(status, message) {
  throw Object.assign(new Error(message), { status, publicMessage: message });
}

// The leaderboard always uses INR. Payment verification and refunds use the
// exact original provider currency and minor units, even if rates change.
export function chargedAmount(order) {
  const currency = order.checkoutCurrency ?? 'INR';
  const amount = order.checkoutMinor ?? order.amountPaise;
  if (order.amount * 100 !== order.amountPaise || !Number.isSafeInteger(amount) || amount <= 0 ||
      (currency === 'INR' ? amount !== order.amountPaise :
        currency !== 'USD' || order.localCurrency !== 'USD' || amount !== order.localAmount * 100 ||
        order.kind === 'TOPUP' || order.provider !== 'RAZORPAY')) fail(409, 'Invalid checkout amount.');
  return { currency, amount };
}

export function assertCaptured(order, payment) {
  const charge = chargedAmount(order);
  if (!payment || payment.order_id !== order.orderId ||
      payment.amount !== charge.amount || payment.currency !== charge.currency ||
      payment.amount_refunded > 0) {
    fail(409, 'The payment does not match the order. Please contact support.');
  }
  if (payment.status !== 'captured' || payment.captured !== true) {
    fail(409, 'Capture is pending. Check your dashboard before paying again.');
  }
}

async function creditRank(db, session, order, ref, now) {
  const listings = db.collection('listings');
  const listing = await listings.findOne({ id: order.listingId }, { session });
  if (!listing || listing.status === 'WITHDRAWN') fail(409, 'Listing unavailable. Please contact support.');
  // Serialize simultaneous challenges in the same category via a shared write.
  await db.collection('rank_locks').updateOne({ _id: listing.category },
    { $inc: { version: 1 } }, { session, upsert: true });
  const ranked = () => listings.find({ category: listing.category, status: { $nin: ['REJECTED', 'WITHDRAWN'] } },
    { session, projection: { id: 1, ownerId: 1, name: 1, totalRaised: 1, numberOneSince: 1 } })
    .sort({ totalRaised: -1, lastPaidAt: 1, createdAt: 1, id: 1 }).toArray();
  const before = await ranked();
  const previousRank = before.findIndex(l => l.id === listing.id) + 1;
  if (!previousRank) fail(409, 'Listing unavailable. Please contact support.');
  const fan = order.kind === 'FAN';
  const amount = order.amount;
  await listings.updateOne({ id: listing.id }, {
    $inc: { totalRaised: amount, backers: 1, [fan ? 'donated' : 'selfPaid']: amount },
    $set: { lastPaidAt: now },
  }, { session });
  const after = await ranked();
  const newRank = after.findIndex(l => l.id === listing.id) + 1;
  const record = {
    id: order.id, listingId: listing.id, listingName: listing.name, amount, createdAt: now,
  };
  await db.collection('contributions').insertOne({
    ...record, userId: order.userId, backerName: order.backerName, kind: order.kind,
    checkoutCurrency: order.checkoutCurrency || 'INR', checkoutMinor: order.checkoutMinor ?? order.amountPaise,
    provider: order.provider, providerRef: ref, paymentId: order.id, fee: 0, status: 'SUCCESS',
  }, { session });
  await db.collection('rank_events').insertOne({
    ...record, recordedAt: now, targetRank: order.targetRank,
    eventType: fan ? 'FAN' : previousRank === 1 ? 'DEFENDED' : 'TOOK_RANK',
  }, { session });
  const best = Math.min(listing.highestRank || previousRank, newRank);
  await listings.updateOne({ id: listing.id }, { $set: {
    highestRank: best,
    ...(newRank === 1 && !listing.numberOneSince ? { numberOneSince: now } : {}),
  } }, { session });
  if (newRank === 1 && previousRank !== 1) {
    const old = before[0];
    const held = old.numberOneSince ? Math.max(0, now - new Date(old.numberOneSince)) : 0;
    await listings.updateOne({ id: old.id }, {
      $inc: { timesOvertaken: 1, numberOneMs: held }, $set: { numberOneSince: null, highestRank: 1 },
    }, { session });
    if (old.ownerId) await db.collection('notifications').insertOne({
      id: order.id, userId: old.ownerId, type: 'OVERTAKEN', listingId: old.id,
      listingName: old.name, fromRank: 1, toRank: 2, challengerName: listing.name,
      currentAmount: after[0].totalRaised, defendAmount: after[0].totalRaised - (old.totalRaised || 0) + 1,
      read: false, createdAt: now,
    }, { session });
  }
  return { newRank, previousRank, totalRaised: after[newRank - 1].totalRaised,
    movedUp: previousRank - newRank, missedTarget: newRank > order.targetRank };
}

export async function settle(db, order, payment) {
  const walletSpend = order.provider === 'WALLET';
  if (!walletSpend) assertCaptured(order, payment);
  const ref = walletSpend ? order.id : payment.id;
  return db.client.withSession(session => session.withTransaction(async () => {
    const now = new Date();
    const payments = db.collection('payments');
    const result = await payments.updateOne(
      { _id: order._id, status: 'PENDING', userId: order.userId, creditedAt: null },
      { $set: { status: 'SUCCESS', creditedAt: now, providerRef: ref } }, { session });
    if (!result.modifiedCount) {
      const prior = await payments.findOne({ _id: order._id, status: 'SUCCESS', providerRef: ref }, { session });
      if (!prior?.receipt) fail(409, 'Payment unavailable.');
      return { ...prior.receipt, duplicate: true };
    }
    const receipt = { success: true, amount: order.amount, baseAmount: order.amount, listingId: order.listingId };
    if (walletSpend || order.kind === 'TOPUP') {
      const change = walletSpend ? -order.amount : order.amount;
      const user = await db.collection('users').findOneAndUpdate(
        { id: order.userId, ...(walletSpend ? { verifiedBalance: { $gte: order.amount } } : {}) },
        { $inc: { verifiedBalance: change } }, { session, returnDocument: 'after' });
      if (!user) fail(409, 'Insufficient verified balance.');
      receipt.balance = user.verifiedBalance;
      await db.collection('wallet_transactions').insertOne({
        id: order.id, userId: user.id, type: walletSpend ? 'SPEND' : 'TOPUP',
        amount: change, providerRef: ref, orderId: order.orderId, createdAt: now,
      }, { session });
    }
    if (order.kind !== 'TOPUP') Object.assign(receipt, await creditRank(db, session, order, ref, now));
    const eventEligible = order.kind !== 'TOPUP' && await liveAtCredit(db, session, now);
    await payments.updateOne({ _id: order._id }, { $set: { receipt, eventEligible } }, { session });
    return receipt;
  }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } }));
}
