# PayToTrend browser verification

The Next.js production build completed. The [browser suite](../tests/leaderboard.cjs) used Google Chrome, four pages, a loopback server, synthetic listings and a temporary MongoDB database. [Setup and reproduction instructions](../docs/leaderboard.md#repeating-the-local-test) are available.

| Batch | Visits passed | Timed out | Median visit | 95th percentile |
| --- | ---: | ---: | ---: | ---: |
| Initial | 999 / 1,000 | 1 | 386 ms | 741 ms |
| Isolated build directory | 1,000 / 1,000 | 0 | 335 ms | 503 ms |

The first timeout occurred while waiting for the live leaderboard during overlapping test runs. Concurrent asset copying was a possible cause. The rerun used an isolated copy of the same production build with the same eight-second wait limit.

Each run repeated ten scenarios across ten viewport widths from 320 to 1440 pixels. Checks included the top-ranked profile, loaded artwork, layout bounds, category rankings and progress, search, favorites, rank cards, direct links, currencies, login prompts, no results, mascot interaction and pausing the ticker.

Separate checks passed for the empty board, saved profiles across reloads, rank movement, the mobile saved menu, registration, publishing a listing, showing the quoted minimum, blocking an insufficient amount and canceling checkout without creating a payment.

Times include scripted interactions on a local machine. This was a functional run with four concurrent pages. A thousand simultaneous visitors, external sign-in, live checkout, payment settlement, production DNS and real user retention were outside this test. The local server does not serve the Vercel analytics script, which returned a 404 and was excluded from the test.

## Production release checks

The final build after the admin, payment and Atlas index changes passed **1,000 out of 1,000** local visits, with a 352 ms median and 484 ms p95. The empty board, saved profiles, signup, listing and checkout cancellation also passed. npm audit reported zero vulnerabilities at release.

[Payment integration tests](../tests/payments.cjs) ran against a local MongoDB replica set and a [simulated Razorpay provider](../tests/provider-fixture.cjs). After building, run `TEST_MONGO_PORT=27198 node tests/payments.cjs` with that port set to the local replica set. The checks covered pre-existing unique indexes, owner-only admin access, session binding, legacy roles, disabled mock routes, private contact fields, order ownership and purpose, signature validation, amount mismatches, pending captures, six concurrent confirmations with one credit, INR conversion, wallet debits, insufficient balance, and payment recovery.

Vercel deployment `dpl_FwnYyxrs8Bzz4P6PjoR65z6dg9xQ` was promoted. Hostinger confirmed the nameserver change, and Vercel verified both hostnames. A Chrome smoke test resolving the hostnames directly to the new Vercel edge verified HTTPS, canonical redirect, 25 profiles, category filters, login prompt and admin sign-in screen. The machine's default resolver still cached Afternic during the check. The production health check confirmed MongoDB transaction support and live Razorpay credentials via a read-only orders request. Google accepted the callback and returned the account sign-in page. No actual Google account session or real payment was used for these tests.
