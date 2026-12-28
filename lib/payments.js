import { randomUUID } from 'node:crypto';
import { CURRENCIES, toBase } from './money';
import { createRazorpayOrder, getRazorpay, razorpayConfigured, razorpayPublicKey, verifyRazorpaySignature } from './razorpay';
import { settle, fail } from './settlement.mjs';
import { boosterChoices } from './boosters.mjs';
import { processRefunds } from './withdrawals';

const matches = (v, pattern) => typeof v === 'string' && pattern.test(v);
const isOrder = id => matches(id, /^order_[a-zA-Z0-9]{1,64}$/);
const isPayment = id => matches(id, /^pay_[a-zA-Z0-9]{1,64}$/);

async function providerCall(fn) {
  try { return await fn(); }
  catch { fail(502, 'Razorpay is unavailable. Check your dashboard before retrying.'); }
}

export async function createOrder(db, user, body, topup, quoteChallenge) {
  if (user.guest && (topup || body.method || body.publicBooster || body.kind !== 'FAN')) {
    fail(400, 'Guest checkout only supports anonymous fan boosts.');
  }
  const currency = body.currency ?? 'INR';
  if (typeof currency !== 'string' || !Object.hasOwn(CURRENCIES, currency) ||
      !Number.isSafeInteger(body.amount) || body.amount <= 0) fail(400, 'Enter a whole amount in a supported currency.');
  const amount = toBase(body.amount, currency);
  const amountPaise = amount * 100;
  if (!Number.isSafeInteger(amountPaise)) fail(400, 'Amount out of range.');
  const wallet = !topup && body.method === 'wallet';
  const checkoutCurrency = body.checkoutCurrency ?? 'INR';
  if (checkoutCurrency !== 'INR' && (checkoutCurrency !== 'USD' || currency !== 'USD' || wallet || topup)) {
    fail(400, 'Choose USD for international boosts or INR for standard checkout.');
  }
  const checkoutMinor = checkoutCurrency === 'USD' ? body.amount * 100 : amountPaise;
  const targetRank = body.targetRank ?? 1;
  let listing;
  if (!topup) {
    if (!Number.isInteger(targetRank) || targetRank < 1 || targetRank > 5 ||
        !matches(body.listingId, /^[\w-]{1,128}$/)) fail(400, 'Select a listing and a target rank.');
    listing = await db.collection('listings').findOne({ id: body.listingId, status: 'APPROVED' });
    if (!listing) fail(404, 'Listing unavailable.');
    const quote = await quoteChallenge(db, { category: listing.category, listingId: listing.id, targetRank });
    if (amount < quote.minBid) fail(409, 'The ranking has changed. Review the new minimum.');
  }
  const id = randomUUID();
  const publicBooster = topup ? '' : body.publicBooster ?? '';
  if (publicBooster !== '' && !(await boosterChoices(db, user)).includes(publicBooster)) {
    fail(400, 'Choose your name or one of your listed Instagram profiles.');
  }
  const record = {
    ...(user.guest ? { guest: true } : {}),
    publicBooster, checkoutCurrency, checkoutMinor,
    id, version: 2, userId: user.id, kind: topup ? 'TOPUP' : listing.ownerId === user.id ? 'SELF_PAY' : 'FAN',
    provider: wallet ? 'WALLET' : 'RAZORPAY', listingId: listing?.id || null,
    listingName: listing?.name || '', backerName: user.name, amount, amountPaise, currency: 'INR',
    localAmount: body.amount, localCurrency: currency, targetRank, createdAt: new Date(),
    status: 'PENDING', creditedAt: null,
  };
  const payments = db.collection('payments');
  if (wallet) {
    if (!matches(body.requestId, /^[a-f0-9-]{36}$/)) fail(400, 'Request ID required.');
    const _id = 'wallet:' + user.id + ':' + body.requestId;
    const order = await payments.findOneAndUpdate({ _id }, { $setOnInsert: record },
      { upsert: true, returnDocument: 'after' });
    if (order.listingId !== listing.id || order.amount !== amount || order.targetRank !== targetRank ||
        (order.publicBooster || '') !== publicBooster) {
      fail(409, 'This request has already been used.');
    }
    return settle(db, order);
  }
  if (!razorpayConfigured()) fail(503, 'Razorpay is not configured.');
  const order = await providerCall(() => createRazorpayOrder({
    amount: checkoutMinor, currency: checkoutCurrency, receipt: id, notes: { paymentId: id, kind: record.kind },
  }));
  if (!isOrder(order.id) || order.currency !== checkoutCurrency || order.amount !== checkoutMinor) {
    fail(502, 'Could not confirm the Razorpay order.');
  }
  const pending = { ...record, _id: 'rzp:' + order.id, orderId: order.id };
  if (topup) await payments.insertOne(pending);
  else await db.client.withSession(session => session.withTransaction(async () => {
    // Serialize opening checkout with owner withdrawal. Never hand out an
    // order for a removed listing that the refund worker cannot see.
    const guard = await db.collection('listings').updateOne({ id: listing.id, status: 'APPROVED' },
      { $set: { lastCheckoutAt: new Date() } }, { session });
    if (!guard.matchedCount) fail(409, 'Listing unavailable.');
    await payments.insertOne(pending, { session });
  }));
  return { order_id: order.id, amount: checkoutMinor, currency: checkoutCurrency, key_id: razorpayPublicKey() };
}

export async function verifyOrder(db, user, body, topup) {
  const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = body;
  if (!isOrder(orderId) || !isPayment(paymentId) || !matches(signature, /^[a-f0-9]{64}$/)) {
    fail(400, 'Invalid payment details.');
  }
  const order = await db.collection('payments').findOne({
    _id: 'rzp:' + orderId, userId: user.id, provider: 'RAZORPAY', version: 2,
  });
  if (!order || (order.kind === 'TOPUP') !== topup) fail(404, 'Unknown order.');
  if (!verifyRazorpaySignature({ ...body, razorpay_order_id: order.orderId })) fail(400, 'Invalid payment signature.');
  if (order.status.startsWith('REFUND')) {
    await db.collection('payments').updateOne({ _id: order._id, status: 'REFUND_CHECK', lease: { $exists: false } },
      { $set: { refundDue: new Date() } });
    await processRefunds(db, { _id: order._id }, 1);
    fail(409, 'Listing removed. Any captured payment goes back to your original payment method.');
  }
  const payment = await providerCall(() => getRazorpay().payments.fetch(paymentId));
  if (payment.id !== paymentId) fail(409, 'Payment mismatch.');
  return settle(db, order, payment);
}

// A customer can close checkout after capture, before the browser callback.
export async function reconcile(db, user, listingId) {
  const orders = await db.collection('payments').find({
    userId: user.id, provider: 'RAZORPAY', version: 2, status: 'PENDING',
    ...(user.guest ? {guest:true, kind:'FAN', listingId} : {}),
  }).sort({ checkedAt: 1, createdAt: -1 }).limit(5).toArray();
  return recoverOrders(db, orders);
}

// Check interrupted guest checkouts even if a mobile browser never returns.
export async function recoverGuests(db) {
  const orders = await db.collection('payments').find({
    guest:true, kind:'FAN', provider:'RAZORPAY', version:2, status:'PENDING',
    createdAt: { $gte: new Date(Date.now()-7*86400000) },
  }).sort({checkedAt:1, createdAt:-1}).limit(10).toArray();
  return recoverOrders(db, orders);
}

async function recoverOrders(db, orders) {
  const receipts = [];
  for (const order of orders) {
    const result = await providerCall(() => getRazorpay().orders.fetchPayments(order.orderId));
    const payment = result.items?.find(p => isPayment(p.id) && p.status === 'captured');
    if (payment) receipts.push(await settle(db, order, payment));
    await db.collection('payments').updateOne({ _id: order._id }, { $set: { checkedAt: new Date() } });
  }
  return { receipts, checked: orders.length };
}
