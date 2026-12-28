# PayToTrend leaderboard

## What brings people back?

A [field study of leaderboard composition](https://rodrigobelo.com/assets/pdf/leaderboards.pdf) found that performance feedback helped explain engagement. [Ryan and Deci’s research](https://pubmed.ncbi.nlm.nih.gov/11392867/) connects motivation with choice, competence and connection to others. [Kivetz, Urminsky and Zheng](https://journals.sagepub.com/doi/10.1509/jmkr.43.1.39) observed that people in reward programs increased effort as they approached a goal. None of these studies establishes that paid placement will increase retention or revenue here.

A [Tongji University seminar summary on TikTok gifting](https://sem.tongji.edu.cn/semen/27166.html) distinguishes fans who want to show appreciation from those seeking recognition. Here the paid placement belongs to the profile, so a useful test is whether public category recognition helps creators bring new visitors through a shared card. Keep individual fans’ spending private.

Three product decisions follow from those findings.

- **Progress.** Show movement since the previous visit and the gap to the next position. The All and Saved views keep overall ranks. The progress bar and shared rank card use the category rank, matching checkout.
- **Recognition.** Highlight leaders in each category. Let fans save a profile and share a direct link for free. Saved IDs and the last rankings snapshot stay in this browser.
- **Choice.** Let people pick a target, see the actual INR charge and leave checkout. The price can change with new rankings. Show the refreshed price before another attempt. Never represent sample profiles as real participants.

## Measuring the outcome

Compare the proportion of new visitors who return within seven days with and without progress indicators. Keep each visitor in one group for the whole experiment. Track profile visits, saves, shares, completed boosts and refunds separately. Watch for repeat charges, payment disputes and unusually concentrated spending. No experiment or new tracking is enabled in this change.

## Operations

The production site is [www.paytotrend.com](https://www.paytotrend.com/). The apex redirects to www. Hostinger is the registrar and Vercel hosts DNS. Use the canonical www host for Google login. The Google OAuth callback must match SITE_ORIGIN plus `/auth/callback`.

The admin route requires a Google-verified email matching ADMIN_EMAIL and an eight-hour session bound to an HTTP-only cookie. Old database roles alone grant no privileges. On the admin overview, Check Razorpay tests credentials by reading the orders API.

Razorpay charges in INR. The server stores the order before checkout and validates the signed response, owner, order purpose, captured amount and currency. MongoDB transactions protect the receipt, listing and wallet from partial or duplicate credit. A replica set or sharded cluster is required. New top-ups fund verifiedBalance. Old walletBalance data is preserved separately for reconciliation. Check pending Razorpay payments in My stats checks up to five pending orders per request and recovers captured payments after an interrupted callback. There is no background reconciliation job.

Use npm and the package lock to build. Production requires MONGO_URL, DB_NAME, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, SITE_ORIGIN, ADMIN_EMAIL, RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Vercel. Keep credentials out of the repository.

## Repeating the local test

Run from the repository root with Node, npm and a local MongoDB instance. The script creates a randomly named database and removes it at the end. It launches the standalone build on 127.0.0.1, uses four browser pages, and blocks external browser requests.

```sh
npm ci
npm run build
npm install --prefix .cache/browser-tests playwright@1.62.1
.cache/browser-tests/node_modules/.bin/playwright install chromium
NODE_PATH="$PWD/.cache/browser-tests/node_modules" TEST_MONGO_PORT=27017 node tests/leaderboard.cjs 1000
```

The 1,000 visits repeat ten scenarios across ten widths. Each visit checks the initial ranking, artwork and layout, followed by one interaction scenario. Extra checks cover the empty state, saving across reloads, registration, listing, quoting and canceling a boost. This suite does not measure production capacity or verify a live payment.

## Artwork

The [star mascot](../public/star.webp) was generated with built-in image generation and encoded as transparent WebP. The [generation prompt](star-prompt.md) is included for future art direction. The fonts are self-hosted with their licenses in public/fonts.
