// Cloudflare entry point.
//  - Front-end files (public/, plus fonts and icons copied in by scripts/copy-vendor.js) are static assets.
//  - /app is the app shell (public/index.html).
//  - Everything else (/, /api/*, /uploads/*) goes to one Durable Object that runs the Express app
//    with its own SQLite database, so data persists between deploys and restarts.
import { DurableObject } from 'cloudflare:workers';
import { httpServerHandler } from 'cloudflare:node';
import { useDatabase } from '../src/db.js';
import { createApp } from '../src/app.js';
import { sweepAbandoned } from '../src/api.js';
import { durableObjectDatabase } from './sqlite-do.js';

const PORT = 8080;
const SWEEP_MS = 10 * 60000;
const handler = httpServerHandler({ port: PORT });
let listening = false;

export class Chefy extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      useDatabase(durableObjectDatabase(ctx.storage));
      if (!listening) { createApp({ serveStatic: false }).listen(PORT); listening = true; }
      if (!(await ctx.storage.getAlarm())) await ctx.storage.setAlarm(Date.now() + SWEEP_MS);
    });
  }

  fetch(request) {
    return handler.fetch(request, this.env, this.ctx);
  }

  // Unpaid checkouts are dropped after an hour (the Node server does this with setInterval)
  async alarm() {
    try { sweepAbandoned(); }
    finally { await this.ctx.storage.setAlarm(Date.now() + SWEEP_MS); }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/app' || url.pathname === '/app/') {
      const shell = await env.ASSETS.fetch(new Request(new URL('/index.html', url), { headers: request.headers }));
      const res = new Response(shell.body, shell);
      res.headers.set('Cache-Control', 'no-cache');
      return res;
    }
    // Express reads the client address from X-Forwarded-For (used for sign-in rate limits)
    const headers = new Headers(request.headers);
    const ip = request.headers.get('CF-Connecting-IP');
    if (ip) headers.set('X-Forwarded-For', ip);
    headers.set('X-Forwarded-Proto', 'https');
    const stub = env.CHEFY.get(env.CHEFY.idFromName('main'));
    return stub.fetch(new Request(request, { headers }));
  }
};
