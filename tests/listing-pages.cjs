// Run against a local standalone build. Creates a disposable local database.
const { chromium } = require('playwright');
const { MongoClient } = require('mongodb');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const origin = 'http://127.0.0.1:3196';
const mongo = 'mongodb://127.0.0.1:' + Number(process.env.TEST_MONGO_PORT || 27197);
async function run(){
  const client = await MongoClient.connect(mongo,{serverSelectionTimeoutMS:3000});
  const db = client.db('test_showcase_'+randomUUID().replaceAll('-',''));
  const server = spawn(process.execPath,['.next/standalone/server.js'], {
    env:{...process.env, PORT:3196,HOSTNAME:'127.0.0.1',MONGO_URL:mongo,DB_NAME:db.databaseName,
      SMTP_PASSWORD:'',VERCEL_ENV:'development',RAZORPAY_KEY_ID:'',RAZORPAY_KEY_SECRET:''},
    stdio:['ignore','pipe','inherit'],
  });
  let browser;
  try {
    await new Promise((ok,no)=>{
      server.stdout.on('data',b=>{if(b.toString().includes('Ready in'))ok()});
      server.once('exit',()=>no(new Error('Could not start standalone server')));
    });
    browser=await chromium.launch({channel:process.env.TEST_BROWSER || 'chrome'});
    const page=await browser.newPage({locale:'en-IN',viewport:{width:1280,height:850}});
    page.setDefaultTimeout(8500);
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.on('response',async r=>{if(r.status()>=400 && r.url().startsWith(origin+'/api/')) console.log(r.status(),r.url())});
    await page.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
    const register=async email=>(await page.request.post(origin+'/api/auth/register',{data:{email,name:'Tester',password:randomUUID()}})).json();
    const owner=await register('owner@example.test'), other=await register('other@example.test');
    await page.addInitScript(token=>localStorage.setItem('dc_token',token),owner.token);
    await page.goto(origin);
    await page.locator('.user-menu').waitFor();
    await page.locator('.pitch button').click();
    await page.getByText('🛍 Product',{exact:true}).click();
    await page.getByPlaceholder('Product Name').fill('Studio Rocket');
    await page.getByPlaceholder('Website URL').fill('https://example.org');
    await page.getByPlaceholder('One-line bio (max 80 chars)').fill('Stickers for your favourite laptop.');
    await page.locator('.listing-fields textarea').nth(0).fill('Weatherproof sticker sheets printed in small batches.');
    await page.locator('.listing-fields textarea').nth(1).fill('Peel, place and press down for ten seconds.');
    await page.locator('.listing-fields textarea').nth(2).fill('Made by a two-person print studio.');
    const files = ['public/star.webp','public/star.webp'].map((path,index)=>({name:'photo'+index+'.webp',mimeType:'image/webp',buffer:require('fs').readFileSync(path)}));
    await page.locator('.listing-fields input[type=file]').setInputFiles(files);
    await page.getByLabel('Caption 1').fill('Gold star sticker');
    await page.getByLabel('Caption 2').fill('Second photo');
    await page.getByText('Make cover',{exact:true}).click();
    for(let i=0;i<2;i++)await page.getByText('Continue →',{exact:true}).click();
    await page.getByText('List & review boost →').click();
    await page.getByRole('button',{name:'PayPal · USD'}).click();
    await page.getByRole('button',{name:'Continue · $1 USD'}).waitFor();
    await page.getByRole('button',{name:'Razorpay · INR'}).click();
    await page.getByRole('button',{name:'Pay ₹1',exact:true}).waitFor();
    const credit = page.getByLabel('Show my boost as');
    assert.equal(await credit.inputValue(),'');
    await credit.selectOption({label:'Tester'});
    await page.getByText(/your public boost total/).waitFor();
    await page.getByText('Cancel',{exact:true}).click();
    const listing=await db.collection('listings').findOne({name:'Studio Rocket'});
    assert.equal(listing.showcase.photos.length,2);
    const url='/api/listings/'+listing.slug+'/details';
    const publicData=await (await page.request.get(origin+url)).json();
    assert.equal(publicData.listing.contactEmail,undefined);
    assert.deepEqual(publicData.listing.boosters,[]);
    const boost={listingId:listing.id,version:2,kind:'FAN',status:'SUCCESS',provider:'WALLET',
      creditedAt:new Date(),backerName:'Private name'};
    await db.collection('payments').insertMany([
      {...boost,userId:'one',publicBooster:'@studio.fan',amount:50},
      {...boost,userId:'two',amount:12},
      {...boost,userId:'three',publicBooster:'Meera',amount:15},
      {...boost,userId:'four',publicBooster:'Alex',amount:7},
      {...boost,userId:'five',publicBooster:'Excluded',amount:300,status:'REFUNDED'},
      {...boost,userId:'six',publicBooster:'Excluded',amount:300,provider:'MOCK'},
    ]);
    assert.equal(publicData.listing.showcase.photos[0].caption,'Second photo');
    assert.equal((await (await page.request.get(origin+'/api/rankings')).json()).rankings[0].showcase,undefined);
    const patch=async(token,data)=> (await page.request.patch(origin+url,{headers:{authorization:'Bearer '+token},data})).status();
    assert.equal(await patch('',{}),401);
    assert.equal(await patch(other.token,{revision:1,about:'not mine'}),403);
    assert.equal(await patch(owner.token,{revision:0}),409);
    assert.equal(await patch(owner.token,{revision:1,photos:[{src:'data:image/png;base64,xxx'}]}),400);
    assert.equal(await patch(owner.token,{revision:1,photos:Array(5).fill({})}),400);
    assert.equal(await patch(owner.token,{revision:1,about:'a'.repeat(1601)}),400);
    await page.getByText('View details',{exact:true}).click();
    const modal=page.getByRole('dialog');
    await modal.getByText('How it works',{exact:true}).waitFor();
    await modal.getByText('Who boosted',{exact:true}).waitFor();
    assert.equal(await modal.getByText('Anonymous').count(),1);
    assert.equal(await modal.getByRole('link',{name:'@studio.fan'}).getAttribute('href'),'https://www.instagram.com/studio.fan/');
    await modal.getByText('Show all 4').click();
    assert.equal(await modal.locator('.booster-board li').count(),4);
    assert.doesNotMatch(await modal.innerText(),/Private name|Excluded/);
    await modal.getByRole('button',{name:'Next photo'}).click();
    assert.equal(await modal.locator('figcaption').innerText(),'Gold star sticker');
    if(process.env.PAGE_SHOTS)await page.screenshot({path:'.cache/detail-desktop.png'});
    await page.keyboard.press('Escape');
    await modal.waitFor({state:'hidden'});
    await page.locator('.detail-name').first().click();
    await modal.getByText('Full page').click();
    await page.waitForURL(origin+'/p/'+listing.slug);
    await page.getByText('Top booster',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Edit page'}).click();
    await page.locator('.listing-fields textarea').first().fill('Updated story');
    await page.getByText('Remove',{exact:true}).first().click();
    const saved=page.waitForResponse(r=>r.request().method()==='PATCH' && r.url()===origin+url);
    await page.getByText('Save changes',{exact:true}).click();
    assert.equal((await saved).status(),200);
    await page.locator('.listing-sections').getByText('Updated story',{exact:true}).waitFor();
    await page.reload();
    await page.locator('.listing-sections').getByText('Updated story',{exact:true}).waitFor();
    assert.equal(await page.locator('figcaption').innerText(),'Gold star sticker');
    for(const width of [320,390,768,1280]){
      await page.setViewportSize({width,height:850});
      assert.ok(await page.locator('.listing-sheet').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      if(process.env.PAGE_SHOTS&&width===390)await page.screenshot({path:'.cache/detail-mobile.png',fullPage:true});
    }
    await page.goto(origin+'/dashboard');
    await page.getByText('Remove & refund',{exact:true}).click();
    await page.getByText('Confirm removal & refunds',{exact:true}).waitFor();
    await page.getByText('Keep listing',{exact:true}).click();
    await page.getByText('Edit page & photos').click();
    await page.locator('.listing-fields').waitFor();
    const guest=await browser.newPage();
    await guest.goto(origin+'/p/'+listing.slug+'?edit=1');
    assert.equal(await guest.locator('.listing-fields').count(),0);
    assert.equal(await guest.getByText('Updated story',{exact:true}).count(),1);
    const updated=await db.collection('listings').findOne({id:listing.id});
    assert.equal(updated.showcase.revision,2);
    assert.equal(updated.totalRaised,0);
    await db.collection('listings').updateOne({id:listing.id},{$set:{status:'REJECTED'}});
    assert.equal((await guest.request.get(origin+url)).status(),404);
    assert.equal((await guest.request.get(origin+'/p/'+listing.slug)).status(),404);
    assert.deepEqual(errors,[]);
    console.log('Product creation, gallery, modal, share page, edits, validation, permissions, privacy and moderation passed.');
  }finally{
    if(browser)await browser.close();
    server.kill();
    await db.dropDatabase();
    await client.close();
  }
}
run().catch(err=>{console.error(err);process.exitCode=1});
