// Privacy policy (/privacy) and terms of service (/terms). Google and Apple sign-in ask for links to both.
// Plain language, describing what this app actually stores and does. Have a lawyer review before relying on it.
// Set SUPPORT_EMAIL to show a contact address.
const UPDATED = 'December 17, 2026';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function contact() {
  const email = (process.env.SUPPORT_EMAIL || '').trim();
  return email && /^[^\s@<>"]+@[^\s@<>"]+$/.test(email)
    ? `email <a href="mailto:${esc(email)}">${esc(email)}</a>`
    : 'contact the Chefy team';
}

function page(title, body) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>${title}: Chefy</title>
  <meta name="theme-color" content="#fcfdff">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/vendor/fonts/inter/latin-400.css">
  <link rel="stylesheet" href="/vendor/fonts/inter/latin-600.css">
  <link rel="stylesheet" href="/vendor/fonts/inter/latin-900.css">
  <link rel="stylesheet" href="/vendor/fonts/bricolage-grotesque/latin-700.css">
  <link rel="stylesheet" href="/landing.css">
</head>
<body>
  <main class="container legal">
    <a class="legal-home" href="/"><img src="/logo.svg" alt="" width="34" height="30"><span class="wordmark">Chefy</span></a>
    <h1>${title}</h1>
    <p class="legal-updated">Last updated ${UPDATED}</p>
    ${body}
    <nav class="legal-links" aria-label="Legal"><a href="/privacy">Privacy policy</a><a href="/terms">Terms of service</a><a href="/app#/">Open Chefy</a></nav>
  </main>
</body>
</html>`;
}

function renderPrivacy() {
  return page('Privacy policy', `
    <p>Chefy is a marketplace where people order homemade food from cooks in their neighborhood. This page explains what we collect, why, and what you can do about it.</p>

    <h2>What we collect</h2>
    <ul>
      <li><strong>Your account:</strong> your name, email address, and, if you add them, your neighborhood and phone number. If you sign in with Google or Apple, we receive your name, email address and an account ID from them, and nothing else. Apple may give us a private relay address instead of your real email.</li>
      <li><strong>Orders:</strong> what you ordered, from whom, when, pickup or delivery details, tips, and any reviews or problem reports you write.</li>
      <li><strong>Cooks:</strong> kitchen name, description, pickup address, menu, dish photos, and the food permit details and photo you upload so we can check it.</li>
      <li><strong>Payments:</strong> card payments and cook payouts are handled by Stripe. Your full card number and bank details go to Stripe, not to us. We keep the payment status and amounts for each order.</li>
      <li><strong>One cookie</strong> that keeps you signed in, and a short-lived one during Google or Apple sign-in. We don't use advertising or tracking cookies.</li>
    </ul>

    <h2>How we use it</h2>
    <ul>
      <li>To run your account, take orders and pass them to the cook, hold and charge payments, and pay cooks.</li>
      <li>To show a cook's pickup address to a customer only after that customer's order is paid for.</li>
      <li>To show the cook your name and order details so they can prepare it.</li>
      <li>To check cooks' permits, handle refunds and problem reports, and prevent fraud and abuse.</li>
    </ul>
    <p>We don't sell your information and we don't use it for advertising.</p>

    <h2>Who else sees it</h2>
    <ul>
      <li><strong>The other side of your order:</strong> the cook sees your name and order; you see the cook's kitchen and, once paid, the pickup address.</li>
      <li><strong>Stripe</strong> processes payments and payouts (<a href="https://stripe.com/privacy">Stripe's privacy policy</a>).</li>
      <li><strong>Cloudflare</strong> hosts Chefy and stores its data.</li>
      <li><strong>Google or Apple</strong>, only if you choose to sign in with them.</li>
      <li>Authorities, when the law requires it.</li>
    </ul>

    <h2>How long we keep it</h2>
    <p>We keep your account while you use Chefy. Order and payment records may be kept for as long as tax and accounting rules require, even after an account is deleted.</p>

    <h2>Your choices</h2>
    <p>You can change your name, neighborhood and phone number in the app. To get a copy of your data or delete your account, ${contact()}. If you signed in with Google or Apple, you can also remove Chefy's access from your Google or Apple account settings.</p>

    <h2>Children</h2>
    <p>Chefy isn't meant for children under 13, and we don't knowingly collect their information.</p>

    <h2>Changes</h2>
    <p>If we change this policy, we'll update the date at the top. For significant changes, we'll tell you in the app.</p>

    <h2>Contact</h2>
    <p>Questions about privacy? ${contact().replace(/^./, c => c.toUpperCase())}.</p>`);
}

function renderTerms() {
  return page('Terms of service', `
    <p>These terms apply when you use Chefy, as a customer or as a cook. By creating an account or placing an order, you agree to them.</p>

    <h2>What Chefy is</h2>
    <p>Chefy connects customers with independent home cooks. Cooks are not Chefy's employees; each cook prepares and sells their own food and is responsible for it. Chefy runs the app, checks cooks' permit documents and handles payments.</p>

    <h2>Accounts</h2>
    <ul>
      <li>Give accurate information and keep your sign-in secure. You're responsible for what happens in your account.</li>
      <li>You must be old enough to enter a contract where you live.</li>
      <li>We may suspend or close accounts that break these terms or put others at risk.</li>
    </ul>

    <h2>For customers</h2>
    <ul>
      <li>When you order, your card is held for the total. You're charged when the cook marks the order ready. If the cook declines or the order is cancelled, the hold is released.</li>
      <li>Prices are set by cooks. Your total also shows Chefy's service fee, any delivery fee and any tip before you pay.</li>
      <li>Check dish descriptions for ingredients and allergens and ask the cook if you're unsure. Home kitchens may handle common allergens.</li>
      <li>If something is wrong with an order, report it in the app. We review reports and may refund you.</li>
    </ul>

    <h2>For cooks</h2>
    <ul>
      <li>You must hold any permit or license your area requires to sell food from your home, keep it current, and follow food safety rules. Chefy checks the documents you upload, but doesn't inspect kitchens and doesn't guarantee that any cook complies with the law.</li>
      <li>You're responsible for your food, including its safety, labeling, ingredients and allergens, and for your own taxes.</li>
      <li>Chefy keeps a commission from each paid order, shown in your kitchen before you start. The rest is paid out to you through Stripe, under Stripe's terms.</li>
      <li>Accept only orders you can make, and mark them ready only when they are.</li>
    </ul>

    <h2>Not allowed</h2>
    <p>Fraud, fake reviews or orders, harassment, selling anything other than the food you list, taking payments outside Chefy for orders found through Chefy, or trying to break or misuse the app.</p>

    <h2>Liability</h2>
    <p>Chefy is provided as is. To the extent the law allows, Chefy isn't responsible for food prepared by cooks, or for indirect or consequential losses, and our total liability to you is limited to the fees you paid Chefy in the past three months. Nothing here limits rights you have under consumer protection law.</p>

    <h2>Changes</h2>
    <p>We may update these terms. We'll change the date at the top, and tell you in the app about significant changes. If you keep using Chefy after that, the new terms apply.</p>

    <h2>Contact</h2>
    <p>Questions about these terms? ${contact().replace(/^./, c => c.toUpperCase())}.</p>`);
}

module.exports = { renderPrivacy, renderTerms };
