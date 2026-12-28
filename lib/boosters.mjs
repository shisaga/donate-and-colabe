// Only offer identifiers already associated with this signed-in account.
// Instagram handles are self-listed. We do not claim Meta has verified them.
export async function boosterChoices(db, user) {
  const choices = [];
  const name = typeof user.name === 'string' ? user.name.trim() : '';
  if (/^[\p{L}\p{M}][\p{L}\p{M} .’'-]{0,59}$/u.test(name)) choices.push(name);
  const profiles = await db.collection('listings').find({
    ownerId: user.id, network: 'instagram', status: 'APPROVED',
  }, { projection: { handle: 1 } }).toArray();
  for (const {handle} of profiles) {
    if (typeof handle === 'string' && /^(?!.*\.\.)[\w](?:[\w.]{0,28}[\w])?$/.test(handle)) {
      choices.push('@' + handle);
    }
  }
  return [...new Set(choices)];
}

// Private and public boosts stay separate even if someone changes their choice.
// The latest public name represents that account's accumulated public boosts.
export async function supporters(db, ids, leadersOnly = false) {
  if (!ids.length) return [];
  return db.collection('payments').aggregate([
    { $match: { listingId: { $in: ids }, version: 2, provider: { $in: ['RAZORPAY', 'WALLET'] },
      status: 'SUCCESS', kind: { $in: ['FAN', 'SELF_PAY'] }, creditedAt: { $type: 'date' },
      amount: { $gt: 0 }, userId: { $type: 'string' } } },
    { $sort: { creditedAt: 1, _id: 1 } },
    { $group: {
      _id: { listing: '$listingId', payer: '$userId', public: { $gt: [{ $ifNull: ['$publicBooster', ''] }, ''] } },
      name: { $last: { $ifNull: ['$publicBooster', ''] } },
      amount: { $sum: '$amount' }, reached: { $last: '$creditedAt' },
      owner: { $last: { $eq: ['$kind', 'SELF_PAY'] } },
    } },
    { $sort: { amount: -1, reached: 1, '_id.payer': 1 } },
    { $project: { _id: 0, listingId: '$_id.listing', name: 1, owner: 1, amount: 1 } },
    ...(leadersOnly ? [{ $group: { _id: '$listingId', top: { $first: '$$ROOT' } } }] : []),
  ]).toArray();
}
