// Node entry point (npm start). On Cloudflare the same app runs from worker/index.js.
const { createApp } = require('./src/app');
const { sweepAbandoned } = require('./src/api');
const pay = require('./src/payments');

const app = createApp();

// Unpaid checkouts are dropped after an hour
setInterval(sweepAbandoned, 10 * 60000).unref();

const port = Number(process.env.PORT || 3000);
if (require.main === module) {
  app.listen(port, () => {
    console.log(`Chefy running on http://localhost:${port}  (payments: ${pay.MODE}${pay.MODE === 'demo' ? ', no real charges' : ''})`);
  });
}

module.exports = app;
