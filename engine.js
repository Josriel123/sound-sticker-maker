// The video engine: ffmpeg compiled to WebAssembly (ffmpeg.wasm), running in a Web Worker.
//
// We use the single-threaded core on purpose. The multi-threaded one needs SharedArrayBuffer,
// which needs special response headers (COOP/COEP) that GitHub Pages can't send.
import { FFmpeg } from './vendor/ffmpeg/index.js';
import { getSettings } from './sources.js';
import { readBody } from './util.js';

// Uncompressed size of ffmpeg-core.wasm 0.12.10, used for the progress bar. The CDN sends it
// brotli-compressed (~7 MB), so Content-Length can't be used.
const WASM_BYTES = 32_232_419;
const CACHE_NAME = 'ffmpeg-core';

const STICKER_SIZE = 512; // WhatsApp stickers are 512x512
const CLIP_MAX_SIDE = 1080;

// How long each try at starting the engine may take. Starting normally takes about a second;
// the second, longer try is for slow phones.
const START_TIMEOUTS_MS = [20_000, 40_000];

let ffmpeg = null;
let starting = null; // the FFmpeg instance while it is starting up
let loadPromise = null;
const loadListeners = new Set();
let logSink = null; // receives ffmpeg's log lines while a command runs

export const isEngineReady = () => ffmpeg !== null;

/** Download (or reuse) and start the engine. Safe to call many times. onProgress gets 0..1. */
export function loadEngine(onProgress) {
  if (ffmpeg) {
    onProgress?.(1);
    return Promise.resolve(ffmpeg);
  }
  if (onProgress) {
    loadListeners.add(onProgress);
    if (starting) onProgress(0.95); // joined after the download finished: don't show 0%
  }
  if (!loadPromise) {
    const mine = boot().then(
      (instance) => {
        ffmpeg = instance;
        emitLoad(1);
        loadListeners.clear();
        return instance;
      },
      (err) => {
        // After a cancel, a newer load may already be running: leave that one alone.
        if (loadPromise === mine) {
          loadPromise = null;
          loadListeners.clear();
        }
        throw err;
      },
    );
    loadPromise = mine;
  }
  return loadPromise;
}

function emitLoad(p) {
  for (const fn of loadListeners) {
    try {
      fn(p);
    } catch {
      /* a broken listener shouldn't stop the load */
    }
  }
}

async function boot() {
  const base = getSettings().ffmpegCoreBase.replace(/\/+$/, '');
  const [coreURL, wasmURL] = await Promise.all([
    cachedBlobUrl(`${base}/ffmpeg-core.js`, 'text/javascript', base),
    cachedBlobUrl(`${base}/ffmpeg-core.wasm`, 'application/wasm', base, (got) =>
      emitLoad(Math.min(0.95, (got / WASM_BYTES) * 0.95)),
    ),
  ]);
  return startEngine(coreURL, wasmURL);
}

/**
 * Start ffmpeg in its Web Worker. If the worker script fails to load, the vendored library never
 * hears back and its load() would wait forever, so each try gets a time limit. One automatic
 * retry covers a one-off failed request; after that the user gets an error they can act on.
 */
async function startEngine(coreURL, wasmURL) {
  for (const limit of START_TIMEOUTS_MS) {
    const instance = new FFmpeg();
    instance.on('log', ({ message }) => logSink?.(message));
    starting = instance;
    let timer = 0;
    try {
      await Promise.race([
        instance.load({ coreURL, wasmURL }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('engine start timed out')), limit);
        }),
      ]);
      return instance;
    } catch (err) {
      const cancelled = starting !== instance; // cancelEngine() cleared it
      instance.terminate();
      if (cancelled) throw err;
    } finally {
      clearTimeout(timer);
      if (starting === instance) starting = null;
    }
  }
  throw new Error("The video tools didn't start. Check your connection, then try again.");
}

/**
 * Fetch a file once and keep it in Cache Storage, so the 32 MB engine isn't downloaded on every
 * visit even if the browser's normal cache drops it. Returns a blob: URL (the ffmpeg worker
 * needs same-origin URLs).
 */
async function cachedBlobUrl(url, type, base, onBytes) {
  let cache = null;
  try {
    cache = await caches.open(CACHE_NAME);
    // Drop files from older engine versions.
    for (const req of await cache.keys()) if (!req.url.startsWith(base)) cache.delete(req);
  } catch {
    cache = null; // Cache Storage is unavailable in some private modes
  }
  let res = cache ? await cache.match(url).catch(() => null) : null;
  const fromCache = Boolean(res);
  if (!res) {
    try {
      res = await fetch(url, { credentials: 'omit' });
    } catch {
      throw new Error("Couldn't download the video engine. Check your connection and try again.");
    }
    if (!res.ok) throw new Error(`Couldn't download the video engine (HTTP ${res.status}).`);
  }
  const blob = new Blob([await readBody(res, onBytes)], { type });
  if (cache && !fromCache) cache.put(url, new Response(blob, { headers: { 'Content-Type': type } })).catch(() => {});
  return URL.createObjectURL(blob);
}

/**
 * Stop whatever ffmpeg is doing. The engine reloads (from cache) on next use. A download still
 * in progress is left alone so it isn't thrown away; a start in progress is stopped, so a stuck
 * start can't block the next try.
 */
export function cancelEngine() {
  if (starting) {
    const instance = starting;
    starting = null;
    loadPromise = null;
    instance.terminate(); // rejects its load(), which ends startEngine()
    return;
  }
  if (!ffmpeg) return;
  ffmpeg.terminate();
  ffmpeg = null;
  loadPromise = null;
}

/** Run one ffmpeg command, collecting its log and turning "time=" lines into progress. */
async function run(args, totalSeconds, onProgress) {
  const log = [];
  const seen = { output: false, outputAudio: false };
  logSink = (line) => {
    log.push(line);
    if (log.length > 300) log.shift();
    if (/^Output #0/.test(line)) seen.output = true;
    else if (seen.output && /Stream #0:\d+.*: Audio:/.test(line)) seen.outputAudio = true;
    const t = /time=\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(line);
    if (t && totalSeconds > 0) {
      const done = Number(t[1]) * 3600 + Number(t[2]) * 60 + Number(t[3]);
      onProgress?.(Math.min(0.99, done / totalSeconds));
    }
  };
  try {
    const code = await ffmpeg.exec(args);
    return { code, log, seen };
  } finally {
    logSink = null;
  }
}

/** Read duration and size with ffmpeg, for files the browser can't preview (HEVC, GIF...). */
export async function probe(file) {
  await loadEngine();
  const name = `probe_${Date.now().toString(36)}.${extOf(file)}`;
  await ffmpeg.writeFile(name, new Uint8Array(await file.arrayBuffer()));
  try {
    const { log } = await run(['-hide_banner', '-i', name], 0);
    const text = log.join('\n');
    const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
    if (!d) throw new Error("Couldn't read that file. Is it a video or audio file?");
    const videoLine = log.find((l) => /Stream #\d+:\d+.*Video:/.test(l) && !/attached pic/.test(l));
    const size = videoLine ? /\b(\d{2,5})x(\d{2,5})\b/.exec(videoLine) : null;
    return {
      duration: Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]),
      width: size ? Number(size[1]) : 0,
      height: size ? Number(size[2]) : 0,
      hasVideo: Boolean(videoLine),
      hasAudio: log.some((l) => /Stream #\d+:\d+.*Audio:/.test(l)),
    };
  } finally {
    ffmpeg?.deleteFile(name).catch(() => {});
  }
}

/**
 * Make the output file.
 * job = {
 *   mode: 'sticker' | 'clip' | 'audio',
 *   main: { file, width, height },     // the video (or audio, in audio mode)
 *   start, length,                     // seconds
 *   sound: 'same' | 'other' | 'none',
 *   other: File | null, audioStart,    // the replacement sound and where it starts
 *   frame: 'square' | 'full', cropPos, // cropPos 0..1 = top/left .. bottom/right
 *   audioFormat: 'mp3' | 'ogg',
 * }
 * Returns { blob, ext, mime, hasAudio }.
 */
export async function render(job, onProgress) {
  await loadEngine();
  const id = Date.now().toString(36);
  const inMain = `main_${id}.${extOf(job.main.file)}`;
  const inOther = job.mode !== 'audio' && job.sound === 'other' ? `other_${id}.${extOf(job.other)}` : null;
  const plan = buildCommand(job, inMain, inOther, `out_${id}`);
  try {
    await ffmpeg.writeFile(inMain, new Uint8Array(await job.main.file.arrayBuffer()));
    if (inOther) await ffmpeg.writeFile(inOther, new Uint8Array(await job.other.arrayBuffer()));
    const { code, log, seen } = await run(plan.args, job.length, onProgress);
    if (code !== 0) throw new Error(explainFailure(log));
    const data = await ffmpeg.readFile(plan.out);
    return {
      blob: new Blob([data], { type: plan.mime }),
      ext: plan.ext,
      mime: plan.mime,
      hasAudio: plan.wantsAudio && seen.outputAudio,
    };
  } finally {
    for (const f of [inMain, inOther, plan.out]) if (f) ffmpeg?.deleteFile(f).catch(() => {});
  }
}

function buildCommand(job, inMain, inOther, base) {
  const T = (s) => Math.max(0, s).toFixed(3);
  // -ss/-t before -i trims the input itself, so ffmpeg only decodes the part we need.
  const input = ['-hide_banner', '-ss', T(job.start), '-t', T(job.length), '-i', inMain];

  if (job.mode === 'audio') {
    const ogg = job.audioFormat === 'ogg';
    const out = `${base}.${ogg ? 'ogg' : 'mp3'}`;
    const codec = ogg
      ? ['-c:a', 'libopus', '-b:a', '64k', '-ac', '1', '-ar', '48000'] // what WhatsApp uses for voice notes
      : ['-c:a', 'libmp3lame', '-q:a', '2'];
    return {
      out,
      ext: ogg ? 'ogg' : 'mp3',
      mime: ogg ? 'audio/ogg' : 'audio/mpeg',
      wantsAudio: true,
      args: [...input, '-map', '0:a:0', '-vn', '-map_metadata', '-1', ...codec, out],
    };
  }

  const sticker = job.mode === 'sticker';
  const out = `${base}.mp4`;
  const args = [...input];
  let audioMap = null;
  if (job.sound === 'other') {
    args.push('-ss', T(job.audioStart), '-t', T(job.length), '-i', inOther);
    audioMap = '1:a:0';
  } else if (job.sound === 'same') {
    audioMap = '0:a:0?'; // "?" = fine if the video has no sound
  }
  args.push('-map', '0:v:0');
  if (audioMap) args.push('-map', audioMap);

  const filters = [videoFilter(job, sticker ? STICKER_SIZE : CLIP_MAX_SIDE, sticker)];
  if (sticker) filters.push('fps=30');
  filters.push('format=yuv420p'); // the pixel format every phone can play
  args.push('-vf', filters.join(','));
  args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-crf', sticker ? '27' : '23');
  if (audioMap) args.push('-c:a', 'aac', '-b:a', '128k');
  else args.push('-an');
  args.push('-map_metadata', '-1', '-movflags', '+faststart', out);
  return { out, ext: 'mp4', mime: 'video/mp4', wantsAudio: Boolean(audioMap), args };
}

const even = (n) => Math.max(2, Math.floor(n / 2) * 2);

function videoFilter(job, maxSide, exactSquare) {
  const { width: w, height: h } = job.main;
  if (!w || !h) return exactSquare ? `scale=${maxSide}:${maxSide}` : `scale=${maxSide}:-2`;
  if (job.frame === 'square') {
    const side = even(Math.min(w, h));
    const x = even((w - side) * job.cropPos);
    const y = even((h - side) * job.cropPos);
    const outSide = exactSquare ? maxSide : even(Math.min(side, maxSide));
    return `crop=${side}:${side}:${x}:${y},scale=${outSide}:${outSide}`;
  }
  const k = Math.min(1, maxSide / Math.max(w, h));
  return `scale=${even(w * k)}:${even(h * k)}`;
}

function explainFailure(log) {
  const text = log.join('\n');
  if (/'1:a:0'.*matches no streams/.test(text)) return 'The other sound you picked has no audio in it.';
  if (/'0:a:0'.*matches no streams/.test(text)) return "There's no sound in this file to extract.";
  if (/'0:v:0'.*matches no streams/.test(text)) return 'This file has no video, so it can only be used for audio.';
  if (/Invalid data found when processing input/.test(text)) return "That file isn't a video or audio file the engine can read.";
  const tail = log.filter((l) => l.trim() && !/^\s*(frame|size)=/.test(l)).slice(-3).join(' · ');
  return `Processing failed: ${tail || 'unknown error'}`;
}

const EXTENSIONS = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-matroska': 'mkv',
  'video/3gpp': '3gp',
  'video/ogg': 'ogv',
  'audio/webm': 'webm',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/flac': 'flac',
  'image/gif': 'gif',
};

function extOf(file) {
  const type = (file?.type || '').split(';')[0].trim().toLowerCase();
  if (EXTENSIONS[type]) return EXTENSIONS[type];
  const m = /\.([a-z0-9]{2,5})$/i.exec(file?.name || '');
  return m ? m[1].toLowerCase() : 'bin';
}
