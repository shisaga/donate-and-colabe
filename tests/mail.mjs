import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { deliverUpdates, unsubscribe, validRecipient } from '../lib/mail.mjs';

for (const email of ['a@b.test', 'a@example.org', 'a@b.in,other@example.com', 'a@b.com\nbcc:evil']) {
  assert.equal(validRecipient(email), false);
}
const client = new MongoClient('mongodb://127.0.0.1:' + Number(process.env.TEST_MONGO_PORT || 27197));
const db = client.db('ptt_mail_' + randomUUID().replaceAll('-', ''));
const sent = [];
// No SMTP connection. Every send in this test terminates in this array.
const fake = { sendMail: async msg => {
  sent.push(msg);
  return { accepted: [msg.to] };
}, close() {} };
const profiles = [
  { id: '1', ownerId: 'a', name: 'A', category: 'artists', status: 'APPROVED' },
  { id: '2', ownerId: 'b', name: 'B', category: 'artists', status: 'APPROVED' },
  { id: '3', ownerId: 'c', name: 'C', category: 'products', status: 'APPROVED' },
];
const run = (transport = fake) => deliverUpdates(db, async () => profiles, transport);
const advance = () => db.collection('mail_state').updateMany({}, { $set: { attempt: 0 } });
try {
  await db.collection('users').insertMany([
    { id: 'a', provider: 'google', email: 'a@paytotrend.com' },
    { id: 'b', emailVerified: true, email: 'b@paytotrend.com' },
    { id: 'c', provider: 'google', emailUpdates: false, email: 'c@paytotrend.com' },
    { id: 'd', email: 'd@paytotrend.com' },
    { id: 'e', provider: 'google', email: 'e@example.com' },
    { id: 'f', provider: 'google', email: 'f@paytotrend.com' },
  ]);
  await db.collection('listings').insertMany(profiles);
  const results = await Promise.all([run(), run()]);
  assert.equal(sent.length, 3);
  assert.equal(results.find(r => r.sent).eligible, 3);
  const first = sent.find(m => m.to.startsWith('a@'));
  assert.match(first.text, /artists  #1/);
  assert.match(first.text, /Monthly Legend ends/);
  assert.match(first.text, /Weekly Champion ends/);
  assert.equal((await run()).sent, 0);
  profiles.reverse();
  assert.equal((await run()).deferred, 2);
  await advance();
  assert.equal((await run()).sent, 2);
  const down = sent.find(m => m.subject.includes('overtaken'));
  assert.match(down.text, /#2 \(previously #1\)/);
  assert.equal(down.to, 'a@paytotrend.com');
  assert.equal(await unsubscribe(db, 'invalid'), false);
  assert.equal(await unsubscribe(db, first.text.split('#').at(-1)), true);
  await advance();
  profiles.reverse();
  assert.equal((await run({ close() {}, sendMail: async () => { throw Error(); } })).failed, 1);
  await advance();
  assert.equal((await run()).sent, 1);
  assert.equal(sent.at(-1).to, 'b@paytotrend.com');
  await db.collection('payments').insertOne({ listingId: '2', status: 'SUCCESS', version: 2,
    kind: 'FAN', provider: 'WALLET', amount: 1, creditedAt: new Date() });
  await advance();
  assert.equal((await run()).sent, 1);
  assert.match(sent.at(-1).text, /Weekly Champion  #1/);
  assert.match(sent.at(-1).text, /Monthly Legend  #1/);
  await advance();
  assert.equal((await run()).sent, 0);
  await db.collection('event_settings').updateOne({}, { $set: { 'weekly.start': Date.now() + 60000 } });
  assert.equal((await run()).sent, 2);
  assert.match(sent.at(-1).text, /Weekly Champion starts/);
  console.log('Verified eligibility, concurrency, cooldown, overtakes, retries, event ranks, scheduling and opt-out.');
} finally {
  await db.dropDatabase();
  await client.close();
}
