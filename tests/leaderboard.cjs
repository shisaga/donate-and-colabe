// Run after "npm run build". Requires Playwright with Chromium and an isolated local MongoDB.
// Starts its own loopback server and uses a new database for every run.
const { chromium } = require('playwright');
const { MongoClient } = require('mongodb');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const { cpSync, rmSync } = require('node:fs');
const { performance } = require('node:perf_hooks');

const mongoPort = Number(process.env.TEST_MONGO_PORT || 27017);
const port = Number(process.env.TEST_APP_PORT || 3197);
const origin = 'http://127.0.0.1:' + port;
const uri = 'mongodb://127.0.0.1:' + mongoPort;
const database = 'ptt_test_' + randomUUID().replaceAll('-', '');
const runs = Number(process.argv[2] || 10);
const sizes = [320, 360, 390, 430, 600, 768, 920, 1024, 1280, 1440];
const currencies = ['INR','USD','EUR','GBP','AED','SGD','AUD','CAD','JPY'];
const names = ['Studio Orbit', 'Pocket Garden', 'Mira Makes', 'Juniper'];
const fixtures = names.map((name, i) => ({
  id: 'example-' + i, slug: 'example-' + i, name, displayName: name, ownerId: 'seed-' + i,
  category: ['creators','startups','creators','artists'][i], network: 'startup',
  tagline: ['Design and motion', 'Greenery for small spaces', 'Prints and portraits', 'Acoustic sessions'][i],
  status: 'APPROVED', totalRaised: [1500, 1000, 900, 900][i],
  website: 'https://example.org', createdAt: new Date(1700000000000 + i),
}));

async function visit(page, i) {
  const width = sizes[(Math.floor(i / 10) + i) % sizes.length];
  await page.setViewportSize({ width, height: width > 900 ? 960 : 820 });
  const response = await page.goto(origin + (i % 10 === 4 ? '/?profile=example-2#leaderboard' : '/'));
  assert.equal(response.status(), 200);
  await page.locator('.live').waitFor();
  assert.equal(await page.locator('.rank-row').count(), 4);
  assert.equal(await page.locator('.rank-row h3').first().innerText(), names[0]);
  assert.equal(await page.locator('.mascot img').evaluate(el => el.naturalWidth > 0), true);
  const overflow = await page.locator('.masthead .wrap, .pitch .actions, .rank-row, .board-head').evaluateAll(
    els => els.filter(el => el.scrollWidth > el.clientWidth + 2 || el.getBoundingClientRect().right > innerWidth).map(el => el.className)
  );
  const title = await page.locator('.pitch h1 span').boundingBox();
  assert.ok(title.x >= 0 && title.x + title.width <= width, 'Clipped title at ' + width);
  assert.deepEqual(overflow, [], 'Overflow at width ' + width + ' in ' + overflow);
  const button = name => page.getByRole('button', { name, exact: true });
  const search = page.getByLabel('Search profiles');
  switch (i % 10) {
    case 0:
      await button('Creators').click();
      assert.deepEqual(await page.locator('.identity h3').allTextContents(), [names[0], names[2]]);
      assert.equal(await page.locator('.position').last().textContent(), '#2');
      assert.match(await page.locator('.progress-line').last().innerText(), /601 to #1/i);
      break;
    case 1:
      await search.fill('pOcKeT');
      assert.deepEqual(await page.locator('.identity h3').allTextContents(), [names[1]]);
      await button('Clear search').click();
      assert.equal(await page.locator('.rank-row').count(), 4);
      break;
    case 2: {
      const heart = button('Save Juniper');
      await heart.click();
      await button('Saved (1)').click();
      assert.equal(await page.locator('.rank-row').count(), 1);
      await heart.click();
      await page.getByText('Keep your favorites close').waitFor();
      break;
    }
    case 3:
      await button('Share Mira Makes').click();
      assert.equal(await page.getByLabel('Profile link').inputValue(), origin + '/?profile=example-2#leaderboard');
      await button('Close dialog').click();
      break;
    case 4:
      await page.locator('.share-poster').waitFor();
      assert.equal(await page.locator('.share-poster strong').innerText(), '#2');
      await button('Close dialog').click();
      assert.equal(page.url(), origin + '/#leaderboard');
      break;
    case 5: {
      const code = currencies[Math.floor(i/10) % currencies.length];
      await page.getByLabel('Currency').selectOption(code);
      assert.equal(await page.getByLabel('Currency').inputValue(), code);
      assert.equal((await page.locator('.score strong').first().innerText()).startsWith('≈'), code !== 'INR');
      break;
    }
    case 6:
      await page.locator('.pitch .action').first().click();
      await button('Register').click();
      await page.getByPlaceholder('Your name').waitFor();
      await button('Close dialog').click();
      break;
    case 7:
      await button('Boost').first().click();
      await page.getByText('Guest boost',{exact:true}).waitFor();
      await page.getByLabel('Boost amount').waitFor();
      assert.equal(await page.getByPlaceholder('you@email.com').count(),0);
      assert.equal(await page.getByLabel('Show my boost as').count(),0);
      await button('PayPal · USD').click();
      await page.getByRole('button',{name:/Continue · .* USD/}).waitFor();
      await button('Razorpay · INR').click();
      await button('Sign in to show your name').click();
      await page.getByPlaceholder('you@email.com').waitFor();
      await button('Close dialog').click();
      break;
    case 8:
      await search.fill('no match ' + i);
      await button('Show all profiles').click();
      assert.equal(await page.locator('.rank-row').count(), 4);
      break;
    case 9:
      await button('Celebrate with the star').click();
      assert.equal(await page.locator('.burst svg').count(), 12);
      await button('Pause ticker').click();
      await button('Resume ticker').click();
      break;
  }
}

async function main() {
  const client = await MongoClient.connect(uri, { serverSelectionTimeoutMS: 5000 });
  const db = client.db(database);
  const isolated = '.cache/' + database;
  cpSync('.next/standalone', isolated, {recursive:true});
  cpSync('public', isolated + '/public', {recursive:true});
  cpSync('.next/static', isolated + '/.next/static', {recursive:true});
  const server = spawn(process.execPath, [isolated + '/server.js'], {
    env: { ...process.env, PORT: port, HOSTNAME: "127.0.0.1", MONGO_URL: uri, DB_NAME: database, GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '',
      RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '', NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let browser;
  try {
    await new Promise((resolve, reject) => {
      server.stdout.on('data', data => { if (data.toString().includes('Ready in')) resolve(); });
      server.once('exit', () => reject(new Error('Test server failed to start')));
    });
    browser = await chromium.launch({ channel: process.env.TEST_BROWSER || undefined });
    const newPage = async () => {
      const p = await browser.newPage({locale:'en-IN', reducedMotion:'reduce'});
      p.setDefaultTimeout(8000);
      await p.route('**/*', r => r.request().url().startsWith(origin + '/') ? r.continue() : r.abort());
      return p;
    };
    const smoke = await newPage();
    await smoke.goto(origin);
    await smoke.getByText('See an example').click();
    assert.equal(await smoke.locator('.rank-row').count(), 3);
    assert.equal(await smoke.locator('.row-actions').count(), 0);
    await db.collection('listings').insertMany(fixtures);
    await smoke.reload();
    await smoke.getByRole('button',{name:'Save Juniper'}).click();
    await smoke.reload();
    await smoke.locator('.save[aria-pressed=true]').waitFor();
    await db.collection('listings').updateOne({id:'example-3'}, { $set: {totalRaised:1600} });
    await smoke.reload();
    await smoke.getByText(/Up 3 since last visit/).waitFor();
    await smoke.setViewportSize({width:390, height:844});
    await smoke.getByRole('button',{name:'Open menu'}).click();
    await smoke.getByRole('menuitem',{name:/Saved/}).click();
    await smoke.getByRole('button',{name:'Saved (1)', pressed:true}).waitFor();
    assert.equal(await smoke.locator('.rank-row').count(), 1);
    await db.collection('listings').updateOne({id:'example-3'}, { $set: {totalRaised:900} });
    await smoke.close();
    let next = 0;
    const errors = [], times = [];
    const worker = async () => {
      const p = await newPage();
      p.on('response', r => {
        if (r.status() >= 400 && !r.url().includes('/_vercel/insights/')) errors.push([r.status(), r.url()]);
      });
      p.on('pageerror', err => errors.push(err.message));
      while (next < runs && errors.length < 4) {
        const i = next++;
        const start = performance.now();
        try {
          await visit(p, i);
          times.push(performance.now() - start);
          if (times.length % 100 === 0) console.log(times.length, 'visits passed');
        } catch (e) { console.error('Case',i,e.message, await p.locator('body').innerText({timeout:1000}).catch(()=>'unavailable')); errors.push([i, e.message]); }
      }
      await p.close();
    };
    await Promise.all(Array.from({length: Math.min(4, runs)}, worker));
    times.sort((a,b) => a-b);
    console.log(JSON.stringify({ requested:runs, passed:times.length, errors:errors.length,
      medianMs:Math.round(times[Math.floor(times.length/2)]), p95Ms:Math.round(times[Math.floor(times.length*.95)]) }));
    assert.deepEqual(errors, []);
    assert.equal(times.length, runs);
    const account = await newPage();
    await account.goto(origin);
    await account.locator('.live').waitFor();
    await account.locator('.pitch button').click();
    await account.getByText('Register',{exact:true}).click();
    await account.getByPlaceholder('Your name').fill('Test user');
    await account.getByPlaceholder('you@email.com').fill('local@example.test');
    await account.getByPlaceholder('Password (min 6 chars)').fill(randomUUID());
    await account.locator('form button[type=submit]').click();
    await account.getByText('🚀 Startup',{exact:true}).click();
    await account.getByPlaceholder('Website URL').fill('https://example.org');
    await account.getByPlaceholder('Startup Name').fill('Local listing');
    for (let step = 0; step < 2; step++) await account.getByText('Continue →',{exact:true}).click();
    await account.getByText('List & review boost →').click();
    await account.getByRole('button',{name:'Pay ₹1,001'}).waitFor();
    await account.getByLabel('Boost amount').fill('200');
    assert.equal(await account.getByRole('button',{name:'Pay ₹200'}).isDisabled(),true);
    await account.getByText('Cancel',{exact:true}).click();
    assert.equal(await db.collection('payments').countDocuments(),0);
    assert.equal(await db.collection('listings').countDocuments(),5);
    console.log('Empty board, saved persistence, registration, listing, quote and cancel passed.');
  } finally {
    if (browser) await browser.close();
    server.kill();
    rmSync(isolated, {recursive:true, force:true});
    await db.dropDatabase();
    await client.close();
  }
}
main().catch(err => { console.error(err); process.exitCode = 1; });
