import { randomBytes, randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';
import { readEvents } from './events.mjs';

const site = 'https://www.paytotrend.com';
const sender = 'support@paytotrend.com';
const hour = 3600000;
const eligible = {
  $or: [{ provider: 'google' }, { emailVerified: true }],
  emailUpdates: { $ne: false }, disabled: { $ne: true }, banned: { $ne: true },
};
const date = ms => new Date(ms).toLocaleString('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
}) + ' IST';

export function validRecipient(email) {
  return typeof email === 'string' && email.length <= 254 &&
    /^[a-z0-9_+.-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email) &&
    !/@(example\.(com|org|net)|donatecolab\.com|.*\.(invalid|test|localhost|example))$/i.test(email);
}

// Compare only positions in the same round. A new round resets its standings.
export function composeUpdate(profiles, events, prior, token) {
  const ranks = {};
  const lines = [];
  let down = false, changed = false;
  function add(key, label, rank) {
    const old = prior?.ranks?.[key];
    ranks[key] = rank;
    if (old !== rank) changed = true;
    if (old < rank) down = true;
    lines.push(label + '  #' + rank + (old && old !== rank ? ' (previously #' + old + ')' : ''));
  }
  for (const p of profiles) {
    const title = String(p.name).replace(/[\r\n\t]/g, ' ').slice(0,70);
    add('category:' + p.id + ':' + p.category, title + ' · ' + p.category, p.position);
    for (const e of events) {
      const position = e.positions.get(p.id);
      if (position) add(e.kind + ':' + e.from + ':' + p.id, title + ' · ' + e.title, position);
    }
  }
  const rounds = events.map(e => [e.kind, e.from, e.end, e.state]).map(row => row.join('/')).join('|');
  if (!changed && (!events.length || rounds === prior?.rounds)) return null;
  const schedule = events.map(e => e.title + (e.state === 'scheduled' ? ' starts ' + date(e.from) :
    e.state === 'ended' ? ' ended ' + date(e.end) : ' ends ' + date(e.end)));
  const subject = down ? 'You’ve been overtaken on PayToTrend' :
    lines.length ? 'Your PayToTrend standings' : 'Your PayToTrend event update';
  const text = [
    lines.length ? 'Your leaderboard positions\n' + lines.join('\n') : '',
    schedule.length ? 'Weekly and monthly events\n' + schedule.join('\n') : '',
    'View live standings\n' + site + '/#events',
    'You’re receiving this update because you have a PayToTrend account.\nUnsubscribe from rank and event updates\n' + site + '/unsubscribe#' + token,
  ].filter(Boolean).join('\n\n');
  return { subject, text, snapshot: { ranks, rounds } };
}

export async function unsubscribe(db, token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return false;
  const record = await db.collection('mail_state').findOne({ token });
  if (!record) return false;
  await db.collection('users').updateOne({ id: record._id }, { $set: { emailUpdates: false } });
  return true;
}

function transport() {
  return nodemailer.createTransport({
    host: 'smtp.hostinger.com', port: 465, secure: true,
    auth: { user: sender, pass: process.env.SMTP_PASSWORD },
    pool: true, maxConnections: 1, connectionTimeout: 8000, greetingTimeout: 8000,
    socketTimeout: 12000, disableFileAccess: true, disableUrlAccess: true,
  });
}

// One worker across Vercel instances. A crashed worker releases its lease automatically.
// Unsent changes remain detectable on subsequent runs, including the daily catch-up.
export async function deliverUpdates(db, rankedCategory, mailer = transport()) {
  const state = db.collection('mail_state');
  const jobs = db.collection('mail_jobs');
  const owner = randomUUID();
  const start = Date.now();
  const result = { eligible: 0, sent: 0, failed: 0, deferred: 0 };
  await jobs.updateOne({ _id: 'worker' }, { $setOnInsert: { until: 0 } }, { upsert: true });
  const lock = await jobs.updateOne({ _id: 'worker', until: { $lte: start } },
    { $set: { owner, until: start + 120000 } });
  if (!lock.modifiedCount) return { busy: true };
  try {
    const [users, listings, board, history] = await Promise.all([
      db.collection('users').find(eligible, { projection: { id: 1, email: 1 } }).toArray(),
      rankedCategory(db, 'all'), readEvents(db, 2147483647), state.find({}).toArray(),
    ]);
    const events = board.events.filter(e => e.state !== 'off').map(e => ({
      ...e, positions: new Map(e.leaders.map((l, i) => [l.id, i + 1])),
    }));
    const byOwner = new Map(), counts = new Map();
    for (const p of listings) {
      const position = (counts.get(p.category) || 0) + 1;
      counts.set(p.category, position);
      if (!byOwner.has(p.ownerId)) byOwner.set(p.ownerId, []);
      byOwner.get(p.ownerId).push({ ...p, position });
    }
    const previous = new Map(history.map(doc => [doc._id, doc]));
    const seen = new Set();
    const cutoff = start - 24 * hour;
    const attempts = (await jobs.findOne({ _id: 'worker' })).attempts || [];
    let budget = Math.max(0, 90 - attempts.filter(ms => ms > cutoff).length);
    users.sort((a,b) => (previous.get(a.id)?.attempt || 0) - (previous.get(b.id)?.attempt || 0));
    for (const user of users) {
      if (!user.id || !validRecipient(user.email) || seen.has(user.email.toLowerCase())) continue;
      seen.add(user.email.toLowerCase());
      result.eligible++;
      const prior = previous.get(user.id);
      const token = prior?.token || randomBytes(32).toString('hex');
      const update = composeUpdate(byOwner.get(user.id) || [], events, prior, token);
      if (!update) continue;
      if (start - prior?.attempt < hour || !budget || Date.now() - start > 35000 || result.failed >= 2) {
        result.deferred++;
        continue;
      }
      if (!await db.collection('users').findOne({ ...eligible, id: user.id, email: user.email })) continue;
      const attempt = Date.now();
      const claim = await jobs.updateOne({ _id: 'worker', owner },
        { $push: { attempts: { $each: [attempt], $slice: -90 } } });
      if (!claim.matchedCount) break;
      budget--;
      await state.updateOne({ _id: user.id }, { $set: { token, attempt } }, { upsert: true });
      try {
        const receipt = await mailer.sendMail({
          from: 'PayToTrend <' + sender + '>', to: user.email, subject: update.subject, text: update.text,
        });
        if (!receipt.accepted?.length) throw new Error('Rejected');
      } catch (error) {
        result.failed++;
        result.failureCode = error.code || 'SMTP';
        continue;
      }
      await state.updateOne({ _id: user.id }, { $set: { ...update.snapshot, sentAt: new Date() } });
      result.sent++;
    }
    return result;
  } finally {
    mailer.close();
    await jobs.updateOne({ _id: 'worker', owner }, { $set: { until: 0, lastRun: new Date(), result } });
  }
}
