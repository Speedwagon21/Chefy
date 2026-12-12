# Chefy

Homemade food from verified home cooks in your neighborhood. A phone-first web app (installable on the home screen) with a real server, database, accounts and card payments.

## What's in it

**Customers**
- Landing page, browse and search dishes, cook pages with menus and reviews
- Basket (one kitchen per order), pickup or delivery, tip, note to the cook
- Pay by card or phone wallet. The card is **held** at checkout and only **charged when the cook marks the order ready**; the hold is released if the cook declines or the customer cancels before the cook starts
- Live order tracking, pickup address revealed after payment, reviews, "report a problem" (48 hours) for a refund

**Cooks**
- 4-step kitchen setup: profile and pickup address, food handler permit upload, payouts, first dish
- Kitchen is only listed after Chefy approves the permit
- Orders board (accept, mark ready, picked up, decline, refund), new-order badge and alerts
- Menu editor with photos and sold-out toggle, pause/open kitchen
- Payouts: balance, held money, standard or instant cash-out, activity log

**Chefy staff** (accounts promoted with `npm run make-admin`)
- Approve or reject permits (permit files are private), review problem reports and refund

**Money rules** (in `src/api.js` and `src/regions.js`): Chefy keeps 10% of the food subtotal plus a pickup or delivery fee ($1.49 / $3.99 in the US; each currency has its own amounts in `src/regions.js`). Tips go 100% to the cook. Prices are always computed on the server.

**Countries and currencies**: each cook picks their country in kitchen setup (about 40 countries in `src/regions.js`). Their menu, orders, Stripe account and payouts all use that country's currency, so a cook in Germany sells in EUR and one in Australia in AUD. Customers can pay from anywhere. The country locks once the cook has a Stripe account or orders.

## Run it on your computer

Needs Node.js 22.13 or newer.

```bash
npm install
npm run seed
npm start
```

Open http://localhost:3000. With no Stripe keys the app runs in **demo payments mode**: the full flow works, nothing is charged, and the card `4242 4242 4242 4242` succeeds while `4000 0000 0000 0002` is declined.

Demo accounts (password `chefy-demo-2026`): customer `alex@chefy.test`, cooks `maria@chefy.test`, `marco@chefy.test`, `sarah@chefy.test`, admin `admin@chefy.test`. Don't run `npm run seed` on a real deployment.

Tests: `npm test`. After changing styles in `public/app.js` or `public/index.html`, rebuild the CSS with `npm run build`.

## Turn on real payments (Stripe)

1. Create a Stripe account and stay in **test mode**.
2. In the dashboard, open **Connect** and finish its setup (Chefy uses Express accounts so cooks get paid directly).
3. Copy your test keys into `STRIPE_SECRET_KEY` and `STRIPE_PUBLISHABLE_KEY`, set `PUBLIC_URL` and `PLATFORM_COUNTRY` (the country your Stripe account is registered in, e.g. `US` or `GB`), restart.
4. Add a webhook endpoint `https://<your-domain>/api/stripe/webhook` with the events `payment_intent.amount_capturable_updated`, `payment_intent.canceled`, `account.updated`, and put its signing secret in `STRIPE_WEBHOOK_SECRET`.
5. Each cook finishes "Set up payouts with Stripe" in their kitchen setup before they can take orders.

How it maps to Stripe: each order is a PaymentIntent in the cook's currency with `capture_method: manual`, a destination charge to the cook's connected account, and an application fee of commission + service fee. When the cook is in a different country from `PLATFORM_COUNTRY`, the charge is made `on_behalf_of` the cook (Stripe requires this for cross-border charges), so it settles in the cook's country and shows their details on the customer's statement. "Mark ready" captures it; decline/cancel cancels it; refunds reverse the transfer and return Chefy's fee.

## Sign in with Google and Apple

Both are optional. Each button appears in the app by itself once its keys are added (on Cloudflare: the Worker's **Settings → Variables and Secrets**, as secrets). Accounts are matched by verified email, so someone who signed up with a password and later taps "Continue with Google" with the same email lands in the same account.

**Google** (free):
1. In https://console.cloud.google.com create a project, then **APIs & Services → OAuth consent screen**: app name Chefy, your support email, and publish it.
2. **Credentials → Create credentials → OAuth client ID → Web application**. Authorized redirect URI: `https://<your-address>/auth/google/callback`.
3. Add `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

**Apple** (needs the Apple Developer Program, $99/year):
1. In https://developer.apple.com/account/resources: create an **App ID** with "Sign in with Apple" ticked, then a **Services ID** (this is `APPLE_CLIENT_ID`, e.g. `com.chefy.web`). Configure the Services ID: domain `<your-address>` without `https://`, return URL `https://<your-address>/auth/apple/callback`.
2. **Keys → +**, tick "Sign in with Apple", download the `.p8` file. Its Key ID is `APPLE_KEY_ID`; your Team ID (top right of the developer site) is `APPLE_TEAM_ID`; the file's whole text is `APPLE_PRIVATE_KEY`.

## Put it online

### Cloudflare (free plan)

Chefy runs on Cloudflare Workers. The front-end files are static assets, and everything else (the landing page, `/api`, photos) runs inside one Durable Object that holds the whole SQLite database, uploaded photos and permit files included. Data survives deploys and restarts. Everything used is on the Workers free plan.

1. In the Cloudflare dashboard: **Workers & Pages → Create → Import a repository**, pick this repo, leave the build command empty and use `npx wrangler deploy` as the deploy command. Every push to `main` redeploys.
2. Set `PUBLIC_URL` (and `PLATFORM_COUNTRY`) under `vars` in `wrangler.jsonc`: each deploy replaces the Worker's plain variables with those. Add the Stripe keys as **secrets** in the Worker's **Settings → Variables and Secrets** when you're ready for real payments; secrets survive deploys.
3. Make yourself an admin: add a secret `ADMIN_SETUP_TOKEN` (any random string of 16+ characters), sign up in the app, then open `https://<your-address>/api/setup/claim-admin?token=<that string>` while signed in. Delete the secret afterwards.

From your own machine instead: `npx wrangler login`, then `npm run cf:deploy` (`npm run cf:dev` runs it locally on Cloudflare's runtime).

How it maps: `worker/index.js` routes requests and hosts the Durable Object, `worker/sqlite-do.js` gives the Durable Object's SQLite the same interface as Node's, and `src/files.js` keeps uploads in the database. Abandoned checkouts are swept by a Durable Object alarm every 10 minutes.

### Node or Docker hosts

Any host that runs Node or Docker also works (Railway, Fly.io, a VPS). Two requirements:
- a **persistent disk** mounted at `DATA_DIR` (the SQLite database, which also holds uploaded photos, lives there)
- HTTPS, with `PUBLIC_URL` set to the public address

After the first deploy, sign up in the app with your own email, then make that account an admin from the server's shell (same `DATA_DIR` as the app):

```bash
npm run make-admin -- you@example.com
```

Admin access is only ever granted this way (or with the one-time setup token above), never by signing up with a particular email.

Docker: `docker build -t chefy . && docker run -p 3000:3000 -v chefy-data:/data --env-file .env chefy`

## Known limits and next steps

- **Cross-border cooks need Stripe's go-ahead.** Whether your Stripe account can take cooks in a given country depends on where your account is registered; test-mode onboarding of a cook in that country shows quickly whether it works. South Africa, Nigeria, Kenya and Ghana aren't in the list: they need Paystack.
- The permit step still lists US states; outside the US cooks choose "Other", and staff check the document by hand.

- **Stripe mode is written but not yet run against Stripe.** It was built against Stripe's documented API; demo mode is fully tested. Run a few test-mode orders end to end before going live.
- Card holds expire after about 7 days, so orders should be accepted and finished within that window.
- Instant payouts: the 1.5% fee applies in demo mode only. With Stripe, instant payouts use Stripe's own fee and need an eligible debit card.
- Cash payments were removed: they bypass the payment hold, and the board review flagged them as the easiest way for orders to leave the platform.
- Not built yet: password reset emails, push/SMS notifications, pickup time slots, a maps-based distance filter, Terms and Privacy pages.
- Before launch, get a written answer on which foods a home kitchen in San Francisco can legally sell, and on insurance.
