/**
 * Optional download proxy for Sound Sticker Maker (Cloudflare Worker).
 *
 * Why it exists: browsers only let a page read a file from another site if that site sends CORS
 * headers. TikTok's CDN does, so TikTok links never need this. Many other file hosts don't; this
 * Worker fetches the file server-side and hands it back with CORS headers.
 *
 * Usage from the app: GET https://<your-worker>.workers.dev/?url=<encoded file URL>
 *
 * ALLOWED_ORIGINS (required, comma-separated) limits which websites may use it, e.g.
 * "https://yourname.github.io". Without it the Worker refuses every request, so it can't be
 * used as an open proxy by other sites.
 */
const MAX_BYTES = 200 * 1024 * 1024;
const PASS_HEADERS = ['Content-Type', 'Content-Length', 'Content-Range', 'Accept-Ranges', 'Last-Modified', 'ETag'];

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean);
    const cors = {
      'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0] || 'null',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Range',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Type, Content-Range',
      Vary: 'Origin',
    };
    const reply = (status, text) => new Response(text, { status, headers: { ...cors, 'Content-Type': 'text/plain' } });

    if (allowed.length === 0) return reply(500, 'Set the ALLOWED_ORIGINS variable first (see proxy/README.md).');
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET') return reply(405, 'Only GET is supported.');
    if (!allowed.includes(origin)) return reply(403, 'This website is not allowed to use this proxy.');

    let target;
    try {
      target = new URL(new URL(request.url).searchParams.get('url'));
    } catch {
      return reply(400, 'Add ?url=<file URL>.');
    }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') return reply(400, 'Only http(s) links.');

    const headers = { 'User-Agent': 'Mozilla/5.0 (compatible; SoundStickerProxy/1.0)', Accept: '*/*' };
    const range = request.headers.get('Range');
    if (range) headers.Range = range;

    let upstream;
    try {
      upstream = await fetch(target, { headers, redirect: 'follow' });
    } catch {
      return reply(502, 'Could not reach that site.');
    }
    if (Number(upstream.headers.get('Content-Length') || 0) > MAX_BYTES) return reply(413, 'File too large.');

    const out = new Headers(cors);
    for (const name of PASS_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) out.set(name, value);
    }
    out.set('Cache-Control', 'no-store');
    return new Response(upstream.body, { status: upstream.status, headers: out });
  },
};
