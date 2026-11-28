# Sound Sticker Maker: notes for Claude

Static, mobile-first web app: TikTok link (or upload / direct link) → sound-sticker MP4, trimmed
clip, or audio (MP3 / OGG Opus). Hosted on GitHub Pages; everything runs in the browser.

## Ground rules

- **No build step, no framework, no npm runtime deps.** Plain ES modules served as-is. Don't add a
  bundler unless asked.
- **No backend.** Anything server-side is optional and lives in `proxy/` (Cloudflare Worker).
- **A push to `main` deploys the site** (GitHub Pages from `main` / root). Never push without the
  user saying so.
- Decisions go in `README.md` + `docs/decision-log.md` + this file, in the same commit.
- User-facing text is plain English for non-technical phone users. Errors say what to do next.

## Files

- `app.js`: UI state and wiring. One screen per step (start → type → moment → sound, or format
  for audio → making → done; "other" is a side screen off sound). Each step is a history entry, so
  the phone's back gesture goes back a step. `trimmer.js`: the handles-and-window range picker.
  `visuals.js`: filmstrip frames and waveform peaks for the trimmer track.
- `sources.js`: link → file (tikwm for TikTok, optional cobalt, direct, optional proxy).
  `engine.js`: ffmpeg.wasm load/cache and the ffmpeg command per output. `util.js`: helpers.
  `config.js`: host defaults (public: no secrets).
- `styles.css`: design tokens in `:root` (dark, one lime accent). System fonts and an inline SVG
  icon sprite in `index.html`: no web fonts or icon libraries.
- `vendor/ffmpeg/`: `@ffmpeg/ffmpeg` 0.12.15 ESM dist, copied verbatim. Upgrade by replacing the
  files. The core version is set in `config.js` (`ffmpegCoreBase`), and `WASM_BYTES` in
  `engine.js` must match the new core's uncompressed wasm size (it drives the progress bar).
- `sw.js`: network-first shell cache. Bump `CACHE` if you need to force-evict old shells.

## Key decisions (details in docs/decision-log.md)

1. Output an MP4 and let WhatsApp's own "Create sticker" add it. Never send through unofficial
   WhatsApp clients (ban risk).
2. TikTok lookup via tikwm.com (CORS-enabled, unofficial, ~10 s, may break). `resolveTikTok()`
   is the swap point.
3. ffmpeg.wasm single-threaded core from jsDelivr (GitHub Pages can't send COOP/COEP headers).
4. Step-by-step UI with no page scrolling: each screen fits the viewport (`100dvh`), and media
   previews shrink to fit. Only a step's middle part (`.body`) may scroll, as a fallback for very
   large text. Keep new content inside that budget rather than adding scroll.

5. Starting the engine has a time limit and one automatic retry (`START_TIMEOUTS_MS` in
   `engine.js`). The vendored `load()` never settles if its worker script fails to load, so
   don't call it without the limit. To test: replace `window.Worker` with one that never answers
   before tapping Make.

6. "Making" is not a history entry. Back during making is handled in the `popstate` listener in
   `app.js`, which stops the job and re-pushes the step it started from. Keep that in mind when
   touching history code.
7. Errors from outside services (tikwm) are never shown raw. Map them to plain English in
   `sources.js` and `console.warn` the original.

## Run and test

- `node scripts/serve.mjs` → http://localhost:5173 (also `.claude/launch.json` → "app").
- Reference video: `https://www.tiktok.com/@epicsstyle/video/7546204762321079608` (12.5 s,
  576×1024, has sound). `?url=<link>` auto-loads it.
- Expected results (desktop Chromium, 2026-11-27):
  - Sticker: 512×512, 6.0 s, stereo AAC, ~340 KB, ~1 s.
  - Clip: 576×1024, ~1.4 MB.
  - MP3: ~260 KB. OGG: mono, ~100 KB.
- To check that audio is really there, decode the output with `OfflineAudioContext.decodeAudioData`
  and look at the peak level.
- No-scroll check: at 360×560 and 320×470, on every screen,
  `.screen:not([hidden]) .body` should have `scrollHeight - clientHeight === 0`.
