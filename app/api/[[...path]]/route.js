import { withdraw, processRefunds, withdrawalWindow } from '@/lib/withdrawals';
import { readEvents, updateEvent } from '@/lib/events.mjs';
import { deliverUpdates, unsubscribe } from '@/lib/mail.mjs';
import { after, NextResponse } from 'next/server';
import { getDb, resetMongo, isTopologyClosed } from '@/lib/db';
import { prepareShowcase, publicPage } from '@/lib/showcase.mjs';
import { boosterChoices, supporters } from '@/lib/boosters.mjs';
import { v4 as uuidv4 } from 'uuid';
import crypto from 'crypto';
import { CURRENCIES, COUNTRY_CURRENCY, BASE_CURRENCY } from '@/lib/money';
import { createOrder, verifyOrder, reconcile, recoverGuests } from '@/lib/payments';
import { getRazorpay, razorpayConfigured } from '@/lib/razorpay';

export const maxDuration = 60;

function notifyAfterResponse(db) {
  if (!process.env.SMTP_PASSWORD || process.env.VERCEL_ENV !== 'production') return;
  after(async () => {
    try { await deliverUpdates(db, rankedCategory); }
    catch (err) { console.error('Mail update failed', err.name, err.code); }
  });
}

const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const retiredEmail = 'admin@donatecolab.com';
const publicFields = { _id: 0, contactEmail: 0, socials: 0, showcase: 0 };
const isOwner = email => Boolean(adminEmail && email === adminEmail);

const MIN_INCREMENT = 1;                   // no minimum pay — ₹1 is enough to enter or overtake
const PLATFORM_FEE_PCT = 0;                // no platform fee — pay only the bid
const FREE_LISTING_LIMIT = 100;

// Legacy split kept only so old admin records still render. Not part of PayToTrend.
const CREATOR_SHARE = 0;
const CHARITY_SHARE = 0;
const PLATFORM_SHARE = 1;

async function listingQuota(db) {
  const used = await db.collection('listings').countDocuments({
    status: { $nin: ['REJECTED', 'WITHDRAWN'] },
    ownerId: { $ne: null },
  });
  const remaining = Math.max(0, FREE_LISTING_LIMIT - used);
  return {
    limit: FREE_LISTING_LIMIT,
    used,
    remaining,
    freeOpen: remaining > 0,
    nextNumber: Math.min(used + 1, FREE_LISTING_LIMIT),
  };
}

/* ------------------------- auth helpers ------------------------- */
function hashPassword(pw, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(String(pw), s, 64).toString('hex');
  return `${s}:${h}`;
}
function verifyPassword(pw, stored) {
  try {
    const [s, h] = String(stored).split(':');
    const test = crypto.scryptSync(String(pw), s, 64).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(test, 'hex'));
  } catch (e) { return false; }
}
function publicUser(u) {
  if (!u) return null;
  return { emailUpdates: u.emailUpdates !== false, emailVerified: u.provider === 'google' || u.emailVerified === true, id: u.id, name: u.name, email: u.email, role: u.role, createdAt: u.createdAt, walletBalance: u.verifiedBalance || 0 };
}
async function createSession(db, userId, ownerProof = null) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.collection('sessions').insertOne({
    token, userId, ownerProof, createdAt: new Date(),
    expiresAt: new Date(Date.now() + (ownerProof ? 8 : 720) * 3600 * 1000),
  });
  return token;
}
async function currentUser(db, request) {
  const auth = request.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) return null;
  const s = await db.collection('sessions').findOne({ token });
  if (!s || new Date(s.expiresAt) < new Date()) return null;
  const user = await db.collection('users').findOne({ id: s.userId });
  if (!user || user.email === retiredEmail) return null;
  // Database roles and old password sessions can never confer admin access.
  const admin = isOwner(user.email) && s.ownerProof && s.ownerProof === readCookie(request, 'ptt_owner');
  if (isOwner(user.email) && !admin) return null;
  return { ...user, role: admin ? 'admin' : 'user' };
}

function readCookie(request, name) {
  const raw = request.headers.get('cookie') || '';
  const parts = raw.split(';');
  for (const part of parts) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('=') || '');
  }
  return null;
}

function googleOAuthConfigured() {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

function publicOrigin(request) {
  const url = new URL(request.url);
  return (process.env.SITE_ORIGIN || url.origin).replace(/\/$/, '');
}

function googleRedirectUri(request) {
  return `${publicOrigin(request)}/auth/callback`;
}

async function upsertGoogleUser(db, profile) {
  const email = String(profile?.email || '').trim().toLowerCase();
  if (!email || email === retiredEmail || profile.verified_email !== true) {
    const err = new Error('Google did not verify your email');
    err.status = 401;
    throw err;
  }
  const name = profile?.name || email.split('@')[0];
  const picture = profile?.picture || '';
  let user = await db.collection('users').findOne({ email });
  if (!user) {
    user = {
      id: uuidv4(), name, email, passwordHash: null, role: 'user',
      provider: 'google', picture, createdAt: new Date(),
    };
    await db.collection('users').insertOne(user);
  } else {
    await db.collection('users').updateOne({ id: user.id }, {
      $set: { emailVerified: true, provider: user.provider || 'google', picture: picture || user.picture || '' },
    });
    user = await db.collection('users').findOne({ id: user.id });
  }
  const ownerProof = isOwner(email) ? crypto.randomBytes(32).toString('hex') : null;
  const token = await createSession(db, user.id, ownerProof);
  return { token, ownerProof, user: publicUser({ ...user, role: ownerProof ? 'admin' : 'user' }) };
}

/* ------------------------- static config ------------------------- */
const PLANS = {
  spark:   { id: 'spark',   name: 'Spark',   duration: 24 * 60 * 60 * 1000,      price: 1,   label: 'from ₹1 • 24 hours' },
  starter: { id: 'starter', name: 'Starter', duration: 3 * 24 * 60 * 60 * 1000,  price: 49,  label: '3 days' },
  weekly:  { id: 'weekly',  name: 'Believer',duration: 7 * 24 * 60 * 60 * 1000,  price: 199, label: '7 days' },
  monthly: { id: 'monthly', name: 'Investor',duration: 30 * 24 * 60 * 60 * 1000, price: 599, label: '30 days' },
};

const CATEGORIES = [
  { id: 'instagram',  name: 'Instagram',  slug: 'instagram',  emoji: '📸', color: '#FF5DA2' },
  { id: 'creators',   name: 'Creators',   slug: 'creators',   emoji: '🎨', color: '#B285FF' },
  { id: 'businesses', name: 'Businesses', slug: 'businesses', emoji: '🏢', color: '#4DD4E6' },
  { id: 'artists',    name: 'Artists',    slug: 'artists',    emoji: '🎵', color: '#FF5DA2' },
  { id: 'startups',   name: 'Startups',   slug: 'startups',   emoji: '🚀', color: '#FF5C4D' },
  { id: 'products',   name: 'Products',   slug: 'products',   emoji: '🛍', color: '#FFB84D' },
];

const BACKER_NAMES = ['Aarav', 'Priya', 'Rohit', 'Sneha', 'Kabir', 'Meera', 'Dev', 'Ishita', 'Arjun', 'Nisha', 'Vikram', 'Tara', 'Anonymous Angel', 'Zoya', 'Sam'];

function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') + '-' + Math.random().toString(36).slice(2, 6);
}
function creatorShare(raised) { return Math.round((raised || 0) * CREATOR_SHARE); }
function charityShare(raised) { return Math.round((raised || 0) * CHARITY_SHARE); }
function platformShare(raised) { return (raised || 0) - creatorShare(raised) - charityShare(raised); }
function platformFeeOn(amount) { return Math.round((amount || 0) * PLATFORM_FEE_PCT); }
const SPLIT = {
  creatorPct: CREATOR_SHARE * 100,
  charityPct: CHARITY_SHARE * 100,
  platformPct: PLATFORM_SHARE * 100,
  feePct: PLATFORM_FEE_PCT * 100,
  minIncrement: MIN_INCREMENT,
};

function minBidForTarget(ranked, myId, targetRank) {
  const me = myId ? ranked.find(l => l.id === myId) : null;
  const myScore = me?.score || 0;
  const idx = Math.max(0, (Number(targetRank) || 1) - 1);
  const target = ranked[idx];
  if (!ranked.length) return MIN_INCREMENT;
  if (!target) {
    const last = ranked[ranked.length - 1];
    return Math.max(MIN_INCREMENT, (last?.score || 0) - myScore + MIN_INCREMENT);
  }
  if (myId && target.id === myId) return MIN_INCREMENT;
  return Math.max(MIN_INCREMENT, (target.score || 0) - myScore + MIN_INCREMENT);
}

function publicListingExtras(ranked) {
  return ranked.map((l, i) => {
    const above = i > 0 ? ranked[i - 1] : null;
    const below = ranked[i + 1] || null;
    const gapBehind = above ? Math.max(0, (above.score || 0) - (l.score || 0)) : 0;
    const leadOverNext = below ? Math.max(0, (l.score || 0) - (below.score || 0)) : 0;
    return {
      ...l,
      rank: i + 1,
      displayName: l.displayName || l.name,
      handle: l.handle || String(l.name || '').replace(/^@/, ''),
      views: l.views || 0,
      clicks: l.clicks || 0,
      gapBehind,
      leadOverNext,
      toTakeThis: (l.score || 0) + MIN_INCREMENT,
      toTakeOne: i === 0 ? 0 : Math.max(MIN_INCREMENT, (ranked[0].score || 0) - (l.score || 0) + MIN_INCREMENT),
      toBeatAbove: above ? Math.max(MIN_INCREMENT, above.score - (l.score || 0) + MIN_INCREMENT) : 0,
      toBeatTop: i === 0 ? 0 : Math.max(MIN_INCREMENT, (ranked[0].score || 0) - (l.score || 0) + MIN_INCREMENT),
      aboveName: above?.name || '',
      topName: ranked[0]?.name || '',
      isTop: i === 0,
      trendingUntil: l.trendingUntil || null,
    };
  });
}

async function rankedCategory(db, category) {
  const q = { status: 'APPROVED' };
  if (category && category !== 'all') q.category = category;
  const listings = await db.collection('listings').find(q, { projection: publicFields }).toArray();
  const enriched = await enrichListings(db, listings);
  enriched.sort((a, b) => {
    if ((b.score || 0) !== (a.score || 0)) return (b.score || 0) - (a.score || 0);
    const aPaid = a.lastPaidAt ? new Date(a.lastPaidAt).getTime() : 0;
    const bPaid = b.lastPaidAt ? new Date(b.lastPaidAt).getTime() : 0;
    if (aPaid !== bPaid) return aPaid - bPaid; // first to reach this score wins
    return new Date(a.createdAt) - new Date(b.createdAt);
  });
  return publicListingExtras(enriched);
}

async function quoteChallenge(db, { category, listingId, targetRank = 1 }) {
  const ranked = await rankedCategory(db, category);
  const me = listingId ? ranked.find(l => l.id === listingId) : null;
  const rank = Math.max(1, Math.min(5, Number(targetRank) || 1));
  const holder = ranked[rank - 1] || null;
  const minBid = minBidForTarget(ranked, listingId, rank);
  const myAmount = me?.score || 0;
  const newTotal = myAmount + minBid;
  return {
    category,
    targetRank: rank,
    listingId: listingId || null,
    myRank: me?.rank || null,
    myAmount,
    currentHolder: holder ? { id: holder.id, name: holder.name, handle: holder.handle, amount: holder.score, rank: holder.rank } : null,
    currentAmount: holder?.score || 0,
    minBid,
    minIncrement: MIN_INCREMENT,
    newTotal,
    platformFee: 0,
    platformFeePct: 0,
    totalCharge: minBid,
    top5: ranked.slice(0, 5).map(l => ({
      id: l.id, rank: l.rank, name: l.name, handle: l.handle, amount: l.score, image: l.image || '', logo: l.logo,
    })),
    isDefend: !!(me && me.rank && me.rank > rank),
    empty: ranked.length === 0,
  };
}

/* ------------------------- enrichment ------------------------- */
async function enrichListings(db, listings) {
  const now = new Date();
  const ids = listings.map(l => l.id);
  const activePromos = await db.collection('promotions')
    .find({ listingId: { $in: ids }, endAt: { $gt: now } }).toArray();
  const boostMap = {};
  const expiryMap = {};
  for (const p of activePromos) {
    boostMap[p.listingId] = (boostMap[p.listingId] || 0) + p.amount;
    if (!expiryMap[p.listingId] || p.endAt > expiryMap[p.listingId]) expiryMap[p.listingId] = p.endAt;
  }
  const payouts = await db.collection('payouts').aggregate([
    { $match: { listingId: { $in: ids } } },
    { $group: { _id: '$listingId', paid: { $sum: '$amount' } } },
  ]).toArray();
  const paidMap = Object.fromEntries(payouts.map(p => [p._id, p.paid]));

  return listings.map(l => {
    const boost = boostMap[l.id] || 0;
    const raised = l.totalRaised || 0;
    return {
      ...l,
      raised,
      selfPaid: l.selfPaid || 0,
      donated: l.donated || 0,
      backers: l.backers || 0,
      views: l.views || 0,
      clicks: l.clicks || 0,
      timesOvertaken: l.timesOvertaken || 0,
      highestRank: l.highestRank || null,
      numberOneMs: l.numberOneMs || 0,
      numberOneSince: l.numberOneSince || null,
      displayName: l.displayName || l.name,
      handle: l.handle || String(l.name || '').replace(/^@/, ''),
      boost,
      score: raised,
      creatorShare: creatorShare(raised),
      paidOut: paidMap[l.id] || 0,
      sponsored: boost > 0,
      promotionExpiry: expiryMap[l.id] || l.trendingUntil || null,
      trendingUntil: l.trendingUntil || expiryMap[l.id] || null,
    };
  });
}

function sortByScore(listings) {
  return [...listings].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return new Date(a.createdAt) - new Date(b.createdAt);
  });
}

async function rankSnapshot(db, listing) {
  const sameCat = await db.collection('listings')
    .find({ category: listing.category, status: { $nin: ['REJECTED', 'WITHDRAWN'] } }, { projection: publicFields }).toArray();
  const ranked = sortByScore(await enrichListings(db, sameCat));
  const idx = ranked.findIndex(l => l.id === listing.id);
  const me = ranked[idx] || { score: 0 };
  const top = ranked[0];
  const above = idx > 0 ? ranked[idx - 1] : null;
  return {
    rank: idx >= 0 ? idx + 1 : ranked.length,
    categoryCount: ranked.length,
    myScore: me.score || 0,
    topName: top?.name || '',
    topScore: top?.score || 0,
    aboveName: above?.name || '',
    toBeatTop: idx === 0 ? 0 : Math.max(MIN_INCREMENT, (top?.score || 0) - (me.score || 0) + MIN_INCREMENT),
    toBeatAbove: above ? Math.max(MIN_INCREMENT, above.score - (me.score || 0) + MIN_INCREMENT) : 0,
    isTop: idx === 0,
  };
}

async function attachRanks(db, listings) {
  const cats = [...new Set(listings.map(l => l.category).filter(Boolean))];
  const extra = {};
  await Promise.all(cats.map(async (cat) => {
    const sameCat = await db.collection('listings')
      .find({ category: cat, status: { $nin: ['REJECTED', 'WITHDRAWN'] } }, { projection: publicFields }).toArray();
    const ranked = sortByScore(await enrichListings(db, sameCat));
    ranked.forEach((item, i) => {
      extra[item.id] = {
        rank: i + 1,
        categoryCount: ranked.length,
        isTop: i === 0,
        aboveName: i > 0 ? ranked[i - 1].name : '',
        topName: ranked[0]?.name || '',
        toBeatTop: i === 0 ? 0 : Math.max(MIN_INCREMENT, ranked[0].score - item.score + MIN_INCREMENT),
        toBeatAbove: i > 0 ? Math.max(MIN_INCREMENT, ranked[i - 1].score - item.score + MIN_INCREMENT) : 0,
      };
    });
  }));
  return listings.map(l => ({ ...l, ...(extra[l.id] || { rank: null }) }));
}


let gatewayCheck;
async function gatewayHealth() {
  if (!razorpayConfigured()) return 'unconfigured';
  if (!gatewayCheck || Date.now() > gatewayCheck.expires) {
    const result = getRazorpay().orders.all({ count: 1 })
      .then(() => process.env.RAZORPAY_KEY_ID.startsWith('rzp_live_') ? 'live' : 'test')
      .catch(() => 'unavailable');
    gatewayCheck = { result, expires: Date.now() + 600000 };
  }
  return gatewayCheck.result;
}

let initialization;
async function initialize(db) {
  if (!initialization) initialization = (async () => {
    // Preserve existing Atlas indexes, including unique token indexes and
    // custom TTLs. A different name or option can cause an index conflict.
    async function ensureIndex(name, key, options = {}) {
      const collection = db.collection(name);
      try {
        const indexes = await collection.listIndexes().toArray();
        if (indexes.some(index => JSON.stringify(index.key) === JSON.stringify(key) &&
            (!options.unique || index.unique))) return;
      } catch (error) {
        if (error.code !== 26) throw error; // Collection not created yet.
      }
      await collection.createIndex(key, options);
    }
    await Promise.all([
      ensureIndex('users', { email: 1 }, { unique: true, name: 'ptt_email_unique' }),
      ensureIndex('sessions', { token: 1 }, { unique: true }),
      ensureIndex('sessions', { expiresAt: 1 }, { expireAfterSeconds: 0 }),
      ensureIndex('presence', { expiresAt: 1 }, { expireAfterSeconds: 0 }),
      ensureIndex('limits', { expiresAt: 1 }, { expireAfterSeconds: 0 }),
      ensureIndex('payments', { status: 1, creditedAt: 1 }),
      ensureIndex('payments', { status: 1, refundDue: 1 }),
      ensureIndex('payments', { listingId: 1, status: 1, creditedAt: 1 }),
      ensureIndex('payments', { userId: 1, status: 1 }),
    ]);
  })().catch(err => { initialization = null; throw err; });
  return initialization;
}

async function rateLimited(db, key, max) {
  const bucket = Math.floor(Date.now() / 60000);
  const result = await db.collection('limits').findOneAndUpdate(
    { _id: key + ':' + bucket },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((bucket + 2) * 60000) } },
    { upsert: true, returnDocument: 'after' });
  return result.count > max;
}

// TTL deletion may lag, so both views filter against the same cutoff.
function activeBrowsers(db, at) {
  return db.collection('presence').countDocuments({ expiresAt: { $gt: new Date(at) } });
}

function json(data, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

async function totals(db) {
  const agg = await db.collection('contributions').aggregate([
    { $match: { status: { $nin: ['REFUNDED','REFUND_PENDING','REFUND_REVIEW'] } } },
    { $group: { _id: null, total: { $sum: '$amount' }, backers: { $sum: 1 } } },
  ]).toArray();
  const viewAgg = await db.collection('listings').aggregate([
    { $match: { status: { $nin: ['REJECTED', 'WITHDRAWN'] } } },
    { $group: { _id: null, views: { $sum: { $ifNull: ['$views', 0] } }, clicks: { $sum: { $ifNull: ['$clicks', 0] } }, count: { $sum: 1 } } },
  ]).toArray();
  const boostAgg = await db.collection('promotions').aggregate([
    { $group: { _id: null, total: { $sum: '$amount' } } },
  ]).toArray();
  const paidAgg = await db.collection('payouts').aggregate([
    { $group: { _id: null, total: { $sum: '$amount' } } },
  ]).toArray();
  const totalRaised = agg[0]?.total || 0;
  const now = new Date();
  const liveBattles = await db.collection('listings').countDocuments({
    status: { $nin: ['REJECTED', 'WITHDRAWN'] },
  });
  return {
    totalRaised,
    totalBackers: agg[0]?.backers || 0,
    totalViews: viewAgg[0]?.views || 0,
    totalClicks: viewAgg[0]?.clicks || 0,
    liveBattles,
    selfPaidTotal: totalRaised,
    donatedTotal: 0,
    donationCount: 0,
    totalBoosts: boostAgg[0]?.total || 0,
    creatorPool: 0,
    charityPool: 0,
    platformPool: totalRaised,
    split: SPLIT,
    paidOut: paidAgg[0]?.total || 0,
  };
}

/* ------------------------- handler ------------------------- */
async function handler(request, context) {
  const params = await context.params;
  const pathArr = params?.path || [];
  const path = '/' + pathArr.join('/');
  const method = request.method;
  const url = new URL(request.url);

  try {
    // Start Google login without Mongo — a closed Atlas client was blocking the redirect.
    if (path === '/auth/google' && method === 'GET') {
      if (!googleOAuthConfigured()) {
        return json({ error: 'Google login is not configured on the server.' }, 503);
      }
      const state = crypto.randomBytes(16).toString('hex');
      const redirectUri = googleRedirectUri(request);
      const params = new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid email profile',
        state,
        access_type: 'online',
        prompt: 'select_account',
      });
      const res = NextResponse.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
      res.cookies.set('g_oauth_state', state, {
        httpOnly: true,
        secure: request.url.startsWith('https://'),
        sameSite: 'lax',
        maxAge: 600,
        path: '/',
      });
      return res;
    }

    const db = await getDb();
    await initialize(db);

    if (method === 'POST' && ['/auth/login', '/auth/register'].includes(path)) {
      const ip = (request.headers.get('x-real-ip') || 'local').split(',')[0];
      if (await rateLimited(db, 'login:' + ip, 20)) return json({ error: 'Try again in a minute.' }, 429);
    }

    if (path === '/presence' && method === 'POST') {
      if (request.headers.get('x-ptt-presence') !== '1') return json({ error: 'Invalid request.' }, 400);
      const presence = db.collection('presence');
      const now = Date.now();
      const expiresAt = new Date(now + 60000);
      // A short-lived, server-issued browser cookie is shared by tabs. Never expose identifiers.
      const cookie = request.cookies.get('ptt_online')?.value;
      const known = /^[a-f0-9]{48}$/.test(cookie || '') &&
        (await presence.updateOne({ _id: cookie }, { $max: { expiresAt } })).matchedCount;
      const id = known ? cookie : crypto.randomBytes(24).toString('hex');
      if (!known) {
        const ip = request.headers.get('x-real-ip');
        if (ip && await rateLimited(db, 'presence:' + crypto.createHash('sha256').update(ip).digest('hex'), 60)) {
          return json({ error: 'Try again later.' }, 429);
        }
        await presence.insertOne({ _id: id, expiresAt });
      }
      const online = await activeBrowsers(db, now);
      const response = json({ online });
      response.cookies.set('ptt_online', id, {
        httpOnly: true, secure: url.protocol === 'https:', sameSite: 'strict', path: '/api/presence', maxAge: 120,
      });
      return response;
    }

    if (path === '/cron/updates' && method === 'GET') {
      const key = process.env.CRON_SECRET;
      if (!key || request.headers.get('authorization') !== 'Bearer ' + key) return json({ error: 'Unauthorized' }, 401);
      await processRefunds(db, {}, 100);
      after(async () => { await recoverGuests(db); });
      if (!process.env.SMTP_PASSWORD || process.env.VERCEL_ENV !== 'production') return json({ error: 'Mail disabled' }, 503);
      const result = await deliverUpdates(db, rankedCategory);
      return json(result, result.failed ? 502 : 200);
    }

    if (path === '/unsubscribe' && method === 'POST') {
      const ok = await unsubscribe(db, (await request.json())?.token);
      return json({ ok }, ok ? 200 : 400);
    }

    if (path === '/me/email-updates' && method === 'POST') {
      const user = await currentUser(db, request);
      if (!user) return json({ error: 'Please sign in.' }, 401);
      const { enabled } = await request.json();
      if (typeof enabled !== 'boolean') return json({ error: 'Choose on or off.' }, 400);
      if (enabled && !publicUser(user).emailVerified) return json({ error: 'Verify your email with Google first.' }, 403);
      await db.collection('users').updateOne({ id: user.id }, { $set: { emailUpdates: enabled } });
      return json({ enabled });
    }

    if (path === '/events' && method === 'GET') return json(await readEvents(db));

    if (path === '/health' && method === 'GET') {
      const topology = await db.command({ hello: 1 });
      const transactions = Boolean(topology.setName || topology.msg === 'isdbgrid');
      return json({ ok: true, transactions, payments: await gatewayHealth(), google: googleOAuthConfigured() });
    }
    if (path === '/admin/gateway' && method === 'GET') {
      const user = await currentUser(db, request);
      if (user?.role !== 'admin') return json({ error: 'Admin access only' }, 403);
      await getRazorpay().orders.all({ count: 1 });
      return json({ connected: true, live: process.env.RAZORPAY_KEY_ID.startsWith('rzp_live_') });
    }

    /* ---------- auth ---------- */
    if (path === '/auth/register' && method === 'POST') {
      const { name, email, password } = await request.json();
      if (typeof name !== 'string' || !name.trim() || name.length > 100 || typeof email !== 'string' || !/^\S+@\S+\.\S+$/.test(email.trim()) || typeof password !== 'string' || password.length > 256) return json({ error: 'name, email and password are required' }, 400);
      if (String(password).length < 6) return json({ error: 'Password must be at least 6 characters' }, 400);
      const em = String(email).trim().toLowerCase();
      if (isOwner(em) || em === retiredEmail) return json({ error: 'Use Google sign-in.' }, 403);
      const exists = await db.collection('users').findOne({ email: em });
      if (exists) return json({ error: 'An account with this email already exists. Please log in.' }, 409);
      const user = {
        id: uuidv4(), name: String(name).trim(), email: em,
        passwordHash: hashPassword(password), role: 'user', createdAt: new Date(),
      };
      await db.collection('users').insertOne(user);
      const token = await createSession(db, user.id);
      return json({ token, user: publicUser(user) });
    }

    if (path === '/auth/login' && method === 'POST') {
      const { email, password } = await request.json();
      const em = String(email || '').trim().toLowerCase();
      const user = await db.collection('users').findOne({ email: em });
      if (!user || isOwner(em) || em === retiredEmail || user.role === 'admin' || typeof password !== 'string' || password.length > 256 || !verifyPassword(password, user.passwordHash)) {
        return json({ error: 'Invalid email or password' }, 401);
      }
      const token = await createSession(db, user.id);
      return json({ token, user: publicUser(user) });
    }

    if (path === '/auth/google/callback' && method === 'POST') {
      if (!googleOAuthConfigured()) {
        return json({ error: 'Google login is not configured on the server.' }, 503);
      }
      const { code, state } = await request.json();
      const expected = readCookie(request, 'g_oauth_state');
      if (!code) return json({ error: 'Missing Google authorization code' }, 400);
      if (!state || !expected || state !== expected) {
        return json({ error: 'Google login state mismatch. Please try again.' }, 401);
      }
      const redirectUri = googleRedirectUri(request);
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: String(code),
          client_id: process.env.GOOGLE_CLIENT_ID,
          client_secret: process.env.GOOGLE_CLIENT_SECRET,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
        cache: 'no-store',
      });
      const tokenPayload = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokenPayload.access_token) {
        return json({ error: tokenPayload.error_description || 'Google did not accept this login. Check the redirect URI in Google Cloud.' }, 401);
      }
      const profileRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${tokenPayload.access_token}` },
        cache: 'no-store',
      });
      const profile = await profileRes.json().catch(() => ({}));
      if (!profileRes.ok) return json({ error: 'Could not read your Google profile' }, 401);
      const { ownerProof, ...out } = await upsertGoogleUser(db, profile);
      const res = json(out);
      if (ownerProof) res.cookies.set('ptt_owner', ownerProof, {
        httpOnly: true, secure: true, sameSite: 'strict', maxAge: 8 * 3600, path: '/api',
      });
      res.cookies.set('g_oauth_state', '', { httpOnly: true, maxAge: 0, path: '/' });
      return res;
    }

    if (path === '/auth/me' && method === 'GET') {
      const user = await currentUser(db, request);
      if (!user) return json({ error: 'Unauthorized' }, 401);
      return json({ user: publicUser(user) });
    }

    if (path === '/auth/logout' && method === 'POST') {
      const auth = request.headers.get('authorization') || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
      if (token) await db.collection('sessions').deleteOne({ token });
      const res = json({ ok: true });
      res.cookies.set('ptt_owner', '', { httpOnly: true, maxAge: 0, path: '/api' });
      return res;
    }

    /* ---------- public data ---------- */
    if (path === '/categories' && method === 'GET') {
      const counts = await db.collection('listings').aggregate([
        { $match: { status: { $nin: ['REJECTED', 'WITHDRAWN'] } } },
        { $group: { _id: '$category', count: { $sum: 1 } } },
      ]).toArray();
      const map = Object.fromEntries(counts.map(c => [c._id, c.count]));
      return json({ categories: CATEGORIES.map(c => ({ ...c, count: map[c.id] || 0 })) });
    }

    // GET /api/currencies -> supported currencies + region guess from edge headers
    if (path === '/currencies' && method === 'GET') {
      const h = request.headers;
      const country = (h.get('cf-ipcountry') || h.get('x-vercel-ip-country') || h.get('x-country-code') || h.get('x-geo-country') || '').toUpperCase();
      const detected = COUNTRY_CURRENCY[country] || null;
      return json({
        base: BASE_CURRENCY,
        country: country || null,
        detected,
        currencies: Object.values(CURRENCIES).map(c => ({
          code: c.code, symbol: c.symbol, name: c.name, rateToInr: c.rateToInr,
          chips: c.chips, zeroDecimal: !!c.zeroDecimal,
        })),
      });
    }

    if (path === '/plans' && method === 'GET') {
      return json({ plans: Object.values(PLANS), split: SPLIT, creatorSharePct: CREATOR_SHARE * 100 });
    }

    if (path === '/stats' && method === 'GET') {
      const t = await totals(db);
      const totalListings = await db.collection('listings').countDocuments({ status: { $nin: ['REJECTED', 'WITHDRAWN'] } });
      return json({
        ...t,
        totalListings,
        activeProfiles: totalListings,
        listingQuota: await listingQuota(db),
        minIncrement: MIN_INCREMENT,
        platformFeePct: PLATFORM_FEE_PCT * 100,
        battle: null,
      });
    }

    if (path === '/listings/quota' && method === 'GET') {
      return json(await listingQuota(db));
    }

    if (path === '/search' && method === 'GET') {
      const q = String(url.searchParams.get('q') || '').trim();
      const category = url.searchParams.get('category') || 'all';
      if (!q) return json({ listings: [], q: '' });
      const ranked = await rankedCategory(db, category);
      const needle = q.replace(/^@/, '').toLowerCase();
      const listings = ranked.filter(l => {
        const hay = [l.name, l.handle, l.displayName, l.tagline, l.website].join(' ').toLowerCase();
        return hay.includes(needle);
      });
      return json({ listings, q });
    }

    if (path === '/rankings' && method === 'GET') {
      const category = url.searchParams.get('category') || 'all';
      const limit = parseInt(url.searchParams.get('limit') || '50');
      const ranked = await rankedCategory(db, category);
      const rankings = ranked.slice(0, limit);
      const leaders = await supporters(db, rankings.filter(l => l.raised > 0).map(l => l.id), true);
      const byListing = new Map(leaders.map(l => [l._id, l.top]));
      for (const item of rankings) {
        const top = byListing.get(item.id);
        if (top) item.topBooster = { name: top.name, owner: top.owner };
      }
      return json({
        rankings,
        minIncrement: MIN_INCREMENT,
        battle: null,
      });
    }

    if (path === '/challenge/quote' && method === 'GET') {
      const category = url.searchParams.get('category') || 'instagram';
      const listingId = url.searchParams.get('listingId') || null;
      const targetRank = parseInt(url.searchParams.get('targetRank') || '1');
      const quote = await quoteChallenge(db, { category, listingId, targetRank });
      return json(quote);
    }

    if (path === '/hall-of-fame' && method === 'GET') {
      const items = await db.collection('hall_of_fame')
        .find({}, { projection: { _id: 0 } }).sort({ createdAt: -1 }).limit(12).toArray();
      return json({ hall: items });
    }

    if (path === '/trending/instagram' && method === 'GET') {
      const ranked = await rankedCategory(db, 'instagram');
      return json({ trending: ranked.slice(0, 6) });
    }

    // Public transparency: where the money goes
    if (path === '/impact' && method === 'GET') {
      const t = await totals(db);
      const disbursed = await db.collection('charity').aggregate([
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]).toArray();
      const recent = await db.collection('charity')
        .find({}, { projection: { _id: 0 } }).sort({ createdAt: -1 }).limit(10).toArray();
      const given = disbursed[0]?.total || 0;
      return json({
        totalRaised: t.totalRaised,
        creatorPool: t.creatorPool,
        charityPool: t.charityPool,
        platformPool: t.platformPool,
        charityGiven: given,
        charityRemaining: Math.max(0, t.charityPool - given),
        recent,
        split: SPLIT,
      });
    }

    if (path === '/activity' && method === 'GET') {
      const events = await db.collection('rank_events')
        .find({ withdrawn: { $ne: true } }, { projection: { _id: 0, backerName: 0 } }).sort({ recordedAt: -1 }).limit(20).toArray();
      return json({ activity: events });
    }

    if (path.startsWith('/listings/') && pathArr.length === 3 && pathArr[2] === 'backers' && method === 'GET') {
      const listingId = pathArr[1];
      const backers = await db.collection('contributions')
        .find({ listingId, status: { $nin: ['REFUNDED','REFUND_PENDING','REFUND_REVIEW'] } }, { projection: { _id: 0, amount: 1, createdAt: 1, kind: 1 } }).sort({ createdAt: -1 }).limit(20).toArray();
      return json({ backers });
    }

    if (path.startsWith('/listings/') && pathArr.length === 3 && (pathArr[2] === 'click' || pathArr[2] === 'view') && method === 'POST') {
      const listingId = pathArr[1];
      const field = pathArr[2] === 'click' ? 'clicks' : 'views';
      const listing = await db.collection('listings').findOne({ id: listingId, status: 'APPROVED' });
      if (!listing) return json({ error: 'listing not found' }, 404);
      await db.collection('listings').updateOne({ id: listingId }, { $inc: { [field]: 1 } });
      if (pathArr[2] === 'click') {
        await db.collection('rank_events').insertOne({
          id: uuidv4(), listingId, listingName: listing.name,
          eventType: 'SOCIAL_CLICK', amount: 0, recordedAt: new Date(),
        });
      }
      return json({ ok: true, id: listingId, [field]: (listing[field] || 0) + 1 });
    }

    if (pathArr.length === 3 && pathArr[0] === 'listings' && pathArr[2] === 'details') {
      const slug = pathArr[1];
      if (method === 'GET') {
        const listing = await publicPage(db, slug);
        return listing ? json({ listing }) : json({ error: 'This listing is unavailable.' }, 404);
      }
      if (method === 'PATCH') {
        const user = await currentUser(db, request);
        if (!user) return json({ error: 'Sign in to edit this page.' }, 401);
        const filter = { slug, ownerId: user.id, status: 'APPROVED' };
        const listings = db.collection('listings');
        const current = await listings.findOne(filter, { projection: { showcase: 1 } });
        if (!current) return json({ error: 'Only the listing owner can edit this page.' }, 403);
        if (await rateLimited(db, 'details:' + user.id, 15)) return json({ error: 'Try again in a minute.' }, 429);
        const input = await request.json();
        const revision = current.showcase?.revision || 0;
        const conflict = () => json({ error: 'This page changed. Reload before editing again.' }, 409);
        if (input?.revision !== revision) return conflict();
        const showcase = await prepareShowcase(input, current.showcase);
        const result = await listings.updateOne({ ...filter, _id: current._id,
          'showcase.revision': revision || { $exists: false } }, { $set: { showcase } });
        return result.modifiedCount ? json({ showcase }) : conflict();
      }
    }

    if (path.startsWith('/listings/') && pathArr.length === 2 && method === 'GET') {
      const listing = await db.collection('listings').findOne({ slug: pathArr[1], status: 'APPROVED' }, { projection: publicFields });
      if (!listing) return json({ error: 'Not found' }, 404);
      const [enriched] = await enrichListings(db, [listing]);
      return json({ listing: enriched });
    }

    /* ---------- profile picture import (keyless, marked UNVERIFIED) ---------- */
    if (path === '/import/profile' && method === 'POST') {
      const body = await request.json();
      const network = String(body.network || 'instagram').toLowerCase();
      let handle = String(body.handle || '').trim();
      // accept full URLs too
      handle = handle.replace(/^https?:\/\/(www\.)?(instagram|twitter|x|github|linkedin)\.com\/(in\/)?/i, '');
      handle = handle.replace(/^@/, '').replace(/\/.*$/, '').toLowerCase();
      if (!/^[a-z0-9._-]{1,40}$/.test(handle)) {
        return json({ error: 'Enter a valid handle, e.g. @yourname' }, 400);
      }
      const UNAVATAR_TOKEN = process.env.UNAVATAR_TOKEN || '';
      const supported = { instagram: 'instagram', x: 'x', twitter: 'x', github: 'github', youtube: 'youtube' };
      if (network === 'linkedin') {
        return json({
          error: 'LinkedIn blocks profile lookups by URL. Ask the owner to Sign in with LinkedIn (needs LinkedIn app keys) — or upload / paste a picture instead.',
          needsKeys: true, provider: 'linkedin',
        }, 422);
      }
      const provider = supported[network];
      if (!provider) return json({ error: 'Unsupported network' }, 400);
      if (provider === 'instagram' && !UNAVATAR_TOKEN) {
        return json({
          error: 'Instagram picture import needs credentials (Meta Instagram Graph app, or an avatar-proxy pro key). Upload or paste a picture for now.',
          needsKeys: true, provider: 'instagram',
        }, 422);
      }

      let imageUrl = `https://unavatar.io/${provider}/${encodeURIComponent(handle)}?fallback=false`;
      if (UNAVATAR_TOKEN) imageUrl += `&token=${encodeURIComponent(UNAVATAR_TOKEN)}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9000);
      try {
        const probe = await fetch(imageUrl, { signal: controller.signal, redirect: 'follow', cache: 'no-store' });
        clearTimeout(timer);
        const ct = probe.headers.get('content-type') || '';
        if (!probe.ok || !ct.startsWith('image/')) {
          return json({ error: `No public picture found for @${handle} on ${network}. Upload or paste an image instead.` }, 422);
        }
        return json({
          ok: true, network, handle, imageUrl: imageUrl.split('&token=')[0],
          verified: false,
          source: 'public-avatar-proxy',
          note: 'Unverified public picture. Connect the official API for a verified badge.',
        });
      } catch (e) {
        clearTimeout(timer);
        return json({ error: 'Could not fetch that picture right now. Upload or paste an image instead.' }, 502);
      }
    }

    if (path === '/listings' && method === 'POST') {
      const body = await request.json();
      const user = await currentUser(db, request);
      if (!user) return json({ error: 'Log in to start trending.' }, 401);
      const { type = 'PROFILE', name, tagline, description, logo, website, category, socials, contactEmail, image, network, handle, displayName } = body;
      if (typeof name !== 'string' || !name.trim() || name.length > 100 || !CATEGORIES.some(c => c.id === category) ||
          [type, tagline, description, logo, website, contactEmail, image, network, handle, displayName].some(v => v != null && typeof v !== 'string') ||
          (image && !/^(https?:\/\/|data:image\/(jpeg|png|webp);base64,)/i.test(image)) || (image || '').length > 300000 ||
          (website && /^(?!https?:)[a-z]+:/i.test(website))) return json({ error: 'Invalid profile details.' }, 400);
      const existing = await db.collection('listings').findOne({ ownerId: user.id, category, status: { $nin: ['REJECTED', 'WITHDRAWN'] } }, { projection: publicFields });
      if (existing) {
        const ranked = await rankedCategory(db, category);
        const mine = ranked.find(l => l.id === existing.id) || { ...existing, rank: null };
        const quote = await quoteChallenge(db, { category, listingId: existing.id, targetRank: 1 });
        return json({ listing: mine, existing: true, quote, quota: await listingQuota(db) });
      }
      const quota = await listingQuota(db);
      if (!quota.freeOpen) {
        return json({
          error: 'Free listing slots are full.',
          code: 'FREE_SLOTS_FULL',
          quota,
        }, 402);
      }
      const showcase = body.showcase ? await prepareShowcase(body.showcase) : undefined;
      const cleanHandle = String(handle || name || '').replace(/^@/, '').replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/\/.*$/, '');
      const listing = {
        id: uuidv4(), type, name, slug: slugify(name), ...(showcase && { showcase }),
        displayName: displayName || name,
        tagline: tagline || '', description: description || tagline || '',
        logo: logo || '🔥', website: website || ((!network || network === 'instagram') && cleanHandle ? `https://instagram.com/${cleanHandle}` : ''),
        image: image || '',
        network: network || 'instagram',
        handle: cleanHandle,
        imageVerified: false,
        contactEmail: contactEmail || user.email || '',
        category, socials: socials || {},
        status: 'APPROVED', verified: false, foundingBadge: quota.freeOpen,
        ownerId: user.id,
        totalRaised: 0, backers: 0, connects: 0,
        views: 0, clicks: 0, timesOvertaken: 0, highestRank: null, numberOneMs: 0,
        createdAt: new Date(),
      };
      await db.collection('listings').insertOne(listing);
      await db.collection('rank_events').insertOne({
        id: uuidv4(), listingId: listing.id, listingName: listing.name,
        eventType: 'ENTERED', amount: 0, backerName: listing.name, recordedAt: new Date(),
      });
      const snap = await rankSnapshot(db, listing);
      if (listing.status === 'APPROVED') notifyAfterResponse(db);
      const quote = await quoteChallenge(db, { category, listingId: listing.id, targetRank: 1 });
      return json({
        listing: {
          ...listing, showcase: undefined,
          raised: 0,
          score: 0,
          newRank: snap.rank,
          ...snap,
        },
        quote,
        quota: await listingQuota(db),
      });
    }

    if (method === 'POST' && ['/guest/boost/order','/guest/boost/verify','/guest/boost/check'].includes(path)) {
      if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json') ||
          request.headers.get('sec-fetch-site') === 'cross-site') return json({error:'Invalid request.'},400);
      const body = await request.json();
      if (!body || typeof body !== 'object') return json({error:'Invalid request.'},400);
      const create = path === '/guest/boost/order';
      const check = path === '/guest/boost/check';
      const ip = (request.headers.get('x-real-ip') || 'local').split(',')[0];
      if (await rateLimited(db, path+':'+ip, create ? 12 : 30)) return json({error:'Try again in a minute.'},429);
      // A guest cookie is only valid for these endpoints. It grants no login,
      // wallet access, public identity or listing management permissions.
      let key = request.cookies.get('ptt_guest')?.value;
      if (!/^[a-f0-9]{64}$/.test(key || '')) {
        if (check) return json({checked:0,receipts:[]});
        if (!create) return json({error:'Return to the browser where you started checkout.'},401);
        key = crypto.randomBytes(32).toString('hex');
      }
      const guest = {id:'guest:'+crypto.createHash('sha256').update(key).digest('hex'), name:'Anonymous', guest:true};
      if (await rateLimited(db, path+':'+guest.id, check ? 4 : 12)) return json({error:'Try again in a minute.'},429);
      if (check && (typeof body.listingId !== 'string' || !/^[\w-]{1,128}$/.test(body.listingId))) {
        return json({error:'Choose a listing.'},400);
      }
      const result = create ? await createOrder(db, guest, body, false, quoteChallenge)
        : check ? await reconcile(db, guest, body.listingId)
        : await verifyOrder(db, guest, body, false);
      if ((result.success && !result.duplicate) || result.receipts?.some(r=>!r.duplicate)) notifyAfterResponse(db);
      const response = json(result);
      if (create) response.cookies.set('ptt_guest', key, {
        httpOnly:true, secure:url.protocol==='https:', sameSite:'lax', path:'/api/guest/boost', maxAge:30*86400,
      });
      return response;
    }

    if (method === 'POST' && ['/create-order', '/verify-payment', '/me/wallet/topup',
      '/me/wallet/topup/verify', '/me/payments/reconcile'].includes(path)) {
      const user = await currentUser(db, request);
      if (!user) return json({ error: 'Please sign in.' }, 401);
      const recovery = path === '/me/payments/reconcile';
      if (await rateLimited(db, path + ':' + user.id, recovery ? 3 : 20)) {
        return json({ error: 'Try again in a minute.' }, 429);
      }
      if (recovery) {
        const result = await reconcile(db, user);
        result.refundsChecked = await processRefunds(db, { userId: user.id }, 5);
        if (result.receipts.some(r => r.listingId && !r.duplicate)) notifyAfterResponse(db);
        return json(result);
      }
      const body = await request.json();
      if (!body || typeof body !== 'object') return json({ error: 'Invalid request.' }, 400);
      const topup = path.startsWith('/me/wallet/');
      const result = path === '/create-order' || path === '/me/wallet/topup'
        ? await createOrder(db, user, body, topup, quoteChallenge)
        : await verifyOrder(db, user, body, topup);
      if (!topup && result.success && !result.duplicate) notifyAfterResponse(db);
      return json(result);
    }

    /* ---------- what does it cost to grab #1 / the next rank ---------- */
    if (path === '/rank-target' && method === 'GET') {
      const listingId = url.searchParams.get('listingId');
      const targetRank = parseInt(url.searchParams.get('targetRank') || '1');
      if (!listingId) return json({ error: 'listingId required' }, 400);
      const listing = await db.collection('listings').findOne({ id: listingId, status: 'APPROVED' });
      if (!listing) return json({ error: 'listing not found' }, 404);
      const quote = await quoteChallenge(db, { category: listing.category, listingId, targetRank });
      const snap = await rankSnapshot(db, listing);
      return json({
        listingId, category: listing.category,
        currentRank: snap.rank,
        ...snap,
        ...quote,
        toBeatTop: quote.minBid,
        isTop: snap.isTop,
      });
    }

    /* ---------- connect (requires login) ---------- */
    if (path === '/connect' && method === 'POST') {
      const user = await currentUser(db, request);
      if (!user) return json({ error: 'LOGIN_REQUIRED' }, 401);
      const { listingId, message } = await request.json();
      if (typeof listingId !== 'string') return json({ error: 'Invalid listing.' }, 400);
      const listing = await db.collection('listings').findOne({ id: listingId }, { projection: { _id: 0, showcase: 0 } });
      if (!listing) return json({ error: 'listing not found' }, 404);
      await db.collection('connect_requests').insertOne({
        id: uuidv4(), listingId, listingName: listing.name, userId: user.id,
        userName: user.name, userEmail: user.email, message: (message || '').slice(0, 300),
        status: 'OPEN', createdAt: new Date(),
      });
      await db.collection('listings').updateOne({ id: listingId }, { $inc: { connects: 1 } });
      return json({
        ok: true,
        contact: {
          name: listing.name,
          website: listing.website || '',
          email: listing.allowContact === true ? listing.contactEmail : '',
          socials: listing.socials || {},
        },
      });
    }

    if (method === 'POST' && pathArr.length === 3 && pathArr[0] === 'listings' && pathArr[2] === 'withdraw') {
      const user = await currentUser(db, request);
      if (!user) return json({ error: 'Sign in to remove your listing.' }, 401);
      const listingId = pathArr[1];
      if ((await request.json())?.confirm !== listingId) return json({error: 'Confirm removal and refunds.'}, 400);
      if (await rateLimited(db, 'withdraw:' + user.id, 10)) return json({error: 'Try again in a minute.'}, 429);
      const result = await withdraw(db, user.id, listingId);
      after(async () => { await processRefunds(db, {listingId}, 100); });
      return json(result);
    }

    /* ---------- user dashboard ---------- */
    if (path === '/me/boost-identities' && method === 'GET') {
      const user = await currentUser(db, request);
      if (!user) return json({ error: 'Unauthorized' }, 401);
      return json({ choices: await boosterChoices(db, user) });
    }
    if (path === '/me/listings' && method === 'GET') {
      const user = await currentUser(db, request);
      if (!user) return json({ error: 'Unauthorized' }, 401);
      const listings = await db.collection('listings').find({ ownerId: user.id, status: { $ne: 'WITHDRAWN' } }, { projection: { _id: 0, showcase: 0 } }).toArray();
      const enriched = await attachRanks(db, await enrichListings(db, listings));
      const withStats = await Promise.all(enriched.map(async l => {
        const views = l.views || 0;
        const clicks = l.clicks || 0;
        const holdMs = (l.numberOneMs || 0) + (l.numberOneSince ? Math.max(0, Date.now() - new Date(l.numberOneSince).getTime()) : 0);
        return {
          ...l,
          ...await withdrawalWindow(db, l),
          clickRate: views > 0 ? Math.round((clicks / views) * 1000) / 10 : 0,
          timeAtNumberOneMs: holdMs,
        };
      }));
      return json({ listings: withStats });
    }

    if (path === '/me/notifications' && method === 'GET') {
      const user = await currentUser(db, request);
      if (!user) return json({ error: 'Unauthorized' }, 401);
      const items = await db.collection('notifications')
        .find({ userId: user.id }, { projection: { _id: 0 } }).sort({ createdAt: -1 }).limit(20).toArray();
      return json({ notifications: items, unread: items.filter(n => !n.read).length });
    }

    if (path === '/me/notifications/read' && method === 'POST') {
      const user = await currentUser(db, request);
      if (!user) return json({ error: 'Unauthorized' }, 401);
      const body = await request.json().catch(() => ({}));
      const q = { userId: user.id, read: false };
      if (body.id) q.id = body.id;
      await db.collection('notifications').updateMany(q, { $set: { read: true } });
      return json({ ok: true });
    }

    if (path === '/me/investments' && method === 'GET') {
      const user = await currentUser(db, request);
      if (!user) return json({ error: 'Unauthorized' }, 401);
      const items = await db.collection('contributions')
        .find({ userId: user.id }, { projection: { _id: 0 } }).sort({ createdAt: -1 }).toArray();
      const invested = items.filter(i => !i.status?.startsWith('REFUND')).reduce((s, i) => s + i.amount, 0);
      return json({ investments: items, invested });
    }

    /* ---------- wallet ---------- */
    if (path === '/me/wallet' && method === 'GET') {
      const user = await currentUser(db, request);
      if (!user) return json({ error: 'Unauthorized' }, 401);
      return json({ balance: user.verifiedBalance || 0, legacyBalance: user.walletBalance || 0, userId: user.id });
    }

    /* ---------- admin ---------- */
    if (path.startsWith('/admin')) {
      const user = await currentUser(db, request);
      if (!user) return json({ error: 'Unauthorized' }, 401);
      if (user.role !== 'admin') return json({ error: 'Admin access only' }, 403);

      if (path === '/admin/presence' && method === 'GET') {
        const at = Date.now();
        return json({ online: await activeBrowsers(db, at), at });
      }

      if (path === '/admin/events' && method === 'POST') {
        const result = await updateEvent(db, await request.json(), user.id);
        notifyAfterResponse(db);
        return json(result);
      }

      if (path === '/admin/overview' && method === 'GET') {
        const t = await totals(db);
        const now = new Date();
        const [totalListings, pending, rejected, users, connects, activePromos] = await Promise.all([
          db.collection('listings').countDocuments({}),
          db.collection('listings').countDocuments({ status: 'PENDING' }),
          db.collection('listings').countDocuments({ status: 'REJECTED' }),
          db.collection('users').countDocuments({}),
          db.collection('connect_requests').countDocuments({}),
          db.collection('promotions').countDocuments({ endAt: { $gt: now } }),
        ]);
        const charityAgg = await db.collection('charity').aggregate([
          { $group: { _id: null, total: { $sum: '$amount' } } },
        ]).toArray();
        const charityGiven = charityAgg[0]?.total || 0;
        const recent = await db.collection('contributions')
          .find({}, { projection: { _id: 0 } }).sort({ createdAt: -1 }).limit(15).toArray();
        const refunds = await db.collection('payments').find({
          $or: [{status: {$in: ['REFUND_PENDING','REFUND_REVIEW']}}, {status:'REFUND_CHECK', refundErrors:{$gt:0}}],
        }, {projection:{_id:0,id:1,providerRef:1,listingName:1,amount:1,status:1,refundErrors:1}})
          .sort({refundErrors:-1, withdrawnAt:1}).limit(100).toArray();
        const topRaw = await db.collection('listings').find({status:'APPROVED'}, { projection: { _id: 0, showcase: 0 } })
          .sort({ totalRaised: -1 }).limit(8).toArray();
        const top = await enrichListings(db, topRaw);
        return json({
          ...t, totalListings, pending, rejected, users, connects, activePromos,
          charityGiven, charityRemaining: Math.max(0, t.charityPool - charityGiven),
          creatorSharePct: CREATOR_SHARE * 100, recent, top, refunds,
        });
      }

      if (path === '/admin/listings' && method === 'GET') {
        const status = url.searchParams.get('status');
        const q = status && status !== 'all' ? { status } : {};
        const raw = await db.collection('listings').find(q, { projection: { _id: 0, showcase: 0 } })
          .sort({ totalRaised: -1 }).limit(200).toArray();
        return json({ listings: await enrichListings(db, raw) });
      }

      if (path.startsWith('/admin/listings/') && (method === 'PATCH' || method === 'PUT')) {
        const id = pathArr[2];
        const body = await request.json();
        const set = {};
        if (body.status && !['APPROVED','REJECTED','PENDING'].includes(body.status)) return json({ error: 'Invalid status.' }, 400);
        if (body.status) set.status = body.status;
        if (typeof body.verified === 'boolean') set.verified = body.verified;
        if (typeof body.featured === 'boolean') set.featured = body.featured;
        if (!Object.keys(set).length) return json({ error: 'nothing to update' }, 400);
        const edit = await db.collection('listings').updateOne({ id, status: { $ne: 'WITHDRAWN' } }, { $set: set });
        if (!edit.matchedCount) return json({error:'Listing unavailable.'},409);
        const listing = await db.collection('listings').findOne({ id }, { projection: { _id: 0, showcase: 0 } });
        return json({ listing });
      }

      if (path.startsWith('/admin/listings/') && method === 'DELETE') {
        await db.collection('listings').updateOne({ id: pathArr[2], status: { $ne: 'WITHDRAWN' } }, { $set: { status: 'REJECTED' } });
        return json({ ok: true });
      }

      if (path === '/admin/contributions' && method === 'GET') {
        const items = await db.collection('contributions')
          .find({}, { projection: { _id: 0 } }).sort({ createdAt: -1 }).limit(100).toArray();
        return json({ contributions: items });
      }

      if (path === '/admin/users' && method === 'GET') {
        const users = await db.collection('users').find({}, { projection: { _id: 0, passwordHash: 0 } })
          .sort({ createdAt: -1 }).limit(200).toArray();
        return json({ users });
      }

      if (path === '/admin/connects' && method === 'GET') {
        const items = await db.collection('connect_requests')
          .find({}, { projection: { _id: 0 } }).sort({ createdAt: -1 }).limit(100).toArray();
        return json({ connects: items });
      }

      if (path === '/admin/charity' && method === 'GET') {
        const t = await totals(db);
        const items = await db.collection('charity').find({}, { projection: { _id: 0 } })
          .sort({ createdAt: -1 }).limit(100).toArray();
        const given = items.reduce((s, i) => s + i.amount, 0);
        return json({
          charityPool: t.charityPool,
          charityGiven: given,
          charityRemaining: Math.max(0, t.charityPool - given),
          items, split: SPLIT,
        });
      }



      if (path === '/admin/payouts' && method === 'GET') {
        const raw = await db.collection('listings').find({ totalRaised: { $gt: 0 } }, { projection: { _id: 0, showcase: 0 } })
          .sort({ totalRaised: -1 }).limit(200).toArray();
        const enriched = await enrichListings(db, raw);
        const rows = enriched.map(l => ({
          listingId: l.id, name: l.name, logo: l.logo, category: l.category,
          raised: l.raised, share: l.creatorShare, paidOut: l.paidOut,
          due: Math.max(0, l.creatorShare - l.paidOut),
        }));
        const history = await db.collection('payouts').find({}, { projection: { _id: 0 } })
          .sort({ createdAt: -1 }).limit(50).toArray();
        return json({ payouts: rows, history, creatorSharePct: CREATOR_SHARE * 100 });
      }


    }

    return json({ error: 'Not found', path }, 404);
  } catch (err) {
    if (method === 'GET' && isTopologyClosed(err) && !context._mongoRetry) {
      context._mongoRetry = true;
      resetMongo();
      return handler(request, context);
    }
    if (err instanceof SyntaxError) return json({ error: 'Invalid JSON.' }, 400);
    if (err.publicMessage) return json({ error: err.publicMessage }, err.status);
    if (err.code === 11000) return json({ error: 'Record already exists. Please refresh.' }, 409);
    console.error('API error', err.name, err.code);
    return json({ error: 'Service unavailable. Please try again.' }, 503);
  }
}

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const DELETE = handler;
export const PATCH = handler;
