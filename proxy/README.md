# Optional download proxy

**You don't need this for TikTok links.** TikTok's video servers allow other websites to download
their files, so the app fetches them straight from your phone.

You only need the proxy for **direct file links from sites that block other websites** (no CORS
headers). Without it, people can still save the file to their phone and use **Upload**.

GitHub Pages can only serve static files, so the proxy has to run somewhere else. This one is a
[Cloudflare Worker](https://developers.cloudflare.com/workers/). The free plan allows 100,000
requests a day.

## Deploy

1. Edit `wrangler.toml` and set `ALLOWED_ORIGINS` to your site, e.g. `https://yourname.github.io`.
   The Worker refuses every other website, so nobody else can use it as a free proxy. (This
   blocks other *websites*, not scripts, since those can fake the `Origin` header.)
2. From this folder:

   ```powershell
   npx wrangler deploy
   ```

   The first run asks you to log in to Cloudflare.
3. Copy the `https://sound-sticker-proxy.<you>.workers.dev` address it prints and either:
   - put it in `config.js` as `proxyUrl` (everyone using your site gets it), or
   - paste it in the app under **Settings → Download proxy URL** (only your browser).

## What it does

`GET /?url=<file URL>`: fetches the file and returns it with CORS headers. It passes `Range`
through, refuses files over 200 MB, and drops cookies and other upstream headers.
