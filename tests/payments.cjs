// Run after npm run build, with a local MongoDB replica set on TEST_MONGO_PORT.
const { MongoClient } = require('mongodb');
const { spawn } = require('node:child_process');
const { randomUUID, createHmac } = require('node:crypto');
const assert = require('node:assert/strict');
const mongo = 'mongodb://127.0.0.1:' + Number(process.env.TEST_MONGO_PORT || 27198);
const database = 'ptt_payments_' + randomUUID().replaceAll('-', '');
const secret = randomUUID();
const owner = 'owner@example.test';
async function request(path, status, token, body, cookie) {
  const res = await fetch('http://127.0.0.1:3198/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: token ? 'Bearer ' + token : '', 'Content-Type': 'application/json', cookie: cookie || '' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  assert.equal(res.status, status, path + ' ' + (data.error || res.status));
  return data;
}
function checkout(order, suffix = '') {
  const id = 'pay_' + order.order_id.slice(6) + suffix;
  return { razorpay_order_id: order.order_id, razorpay_payment_id: id,
    razorpay_signature: createHmac('sha256', secret).update(order.order_id + '|' + id).digest('hex') };
}
async function run() {
  const client = await MongoClient.connect(mongo, { serverSelectionTimeoutMS: 4000 });
  const db = client.db(database);
  const server = spawn(process.execPath, ['--require', './tests/provider-fixture.cjs', '.next/standalone/server.js'], {
    env: { ...process.env, PORT:3198, HOSTNAME:'127.0.0.1', MONGO_URL:mongo, DB_NAME:database,
      ADMIN_EMAIL:owner, RAZORPAY_KEY_ID:'rzp_test_local', RAZORPAY_KEY_SECRET:secret },
    stdio:['ignore','pipe','inherit'],
  });
  try {
    await new Promise((resolve,reject) => {
      server.stdout.on('data', b => { if (b.toString().includes('Ready in')) resolve(); });
      server.once('exit', () => reject(new Error('Test server failed to start')));
    });
    await db.collection('sessions').createIndex({ token: 1 }, { unique: true, name: 'custom_session' });
    await db.collection('users').createIndex({ email: 1 }, { unique:true });
    const health = await request('/health',200);
    assert.equal(health.payments, 'test');
    assert.equal(health.transactions, true);
    const auth = { name:'Example', email:owner, password:randomUUID() };
    await request('/auth/register', 403, null, auth);
    const a = await request('/auth/register', 200, null, {...auth, email:'a@example.test'});
    const b = await request('/auth/register', 200, null, {...auth, email:'b@example.test'});
    await request('/cron/updates', 401);
    await request('/unsubscribe', 400, null, {token: 'invalid'});
    await request('/me/email-updates', 401, null, {enabled: true});
    await request('/me/email-updates', 403, a.token, {enabled: true});
    await request('/me/email-updates', 200, a.token, {enabled: false});
    assert.equal((await request('/auth/me', 200, a.token)).user.emailUpdates, false);
    await db.collection('users').updateOne({id:a.user.id}, {$set:{emailVerified:true}});
    await request('/me/email-updates', 200, a.token, {enabled: true});
    await request('/admin/overview', 401);
    await db.collection('users').updateOne({id:a.user.id}, {$set:{role:'admin'}});
    await request('/admin/overview', 403, a.token);
    await db.collection('users').insertOne({email:owner,id:'own'});
    await db.collection('sessions').insertOne({userId:'own',token:'test',ownerProof:'proof',expiresAt:new Date(Date.now()+60000)});
    await request('/admin/overview',401,'test');
    await request('/admin/overview',200,'test',null,'ptt_owner=proof');
    console.log('Admin allowlist, session binding, legacy role rejection passed.');
    const initial = await request('/events',200);
    const [weekly,monthly] = initial.events;
    assert.ok(initial.events.every(event => event.state === 'live' && !event.leaders.length));
    const stop = {kind:'weekly', state:weekly.state, from:weekly.from, revision:weekly.revision, action:'stopRenewal'};
    await request('/admin/events',401,null,stop);
    await request('/admin/events',403,a.token,stop);
    await request('/admin/events',401,'test',stop);
    const edit = (body, status=200) => request('/admin/events',status,'test',body,'ptt_owner=proof');
    await edit({...stop,kind:'invalid'},400);
    await edit(stop);
    await edit(stop,409);
    await edit({...stop,action:'renew',revision:1});
    const listing = {category:'creators',name:'Owner'};
    await request('/listings',200,a.token,listing);
    const { listing: second } = await request('/listings',200,b.token,{ ...listing,name:'Second' });
    const orderBody = {listingId:second.id,amount:51,currency:'INR'};
    const rankings = await request('/rankings',200);
    assert.ok(!('contactEmail' in rankings.rankings[0]));
    for (const path of ['/support','/promotions']) await request(path, 404,a.token,orderBody);
    await request('/create-order',401,null,orderBody);
    await request('/create-order',400,a.token,{amount:99});
    await request('/create-order',400,a.token,{...orderBody,amount:-1});
    const order = await request('/create-order',200,a.token,orderBody);
    assert.equal(order.amount,5100);
    const signed = checkout(order);
    await request('/verify-payment',404,b.token,signed);
    await request('/verify-payment',400,a.token,{...signed,razorpay_signature:'0'.repeat(64)});
    await request('/me/wallet/topup/verify',404,a.token,signed);
    await request('/verify-payment',409,a.token,checkout(order,'pending'));
    await request('/verify-payment',409,a.token,checkout(order,'mismatch'));
    assert.equal(await db.collection('contributions').countDocuments(),0);
    const receipts = await Promise.all(Array.from({length:6},()=>request('/verify-payment',200,a.token,signed)));
    assert.equal(receipts.filter(r=>r.duplicate).length,5);
    assert.equal(receipts[0].newRank,1);
    assert.equal(await db.collection('contributions').countDocuments(),1);
    console.log('Order binding, signatures, capture, amounts, concurrent retry and ranking passed.');
    const topup = await request('/me/wallet/topup',200,a.token,{amount:2,currency:'USD'});
    assert.equal(topup.amount,16600);
    const receipt = await request('/me/wallet/topup/verify',200,a.token,{...checkout(topup),amount:9999});
    assert.equal(receipt.balance,166);
    await request('/me/wallet/topup/verify',200,a.token,checkout(topup));
    const spend = {...orderBody,method:'wallet',requestId:randomUUID()};
    await request('/create-order',200,a.token,spend);
    await request('/create-order',200,a.token,spend);
    await request('/create-order',409,a.token,{...spend,requestId:randomUUID(),amount:116});
    assert.equal((await request('/me/wallet',200,a.token)).balance,115);
    await request('/me/wallet/topup',200,a.token,{amount:5});
    const recovered = await request('/me/payments/reconcile',200,a.token,{});
    assert.equal(recovered.receipts[0].balance,120);
    assert.equal((await request('/me/payments/reconcile',200,a.token,{})).receipts.length,0);
    assert.equal((await request('/rankings',200)).rankings[0].raised,102);
    const scored = (await request('/events',200)).events;
    for (const event of scored) {
      assert.equal(event.leaders.length,1);
      assert.equal(event.leaders[0].score,102);
      assert.equal(event.leaders[0].id,second.id);
      assert.ok(!JSON.stringify(event).includes('userId'));
    }
    assert.equal(scored[1].revision,monthly.revision);
    await edit({...stop,action:'end',revision:2});
    const ended = (await request('/events',200)).events[0];
    assert.equal(ended.state,'ended');
    await edit({...stop,state:'ended',revision:3,action:'schedule',start:Date.now()+60000});
    const scheduled=(await request('/events',200)).events[0];
    assert.equal(scheduled.state,'scheduled');
    assert.equal(scheduled.winner.score,102);
    await edit({...stop,state:'scheduled',revision:4,from:scheduled.from,action:'cancel'});
    await edit({...stop,state:'off',revision:5,from:null,action:'schedule',start:null});
    const fresh=(await request('/events',200)).events;
    assert.equal(fresh[0].leaders.length,0);
    assert.equal(fresh[1].leaders[0].score,102);
    assert.equal((await request('/rankings',200)).rankings[0].raised,102);
    console.log('Admin permissions, independent rounds, no duplicate boosts, top-ups excluded, restart and previous winner passed.');
    console.log('Paise conversion, wallet integrity, insufficient funds, recovery and duplicate prevention passed.');
  } finally {
    server.kill();
    await db.dropDatabase();
    await client.close();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
