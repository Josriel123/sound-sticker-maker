# Sound Sticker Maker

A phone-friendly web app that turns a **TikTok link** into a **WhatsApp sticker with sound**. It
can also give you just the trimmed **clip** or **just the audio** (MP3 or OGG). Everything runs in
the browser, so the whole app is a static site you can host on **GitHub Pages**.

Example: paste the Westcol "dark energy" TikTok
(`https://www.tiktok.com/@epicsstyle/video/7546204762321079608`). You get a 512×512, 6-second
video with the original sound, ready for WhatsApp's sticker maker.

## Using it

The app walks you through one screen at a time. Nothing on the page scrolls.

1. **Paste a link.** In TikTok tap *Share → Copy link*, then tap **Paste**. You can also upload a
   video or audio file from your phone, or paste a direct link to a file.
2. **What do you want to make?**
   - **Sound sticker**: a square MP4 with sound, 6 s by default (up to 10 s).
   - **Clip**: a trimmed MP4 of the whole frame (or square).
   - **Audio only**: MP3, or OGG Opus (the format of WhatsApp voice notes).
3. **Pick the moment.** Drag the handles on the filmstrip (the dimmed part is cut). The arrows
   next to the length nudge it by 0.1 s. Tap the video to play just that part. For a square, drag
   the video up or down to choose what's in frame.
4. **Sound** (or **Format** for audio): keep the original, use the sound from **another** TikTok
   or file (you choose which part of it plays), or none.
5. **Save it**, then in WhatsApp: open a chat → sticker button → **Create sticker** → pick the
   video → tap the **sound** button → keep the **original sound** → send. The app shows these
   steps after you save a sticker.

The back button (or the phone's back gesture) goes back one step and keeps your choices.

On Android, **Add to Home screen** installs it as an app. It then appears in TikTok's *Share* menu,
so you don't even have to copy the link.

## WhatsApp sound stickers: what we know (as of 27 Nov 2026)

- WhatsApp is **rolling out** stickers with sound: Android beta **2.26.47.1** and later, plus some
  iPhone users. WhatsApp hasn't announced a date for everyone.
  ([WABetaInfo](https://wabetainfo.com/whatsapp-is-rolling-out-new-sound-sticker-messages-on-android/),
  [GSMArena](https://www.gsmarena.com/whatsapp_starts_rolling_out_stickers_with_sound_heres_how_they_work-news-75640.php))
- You make them **inside WhatsApp from a video**. You can keep the video's original sound, pick a
  preset, import a track, or record your voice. They play muted until the recipient taps the 🔊
  icon, then loop three times.
- **"You can create them with a git repo"** refers to open-source projects such as
  [wa-sound-sticker-maker](https://github.com/vinay0x/wa-sound-sticker-maker),
  [soundsticker](https://github.com/touchzada/soundsticker) and
  [whatsapp-audio-stickers](https://github.com/KaraBala10/whatsapp-audio-stickers). They log into
  your WhatsApp as a linked device with an *unofficial* client (Baileys) or inject code into
  WhatsApp Web. Then they build the sticker message by hand: a 512×512 animated WebP plus an
  OGG Opus sound embedded in the message. Their own READMEs warn that this breaks WhatsApp's terms
  and **can get your number restricted**, and that WhatsApp updates can break them.
- **This app deliberately doesn't do that.** It makes the video, and WhatsApp's own sticker maker
  does the rest. No login, no account risk, no server. The cost is three taps inside WhatsApp, and
  you need a WhatsApp version that has the feature. Until then, the sticker is silent.

## Put it on GitHub Pages

No build step. The repo *is* the website.

1. Create a repository on GitHub and push this folder to `main`.
2. In the repo: **Settings → Pages → Build and deployment → Source: Deploy from a branch →
   `main` / `(root)`**.
3. After a minute it's live at `https://<your-username>.github.io/<repo-name>/`.
4. Optional: set `repoUrl` in `config.js` to show a "Source code" link in the footer.

From then on, every push to `main` is a deploy.

## How it works

```
TikTok link ──► tikwm.com API ──► TikTok CDN (.mp4) ──► ffmpeg.wasm in your browser ──► MP4 / MP3 / OGG
                 (finds the file)   (downloads it)        (trim, crop, swap sound)        (save / share)
```

- **Finding the video.** TikTok has no public download API, so the app asks
  [tikwm.com](https://www.tikwm.com) for the watermark-free file. tikwm and TikTok's video servers
  both send `Access-Control-Allow-Origin: *` (checked 27 Nov 2026), which is what lets a plain web
  page download the file. That's also why no backend is needed.
- **Processing.** [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm) is the ffmpeg video
  tool compiled to WebAssembly so it runs in the browser. We use the **single-threaded** build:
  the faster multi-threaded one needs special server headers (COOP/COEP) that GitHub Pages can't
  send. The engine is ~7 MB to download (32 MB unpacked) and is cached after the first time.
  Starting it has a time limit (20 s, then one retry with 40 s), so a failed start shows an
  error instead of waiting forever.
- **Outputs:**
  - Sticker: 512×512 H.264 + AAC MP4 at 30 fps.
  - Clip: H.264 + AAC, longest side ≤ 1080 px.
  - Audio: MP3 (LAME VBR ~190 kbps) or OGG Opus mono 48 kHz 64 kbps.
- **The interface** is one screen per step, each sized to the phone's screen, so the page never
  scrolls. Media previews shrink to fit short screens. The patterns come from apps that do this
  well: [cobalt.tools](https://cobalt.tools) (one paste box, one big button), Duolingo's
  onboarding (one question per screen, progress bar, chunky buttons) and mobile video editors'
  trimmers (handles outside the clip, the cut part dimmed). No web fonts or icon libraries: the
  phone's own font and a small built-in icon set.

| File | What it does |
| --- | --- |
| `index.html`, `styles.css` | The screens, icons and styles (mobile-first, no framework) |
| `app.js` | UI: one screen per step, loading media, preview, making and saving the result |
| `trimmer.js` | The filmstrip range picker (handles, sliding window, keyboard support) |
| `visuals.js` | Video frames and the sound waveform shown in the trimmer |
| `sources.js` | Link → file: TikTok via tikwm, optional cobalt resolver, direct links, optional proxy |
| `engine.js` | ffmpeg.wasm loading/caching and the ffmpeg commands for each output |
| `config.js` | Defaults for whoever hosts it (proxy, resolver, engine CDN, repo link) |
| `sw.js`, `manifest.webmanifest`, `icons/` | Installable app + "Share to" target on Android |
| `vendor/ffmpeg/` | The ffmpeg.wasm JavaScript wrapper (MIT), copied so its worker is same-origin |
| `proxy/` | Optional Cloudflare Worker for direct links from sites that block other websites |
| `scripts/serve.mjs` | Local test server |

## Other sites (YouTube, Instagram, X…)

- **Direct file links** (ending in `.mp4`, `.mp3`, …) work when the host allows other websites to
  download them. When it doesn't, deploy the optional [proxy](proxy/README.md) or upload the file
  instead.
- **Page links** need something that understands the site. The app can use a
  [cobalt](https://github.com/imputnet/cobalt) API, added in *Settings* or `config.js`. You have to
  run your own instance: the public cobalt.tools API doesn't allow other sites to use it.

## Limits and risks

- **tikwm.com is an unofficial third-party service.** It can be slow (lookups took ~10 s in
  testing), rate-limited, or disappear. If that happens, *Upload* still works, and
  `resolveTikTok()` in `sources.js` is the single place to swap in another source. Its error
  text is never shown to users as-is; the original reason is in the browser console.
- **Not yet tried on a real phone.** It was tested in a phone-sized Chromium window: a 6-second
  sticker took ~1 s on a desktop CPU. Phones will be slower, probably several seconds.
- **WhatsApp's exact length limit for video stickers isn't published.** The app caps stickers at
  10 s (default 6 s), the sound length the open-source sticker tools use.
- Respect creators: only use clips you have the right to use.

## Privacy

Media is processed on the device. Uploaded files never leave it. A TikTok link is sent to
tikwm.com, with TikTok's tracking parameters (`web_id`, `sender_device`, …) removed first. The
video then downloads straight from TikTok. No analytics, no cookies.

## Run it locally

```powershell
node scripts/serve.mjs
```

Then open http://localhost:5173. Add `?url=<tiktok link>` to load a link straight away (that's how
the Android share menu opens it).

## Credits and licenses

- [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm): `@ffmpeg/ffmpeg` (MIT) is vendored in
  `vendor/ffmpeg/`. `@ffmpeg/core` (GPL-2.0-or-later) is loaded from jsDelivr at runtime.
- No license has been chosen for this project's own code yet.
