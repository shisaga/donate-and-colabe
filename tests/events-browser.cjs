// Requires a local production build, Playwright and a disposable local database.
const {chromium}=require('playwright');
const {MongoClient}=require('mongodb');
const {randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const assert=require('node:assert/strict');
const mongo='mongodb://127.0.0.1:'+Number(process.env.TEST_MONGO_PORT||27197);
const origin='http://127.0.0.1:3197';
const owner='events@example.test';
const name='event_tests_'+randomUUID().replaceAll('-','');
async function run(){
  const client=await MongoClient.connect(mongo,{serverSelectionTimeoutMS:3000});
  const db=client.db(name);
  let browser;
  const server=spawn(process.execPath,['.next/standalone/server.js'],{
    env:{...process.env,HOSTNAME:'127.0.0.1',PORT:3197,ADMIN_EMAIL:owner,MONGO_URL:mongo,DB_NAME:name,RAZORPAY_KEY_ID:'',RAZORPAY_KEY_SECRET:''},
    stdio:['ignore','pipe','inherit'],
  });
  try {
    await new Promise((res,rej)=>{
      server.stdout.on('data',b=>{if(b.toString().includes('Ready in'))res()});
      server.once('exit',()=>rej(new Error('Server did not start')));
    });
    await db.collection('users').insertOne({id:'owner',email:owner,name:'Test'});
    const token=randomUUID(),proof=randomUUID();
    await db.collection('sessions').insertOne({token,userId:'owner',ownerProof:proof,expiresAt:new Date(Date.now()+300000)});
    const now=Date.now(),start=now-100000;
    const series={revision:0,start,until:null};
    await db.collection('event_settings').insertOne({_id:'series',weekly:series,monthly:series});
    const listings=['Mango Studio','Indigo','Secret','Harbour'].map((n,i)=>({
      id:'qa-'+i,name:n,category:'creators',status:i===2?'REJECTED':'APPROVED',totalRaised:200-i,
      createdAt:new Date(start-2000),ownerId:'test'+i,tagline:'Independent creator',
    }));
    await db.collection('listings').insertMany(listings);
    const boost=(i,amount,offset,overrides={})=>({listingId:'qa-'+i,amount,creditedAt:new Date(start+offset),
      version:2,status:'SUCCESS',kind:'FAN',provider:'RAZORPAY',...overrides});
    await db.collection('payments').insertMany([boost(0,20,0),boost(0,40,500),boost(1,60,300),boost(2,200,100),
      boost(3,75,-1),boost(3,120,250,{status:'PENDING'}),boost(3,500,250,{kind:'TOPUP'}),boost(3,300,250,{version:1})]);
    browser=await chromium.launch({channel:process.env.TEST_BROWSER||undefined});
    const page=await browser.newPage({locale:'en-IN',reducedMotion:'reduce'});
    page.setDefaultTimeout(8500);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',r=>r.request().url().startsWith(origin+'/') ? r.continue():r.abort());
    await page.goto(origin+'/#events');
    await page.getByText('Welcome to PayToTrend',{exact:true}).waitFor();
    await page.waitForFunction(()=>document.querySelector('.live span')?.textContent === '1.2K');
    await page.locator('.live').click();
    assert.match(await page.locator('.trend-points small').innerText(),/1 active browser .*1,200 points/);
    await page.keyboard.press('Escape');
    const pulse = () => page.context().request.post(origin+'/api/presence', {headers:{'X-PTT-Presence':'1'}});
    assert.deepEqual(await (await pulse()).json(),{online:1});
    const guest=await browser.newContext();
    assert.equal((await guest.request.post(origin+'/api/presence')).status(),400);
    assert.deepEqual(await (await guest.request.post(origin+'/api/presence', {headers:{'X-PTT-Presence':'1'}})).json(),{online:2});
    await page.reload();
    await page.waitForFunction(()=>document.querySelector('.live span')?.textContent === '2.4K');
    const cookie=(await guest.cookies()).find(c=>c.name==='ptt_online');
    assert.ok(cookie.httpOnly);
    await db.collection('presence').updateOne({_id:cookie.value},{$set:{expiresAt:new Date(0)}});
    assert.deepEqual(await (await pulse()).json(),{online:1});
    assert.ok((await db.collection('presence').indexes()).some(i=>i.key.expiresAt && i.expireAfterSeconds===0));
    await guest.close();
    console.log('Live visitor count, shared browser, separate guest and expiry passed.');
    await page.locator('button.weekly, .weekly .event-face').first().click();
    await page.locator('.event-results li').first().waitFor();
    assert.deepEqual(await page.locator('.event-results li a').allTextContents(),['Indigo','Mango Studio']);
    assert.deepEqual(await page.locator('.event-results li b').allTextContents(),['₹60','₹60']);
    const time=page.locator('.weekly [role=timer]');
    const first=await time.innerText();
    await page.waitForFunction(old=>document.querySelector('.weekly [role=timer]').innerText!==old,first);
    for(const width of [320,360,390,480,768,920,941,980,1024,1141,1440]){
      await page.setViewportSize({width,height:830});
      const overflow=await page.locator('.event-face,.event-results,.masthead .wrap,.event-title,.event-clock,.board-title,.board-head,.pitch .actions,.welcome-banner').evaluateAll(
        els=>els.filter(el=>el.scrollWidth>el.clientWidth+2||el.getBoundingClientRect().right>innerWidth).map(el=>el.className));
      assert.deepEqual(overflow,[],String(width)+'px '+overflow);
      if(process.env.EVENT_SHOTS && [390,1440].includes(width)){
        await page.locator('.spotlight').screenshot({path:'.cache/welcome-'+width+'.png'});
        await page.locator('#events').screenshot({path:'.cache/events-'+width+'.png'});
      }
    }
    await page.locator('.monthly .event-face').click();
    assert.equal(await page.locator('.monthly .event-face').getAttribute('aria-expanded'),'true');
    // Check the public abbreviation against a known count in this disposable database.
    const visitors=db.collection('presence');
    await visitors.insertMany(Array.from({length:1233},(_,i)=>({_id:'demo-'+i,expiresAt:new Date(Date.now()+60000)})));
    await page.reload();
    await page.waitForFunction(()=>document.querySelector('.live span')?.textContent === '1.5M');
    await page.goto(origin+'/admin');
    await page.getByText('Continue with Google').waitFor();
    assert.equal((await page.request.get(origin+'/api/admin/presence')).status(),401);
    assert.equal(await page.getByRole('region',{name:'Live visitors'}).count(),0);
    await page.context().addCookies([{name:'ptt_owner',value:proof,url:origin,httpOnly:true}]);
    await page.evaluate(t=>localStorage.setItem('dc_token',t),token);
    await page.goto(origin+'/admin#events');
    await page.reload();
    await page.getByRole('button',{name:'Events',exact:true,pressed:true}).waitFor();
    const live=page.getByRole('region',{name:'Live visitors'});
    await live.getByText('1,234',{exact:true}).waitFor();
    assert.equal(await live.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
    if(process.env.EVENT_SHOTS) await live.screenshot({path:'.cache/admin-live-test.png'});
    await visitors.deleteMany({});
    await page.getByRole('button',{name:'Refresh tab'}).click();
    await live.getByText('0',{exact:true}).waitFor();
    assert.equal(await visitors.countDocuments(),0);
    await visitors.insertOne({_id:'other-browser',expiresAt:new Date(Date.now()+60000)});
    await live.getByText('1',{exact:true}).waitFor({timeout:16000});
    console.log('Trend points 1.2K, 2.4K and 1.5M, exact admin count, access control, zero and refresh passed.');
    const week=page.locator('.weekly');
    const action=async label=>week.getByRole('button',{name:label,exact:true}).click();
    await action('Stop after this round');
    await action('Enable auto-renewal');
    await action('End now');
    await action('Keep running');
    await action('End now');
    await action('Confirm end');
    const future=new Date(Date.now()+330*60000+86400000).toISOString().slice(0,16);
    await week.locator('input').fill(future);
    await action('Schedule');
    await week.locator('.event-admin').getByText('Upcoming').waitFor();
    assert.equal((await db.collection('event_settings').findOne()).weekly.start,Date.parse(future+'+05:30'));
    await page.setViewportSize({width:320,height:720});
    await action('Cancel schedule');
    await week.locator('.event-admin').getByText('Off',{exact:true}).waitFor();
    await action('Start now');
    await week.locator('.event-admin').getByText('Live',{exact:true}).waitFor();
    assert.equal(await week.evaluate(el=>el.scrollWidth>el.clientWidth+2),false);
    await page.goto(origin+'/#events');
    await week.locator('.event-face').click();
    await page.getByText(/Previous winner · Indigo/).waitFor();
    await page.getByText(/No boosts yet/).waitFor();
    // Simulate the last seconds of a weekly event, with no manual refresh.
    const end=Date.now()+3200;
    await db.collection('event_settings').updateOne({_id:'series'},
      {$set:{weekly:{start:end-7*86400000,until:null,revision:9}}});
    await page.reload();
    await week.locator('.event-face').click();
    await page.locator('.event-results li').first().waitFor();
    await page.getByText(/Previous winner · Harbour/).waitFor();
    await page.getByText(/No boosts yet/).waitFor();
    assert.deepEqual(errors,[]);
    console.log('Event UI passed on 11 widths, tie order, clock, scheduled IST date, controls, new round and previous winner.');
  }finally{
    await browser?.close();
    server.kill();
    await db.dropDatabase();
    await client.close();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1});
