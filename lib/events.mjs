import { fail } from './settlement.mjs';

const WEEK = 7 * 86400000;
const IST = 330 * 60000;
export const titles = { weekly: 'Weekly Champion', monthly: 'Monthly Legend' };

// Always derive each month from the original day, so Jan 31 -> Feb 28 -> Mar 31.
function boundary(kind, anchor, index) {
  if (kind === 'weekly') return anchor + index * WEEK;
  const date = new Date(anchor + IST);
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + index + 1, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()));
  return date.getTime() - IST;
}

export function getRound(kind, series, now) {
  if (series.start == null) return { state: 'off', previous: series.previous };
  const { start, until } = series;
  const at = Math.min(now, (until ?? Infinity) - 1);
  const a = new Date(start + IST), b = new Date(at + IST);
  let n = kind === 'weekly' ? Math.floor((at - start) / WEEK) :
    (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth();
  if (boundary(kind, start, n) > at) n--;
  n = Math.max(0, n);
  const from = boundary(kind, start, n);
  const end = Math.min(boundary(kind, start, n + 1), until ?? Infinity);
  const previous = n ? { from: boundary(kind, start, n - 1), end: from } : series.previous;
  const state = now < from ? 'scheduled' : now >= end ? 'ended' : 'live';
  return { state, from, end, previous };
}

export function changeRound(kind, series, command, now) {
  const round = getRound(kind, series, now);
  const { action, start } = command;
  if (command.revision !== series.revision || (round.from ?? null) !== command.from ||
      command.state !== round.state) fail(409, 'This event changed. Refresh before editing.');
  const next = { ...series, revision: series.revision + 1 };
  if (action === 'schedule' && ['off', 'ended', 'scheduled'].includes(round.state)) {
    if (start !== null && (!Number.isSafeInteger(start) || start <= now || start > now + 366 * 86400000))
      fail(400, 'Choose a future start within one year.');
    if (round.state === 'ended') next.previous = { from: round.from, end: round.end };
    return { ...next, start: start ?? now, until: null };
  }
  if (action === 'cancel' && round.state === 'scheduled') return { ...next, start: null, until: null };
  if (round.state === 'live') {
    if (action === 'stopRenewal') return { ...next, until: round.end };
    if (action === 'renew') return { ...next, until: null };
    if (action === 'end' && now > round.from) return { ...next, until: now };
  }
  fail(400, 'Action unavailable for this event.');
}

async function settings(db) {
  const config = db.collection('event_settings');
  const key = { _id: 'series' };
  const current = await config.findOne(key);
  if (current) return current;
  const initial = { start: Date.now(), until: null, revision: 0 };
  return config.findOneAndUpdate(key, { $setOnInsert: { weekly: initial, monthly: initial } },
    { upsert: true, returnDocument: 'after' });
}

export async function liveAtCredit(db, session, now) {
  const config = await db.collection('event_settings').findOne({ _id: 'series' }, { session });
  return !!config && Object.keys(titles).some(kind => getRound(kind, config[kind], now.getTime()).state === 'live');
}

export async function updateEvent(db, command, userId) {
  const kind = command?.kind;
  if (kind !== 'weekly' && kind !== 'monthly') fail(400, 'Choose a weekly or monthly event.');
  const config = await settings(db);
  const now = Date.now();
  const next = changeRound(kind, config[kind], command, now);
  const result = await db.collection('event_settings').updateOne(
    { _id: 'series', [kind + '.revision']: config[kind].revision },
    { $set: { [kind]: next }, $push: { changes: { $each: [
      { kind, action: command.action, userId, at: now, series: next }
    ], $slice: -100 } } });
  if (!result.modifiedCount) fail(409, 'Another edit was saved. Refresh before editing.');
  return { ok: true };
}

// Settlement records one successful payment per boost, even on callback retries.
// Independent half-open windows allow the same boost to appear on both boards.
async function scores(db, round, limit) {
  if (!round) return [];
  return db.collection('payments').aggregate([
    { $match: { version: 2, status: 'SUCCESS', kind: { $in: ['FAN', 'SELF_PAY'] },
      provider: { $in: ['RAZORPAY', 'WALLET'] }, amount: { $gt: 0 },
      creditedAt: { $gte: new Date(round.from), $lt: new Date(round.end) } } },
    { $group: { _id: '$listingId', score: { $sum: '$amount' }, reached: { $max: '$creditedAt' } } },
    { $sort: { score: -1, reached: 1, _id: 1 } },
    { $lookup: { from: 'listings', localField: '_id', foreignField: 'id', as: 'profile' } },
    { $unwind: '$profile' },
    { $match: { 'profile.status': 'APPROVED' } },
    { $limit: limit },
    { $project: { _id: 0, id: '$_id', score: 1, name: '$profile.name',
      category: '$profile.category', image: '$profile.image' } },
  ]).toArray();
}

export async function readEvents(db, limit = 10) {
  const config = await settings(db);
  const now = Date.now();
  const events = await Promise.all(Object.keys(titles).map(async kind => {
    const series = config[kind];
    const round = getRound(kind, series, now);
    const [leaders, previous] = await Promise.all([
      scores(db, ['live','ended'].includes(round.state) ? round : null, limit),
      scores(db, round.previous, 1),
    ]);
    return { kind, title: titles[kind], revision: series.revision,
      renew: series.until == null && series.start != null, ...round,
      leaders, winner: previous[0] || null };
  }));
  return { now, events };
}
