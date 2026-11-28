// What the trimmer's track shows: a filmstrip of video frames, or the sound's waveform.
// Both are best-effort. If the browser can't decode the file, the track just stays plain.

const PLACEHOLDER = ['#1b1b22', '#202029'];

/**
 * Grab `count` evenly spaced frames from a video URL (a blob: URL, so the canvas isn't
 * "tainted"). Calls onFrame(frames) after each one so the strip can fill in as it goes.
 */
export async function extractFrames(url, { duration, count, height = 120, onFrame, isStale = () => false }) {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  // Some phones only decode frames for videos that are in the page, so park it off-screen.
  v.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
  document.body.append(v);
  const frames = [];
  try {
    v.src = url;
    v.load();
    await waitFor(v, 'loadeddata', 10000);
    const aspect = v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 9 / 16;
    const width = Math.max(1, Math.round(height * aspect));
    for (let i = 0; i < count && !isStale(); i++) {
      await seekTo(v, Math.min(duration - 0.05, ((i + 0.5) * duration) / count));
      const c = document.createElement('canvas');
      c.width = width;
      c.height = height;
      c.getContext('2d').drawImage(v, 0, 0, width, height);
      frames.push(c);
      onFrame?.(frames);
    }
  } catch {
    // No filmstrip for this file; the plain track is fine.
  } finally {
    v.removeAttribute('src');
    v.load();
    v.remove();
  }
  return frames;
}

function waitFor(target, type, ms) {
  return new Promise((resolve, reject) => {
    const done = (fn) => () => {
      clearTimeout(timer);
      target.removeEventListener(type, ok);
      target.removeEventListener('error', bad);
      fn();
    };
    const ok = done(resolve);
    const bad = done(() => reject(new Error(`${type} failed`)));
    const timer = setTimeout(done(() => reject(new Error(`${type} timed out`))), ms);
    target.addEventListener(type, ok);
    target.addEventListener('error', bad);
  });
}

function seekTo(video, t) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      video.removeEventListener('seeked', done);
      resolve();
    };
    const timer = setTimeout(done, 2500);
    video.addEventListener('seeked', done);
    video.currentTime = t;
  });
}

/** Draw the frames side by side across the canvas, cropping each to fill its slot. */
export function paintFrames(canvas, frames, count) {
  const ctx = canvas.getContext('2d');
  const { width: W, height: H } = canvas;
  ctx.clearRect(0, 0, W, H);
  for (let i = 0; i < count; i++) {
    const x = Math.round((i * W) / count);
    const w = Math.round(((i + 1) * W) / count) - x;
    const f = frames[i];
    if (!f) {
      ctx.fillStyle = PLACEHOLDER[i % 2];
      ctx.fillRect(x, 0, w, H);
      continue;
    }
    const slot = w / H;
    const own = f.width / f.height;
    let [sx, sy, sw, sh] = [0, 0, f.width, f.height];
    if (own > slot) {
      sw = f.height * slot;
      sx = (f.width - sw) / 2;
    } else {
      sh = f.width / slot;
      sy = (f.height - sh) / 2;
    }
    ctx.drawImage(f, sx, sy, sw, sh, x, 0, w, H);
  }
}

/**
 * Loudness over time, as `buckets` values from 0 to 1. Decodes at a low sample rate to keep
 * memory down on phones. Returns null when the file is too big or has no readable sound.
 */
export async function computePeaks(file, buckets = 600) {
  if (!file || file.size > 80 * 1024 * 1024) return null;
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Ctx) return null;
  let ctx = null;
  for (const rate of [8000, 22050, 44100]) {
    try {
      ctx = new Ctx(1, 1, rate);
      break;
    } catch {
      // This browser doesn't allow that sample rate; try the next one.
    }
  }
  if (!ctx) return null;
  const data = await file.arrayBuffer();
  const audio = await new Promise((resolve, reject) => {
    const p = ctx.decodeAudioData(data, resolve, reject); // older Safari only supports callbacks
    if (p && typeof p.then === 'function') p.then(resolve, reject);
  });
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  const n = channels[0]?.length || 0;
  if (!n) return null;
  const peaks = new Float32Array(buckets);
  let top = 0;
  for (let b = 0; b < buckets; b++) {
    const from = Math.floor((b * n) / buckets);
    const to = Math.max(from + 1, Math.floor(((b + 1) * n) / buckets));
    let m = 0;
    for (const ch of channels) {
      for (let i = from; i < to && i < n; i++) {
        const v = Math.abs(ch[i]);
        if (v > m) m = v;
      }
    }
    peaks[b] = m;
    if (m > top) top = m;
  }
  if (top === 0) return null; // silent
  for (let b = 0; b < buckets; b++) peaks[b] = Math.pow(peaks[b] / top, 0.7);
  return peaks;
}

/** Draw rounded waveform bars. With no peaks, draws an empty track. */
export function paintWave(canvas, peaks, color = '#f5f5f7') {
  const ctx = canvas.getContext('2d');
  const { width: W, height: H } = canvas;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = PLACEHOLDER[0];
  ctx.fillRect(0, 0, W, H);
  if (!peaks) return;
  const scale = W / Math.max(1, canvas.clientWidth || W);
  const bar = Math.max(2, Math.round(3 * scale));
  const gap = Math.max(1, Math.round(2 * scale));
  const count = Math.floor(W / (bar + gap));
  ctx.fillStyle = color;
  for (let i = 0; i < count; i++) {
    const from = Math.floor((i * peaks.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * peaks.length) / count));
    let m = 0;
    for (let j = from; j < to; j++) m = Math.max(m, peaks[j]);
    const h = Math.max(bar, m * H * 0.78);
    const x = i * (bar + gap) + gap / 2;
    const y = (H - h) / 2;
    if (ctx.roundRect) {
      ctx.beginPath();
      ctx.roundRect(x, y, bar, h, bar / 2);
      ctx.fill();
    } else {
      ctx.fillRect(x, y, bar, h);
    }
  }
}
