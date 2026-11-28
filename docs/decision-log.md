# Decision log

Newest first. Each entry: what we decided, why, what we gave up, and what would make us revisit it.

## 2026-11-28: Four rough edges found in testing

- **Decision:**
  1. Going back while a file is being made stops it and stays on the step you tapped Make on.
     Before, it also undid that step.
  2. A file with no sound is refused when picked as "another sound", not later at Make. Only
     ffmpeg can tell reliably, so the check runs only when the engine is already loaded;
     otherwise Make still reports it.
  3. TikTok lookup errors no longer show the lookup service's own wording. The user gets what to
     do next, and the raw reason goes to the browser console.
  4. Sheets open scrolled to the top. On short screens the automatic focus on the bottom button
     hid the heading.
- **Why:** Found in the test pass on 2026-11-28. Each one left a phone user confused or a step
  further back than expected.
- **Gave up:** For 1, "making" still isn't its own history entry; the popstate handler puts the
  step back with `pushState`, which drops any forward history. For 2, no check when the engine
  isn't loaded (we won't download 7 MB just to check a file).
- **Revisit if:** History handling grows more cases. Then make "making" a real history entry.

## 2026-11-28: Time limit and one retry when the video engine starts

- **Decision:** Starting ffmpeg in its Web Worker gets a time limit: 20 s, then one automatic
  retry with 40 s (`START_TIMEOUTS_MS` in `engine.js`). If both fail, the user sees "The video
  tools didn't start. Check your connection, then try again." Cancel now also stops a start in
  progress. A download in progress is left running so it isn't thrown away.
- **Why:** On the first test of the live GitHub Pages site (2026-11-28), the request for
  `vendor/ffmpeg/worker.js` was aborted once. The vendored library never hears back from a
  worker that failed to load, so its `load()` waited forever: the screen sat at 95% with no
  message, and Cancel then Make stayed stuck until a page reload. The abort did not reproduce in
  two later runs, so its cause is unknown (a first-visit service worker race is a guess).
- **Gave up:** A precise error. `vendor/ffmpeg/` is copied verbatim and keeps its worker
  private, so we can't listen for the worker's own error event. A timeout is the only signal,
  and a truly failing start takes 60 s to report.
- **Revisit if:** Slow phones hit the limit on a healthy start (raise the numbers), or the abort
  turns out to be common (then find the cause instead of retrying).

## 2026-11-27: Step-by-step interface, one screen per step, no page scrolling

- **Decision:** Replace the single long page with a wizard: start (paste) → what to make →
  pick the moment → sound (or format) → making → done. Each screen fits the viewport. A
  filmstrip trimmer with handles replaces the sliders. Square crops are set by dragging the
  video. Each step is a browser history entry, so the back gesture goes back a step. Visual
  style: dark, one lime accent, chunky "press-down" buttons, the phone's system font.
- **Why:** The user found the first version hard to look at and asked for step by step, with
  nothing to scroll. Research on 2026-11-27:
  - [cobalt.tools](https://cobalt.tools): one paste box and one button above the fold.
  - Duolingo's web onboarding: one question per screen, progress bar, a pinned primary button.
  - Mobile trimmer write-ups: handles outside the clip, the kept range highlighted, the frame
    shown while dragging
    ([img.ly](https://img.ly/blog/designing-a-timeline-for-mobile-video-editing/),
    [Screens Design](https://screensdesign.com/articles/mobile-video-trimming-timeline-ux/)).
  - [NN/g](https://www.nngroup.com/articles/wizards/): wizards suit novices and infrequent
    tasks, which this is.
- **Gave up:** Seeing every option at once. Power users take 2–3 extra taps. The trimmer is
  coarse on long sources (a 10-minute video is ~1.7 s per pixel), so the ±0.1 s nudge buttons
  are the precise control.
- **Guarantee:** Every screen was measured with no overflow at 360×560 and 320×470 (desktop
  Chromium, phone-sized viewport). Very large text settings, or a phone turned sideways, can
  still overflow. Then only the step's middle part scrolls, so nothing is cut off.
- **Revisit if:** Real-phone testing shows a step that doesn't fit, or people miss options that
  now sit on later screens.

## 2026-11-27: Ship v1 as a static site with all processing in the browser

### 1. Hand the sticker to WhatsApp's own "Create sticker", don't send it ourselves

- **Decision:** The app outputs an MP4 with sound. The user saves it and makes the sticker in
  WhatsApp (Create sticker → pick video → keep original sound).
- **Why:** It's the only route that works from a phone browser with no install. The alternatives
  all log into the user's WhatsApp with an unofficial client (Baileys, a WhatsApp Web protocol
  library), or a desktop browser extension that injects into WhatsApp Web. Those projects' own
  READMEs warn of account bans, they need a server or a desktop, and WhatsApp updates break them.
- **Gave up:** One-tap delivery. Users need a WhatsApp version with sound stickers (Android beta
  2.26.47.1+, rolling out). The app does not produce WhatsApp's internal format (WebP +
  embedded OGG Opus).
- **Revisit if:** WhatsApp ships an official import path for sound stickers (for example, sticker
  pack apps getting audio support).

### 2. Look up TikTok videos through tikwm.com from the browser

- **Decision:** `GET https://www.tikwm.com/api/?hd=1&url=<tiktok url>`, then download `hdplay`
  (falling back to `play`, then `wmplay`) straight from TikTok's CDN.
- **Why:** Checked on 2026-11-27: both tikwm's API and TikTok's CDN send
  `Access-Control-Allow-Origin: *`, so a GitHub Pages site can do it with no backend. The cobalt
  public API forbids third-party use, and self-hosting cobalt needs a server.
- **Gave up:** Independence. tikwm is unofficial, took ~10 s per lookup in testing, and can
  rate-limit or vanish.
- **Revisit if:** tikwm fails or adds auth. Then swap `resolveTikTok()` in `sources.js` for a
  self-hosted cobalt instance or a small Worker. Upload remains the fallback.

### 3. ffmpeg.wasm 0.12, single-threaded core, from jsDelivr

- **Decision:** Vendor the `@ffmpeg/ffmpeg` 0.12.15 wrapper (its worker must be same-origin).
  Load `@ffmpeg/core` 0.12.10 (ESM) from jsDelivr into blob URLs, cached in Cache Storage.
- **Why:** It needs no special headers. The multi-threaded core needs SharedArrayBuffer, which
  needs COOP/COEP headers that GitHub Pages can't set. jsDelivr serves the 32 MB wasm
  brotli-compressed (~7 MB) with CORS and immutable caching. Keeping it out of the repo keeps
  clones small.
- **Gave up:** Speed. Single-threaded is slower, so stickers use `-preset ultrafast`.
- **Revisit if:** Phone render times turn out painful. Then try `coi-serviceworker` plus the
  multi-threaded core.

### 4. Other sites: optional resolver and optional proxy, neither bundled

- **Decision:** Direct file links are fetched as-is. An optional Cloudflare Worker proxy
  (`proxy/`, locked to `ALLOWED_ORIGINS`) handles hosts without CORS. An optional
  cobalt-compatible API handles page links (YouTube, Instagram, X).
- **Why:** GitHub Pages can't run server code, and an open proxy would be abused. Keeping both
  optional keeps the default deploy a single static site.
- **Gave up:** Out-of-the-box support for non-TikTok page links.

### 5. No build step, no framework

- **Decision:** Plain ES modules, HTML and CSS, served as-is.
- **Why:** "Hosted on GitHub" with nothing to install. Any push to `main` is the deploy.
