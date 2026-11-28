// Sound Sticker Maker: the UI. One screen per step:
//   start -> type (what to make) -> moment (trim and frame) -> sound, or format for audio
//   -> making -> done
// "Another sound" is a side screen off "sound". Every step is a browser history entry, so the
// phone's back gesture goes back one step instead of leaving the app.
import { parseLink, resolveLink, downloadMedia, getSettings, saveSettings, SourceError, isTikTok } from './sources.js';
import { loadEngine, isEngineReady, render, probe, cancelEngine } from './engine.js';
import config from './config.js';
import { formatBytes, slugify, fmtTime } from './util.js';
import { Trimmer } from './trimmer.js';
import { extractFrames, paintFrames, computePeaks, paintWave } from './visuals.js';

const STICKER_MAX = 10; // seconds; sound stickers carry up to ~10 s of sound
const STICKER_DEFAULT = 6;
const MIN_LENGTH = 0.5;
const RING = 2 * Math.PI * 52; // circumference of the progress ring (r=52 in index.html)

const MODES = {
  sticker: {
    hint: 'Drag the handles. Up to 10 seconds.',
    make: 'Make sticker',
    working: 'Making your sticker…',
    done: 'Your sticker is ready',
    suffix: 'sticker',
  },
  clip: {
    hint: 'Drag the handles to trim the video.',
    make: 'Make clip',
    working: 'Making your clip…',
    done: 'Your clip is ready',
    suffix: 'clip',
  },
  audio: {
    hint: 'Drag the handles to pick the part you want.',
    make: 'Get the audio',
    working: 'Getting the audio…',
    done: 'Your audio is ready',
    suffix: 'audio',
  },
};

// Screens that need a loaded video. Landing on one without it (say, after a reload) goes to start.
const MEDIA_SCREENS = new Set(['type', 'moment', 'sound', 'format', 'other', 'done']);

const $ = (id) => document.getElementById(id);
const el = new Proxy({}, { get: (cache, id) => cache[id] ?? (cache[id] = $(id)) });
const all = (selector) => [...document.querySelectorAll(selector)];
const screens = Object.fromEntries(all('.screen').map((s) => [s.dataset.screen, s]));
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

const isIOS =
  /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const state = {
  screen: 'start',
  mode: 'sticker',
  main: null, // { file, url, title, note, duration, width, height, hasVideo, playable, frames, peaks }
  other: null, // same shape; only its sound is used
  sound: 'same',
  start: 0,
  lengths: { sticker: STICKER_DEFAULT, clip: 0, audio: 0 },
  audioStart: 0,
  frames: { sticker: 'square', clip: 'full' },
  cropPos: 0.5,
  audioFormat: 'mp3',
  loading: false,
  otherLoading: false,
  otherChanging: false,
  dragHintSeen: false,
  busy: false,
  result: null, // { blob, ext, mime, hasAudio, url, file, name, job, howtoShown }
};

// ---------- small helpers ----------

function setMsg(node, text, kind = '') {
  node.textContent = text || '';
  node.className = kind ? `msg ${kind}` : 'msg';
}

function messageOf(err) {
  if (err instanceof SourceError) return err.message;
  return err?.message || String(err);
}

/** 12.4 -> "0:12" */
function clock(seconds) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function setRadio(container, key, value) {
  for (const b of container.querySelectorAll(`[data-${key}]`)) {
    b.setAttribute('aria-checked', String(b.dataset[key] === value));
  }
}

function setIcon(button, id) {
  button.querySelector('use').setAttribute('href', `#${id}`);
}

let toastTimer = 0;
function toast(text) {
  const t = el.toast;
  t.textContent = text;
  t.hidden = false;
  t.style.animation = 'none';
  void t.offsetWidth; // restart the slide-in
  t.style.animation = '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.hidden = true;
  }, 3500);
}

const player = () => (state.main?.hasVideo ? el.previewVideo : el.previewAudio);
const currentFrame = () => (state.mode === 'audio' ? 'full' : state.frames[state.mode]);
const finalStep = () => (state.mode === 'audio' ? 'format' : 'sound');

function maxLength() {
  const d = state.main.duration;
  return state.mode === 'sticker' ? Math.min(STICKER_MAX, d) : d;
}

/** The length that will actually be used (can't run past the end of the video). */
function effectiveLength() {
  const wanted = Math.min(state.lengths[state.mode], maxLength());
  return Math.max(0.1, Math.min(wanted, state.main.duration - state.start));
}

// ---------- moving between screens ----------

let depth = 0; // how many steps deep the current history entry is
let startDepth = 0; // the depth where the start screen was last shown

const ENTER = {
  start: enterStart,
  type: enterType,
  moment: enterMoment,
  sound: enterSound,
  format: enterFormat,
  other: enterOther,
  done: enterDone,
};

function show(name, dir = 'fwd') {
  if (MEDIA_SCREENS.has(name) && !state.main) name = 'start';
  if (name === 'done' && !state.result) name = state.main ? finalStep() : 'start';
  leave(state.screen);
  state.screen = name;
  for (const [key, node] of Object.entries(screens)) node.hidden = key !== name;
  const node = screens[name];
  node.classList.remove('enter-fwd', 'enter-back');
  void node.offsetWidth; // restart the slide-in
  node.classList.add(dir === 'back' ? 'enter-back' : 'enter-fwd');
  ENTER[name]?.();
  node.querySelector('.title, .hero-title')?.focus({ preventScroll: true });
}

function leave(name) {
  stopSelection();
  stopOther();
  if (name === 'type') {
    const v = el.previewVideo;
    v.pause();
    v.loop = false;
    v.muted = false;
  }
  if (name === 'done') el.resultVideo.pause();
}

function go(name) {
  depth += 1;
  history.pushState({ screen: name, depth }, '');
  show(name, 'fwd');
}

function back() {
  if (depth > startDepth) history.back();
  else show('start', 'back');
}

function startOver() {
  const steps = depth - startDepth;
  if (steps > 0) history.go(-steps);
  else show('start', 'back');
}

window.addEventListener('popstate', (e) => {
  if (state.busy && state.screen === 'making') {
    // "Making" isn't a history entry of its own, so going back here has already left the step
    // the user tapped Make on. Put that step back: back during making means "stop", not
    // "stop and also undo a step".
    cancelMaking();
    const step = finalStep();
    history.pushState({ screen: step, depth }, '');
    show(step, 'back');
    return;
  }
  const to = e.state?.depth ?? 0;
  const dir = to < depth ? 'back' : 'fwd';
  depth = to;
  cancelMaking();
  show(e.state?.screen || 'start', dir);
});

/** Move the shared preview video into the screen that's showing. */
function placeMedia(slot) {
  const target = document.querySelector(`.media-slot[data-slot="${slot}"]`);
  if (state.main?.hasVideo && target && el.previewVideo.parentElement !== target) target.append(el.previewVideo);
}

// ---------- getting a file in ----------

function loaderUI(prefix) {
  return {
    show(title, sub = '', fraction = null) {
      el[`${prefix}Loader`].hidden = false;
      el[`${prefix}LoadTitle`].textContent = title;
      el[`${prefix}LoadSub`].textContent = sub;
      const bar = el[`${prefix}LoadBar`];
      bar.parentElement.classList.toggle('indet', fraction == null);
      bar.style.width = fraction == null ? '' : `${Math.round(clamp(fraction, 0, 1) * 100)}%`;
    },
    hide() {
      el[`${prefix}Loader`].hidden = true;
    },
  };
}
const startLoader = loaderUI('start');
const otherLoader = loaderUI('other');

/** Link or uploaded file -> { file, url, title, note, duration, width, height, hasVideo, playable } */
async function acquire({ link, file }, report) {
  let media = file;
  let title = file ? file.name.replace(/\.[^.]+$/, '') : '';
  let note = '';
  if (!file) {
    const url = parseLink(link);
    const tiktok = isTikTok(url);
    report(tiktok ? 'Finding the video…' : 'Checking the link…', tiktok ? 'TikTok lookups take about 10 seconds.' : '');
    // The TikTok lookup service often takes ~10 s; say so before people give up.
    const slow = setTimeout(() => report('Still looking…', 'This can take up to 15 seconds.'), 6000);
    const info = await resolveLink(url).finally(() => clearTimeout(slow));
    title = info.title;
    note = info.note;
    report('Downloading…', '', 0);
    media = await downloadMedia(info.candidates, {
      onProgress: (got, total) =>
        report('Downloading…', total ? `${formatBytes(got)} of ${formatBytes(total)}` : formatBytes(got), total ? got / total : null),
    });
  }
  report('Getting it ready…');
  const meta = await readMeta(media, report);
  if (!(meta.duration > 0)) throw new SourceError("Couldn't tell how long that file is. Try another one.");
  return { file: media, url: URL.createObjectURL(media), title, note, ...meta };
}

/** Ask the browser for duration and size; fall back to ffmpeg for formats it can't play. */
async function readMeta(file, report) {
  const meta = await new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    v.playsInline = true;
    const finish = (value) => {
      clearTimeout(timer);
      v.removeAttribute('src');
      v.load();
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 15000);
    v.onloadedmetadata = () =>
      finish({ duration: v.duration, width: v.videoWidth, height: v.videoHeight, hasVideo: v.videoWidth > 0, playable: true });
    v.onerror = () => finish(null);
    v.src = url;
  });
  if (meta && Number.isFinite(meta.duration) && meta.duration > 0) return meta;
  report('Reading the file…', 'Getting the video tools ready to read it.');
  return { ...(await probe(file)), playable: false };
}

let mainToken = 0;
async function loadMain(input) {
  const token = ++mainToken;
  const report = (title, sub, fraction) => {
    if (token === mainToken) startLoader.show(title, sub, fraction);
  };
  setStartBusy(true);
  setMsg(el.startMsg, '');
  report('Getting it ready…');
  try {
    const media = await acquire(input, report);
    if (token !== mainToken) return URL.revokeObjectURL(media.url);
    setMain(media);
    prewarmEngine();
    setStartBusy(false);
    el.linkInput.value = '';
    syncStartField();
    go('type');
  } catch (err) {
    if (token !== mainToken) return;
    setStartBusy(false);
    setMsg(el.startMsg, messageOf(err), 'error');
  }
}

function setStartBusy(busy) {
  state.loading = busy;
  el.startActions.hidden = busy;
  if (!busy) startLoader.hide();
  showResume();
}

/** Start downloading the engine in the background so it's ready when "Make" is tapped. */
function prewarmEngine() {
  if (isEngineReady() || navigator.connection?.saveData) return;
  loadEngine().catch(() => {}); // a failure shows up again when the user taps Make
}

function setMain(media) {
  stopSelection();
  if (state.main) URL.revokeObjectURL(state.main.url);
  clearResult();
  state.main = media;
  state.start = 0;
  state.cropPos = 0.5;
  state.sound = 'same'; // a new video starts with its own sound
  state.lengths = { sticker: Math.min(STICKER_DEFAULT, media.duration), clip: media.duration, audio: media.duration };
  if (!media.hasVideo) state.mode = 'audio';
  el.previewVideo.removeAttribute('src');
  el.previewAudio.removeAttribute('src');
  player().src = media.url;
  el.sourceTitle.textContent = media.title || 'Your video';
  el.sourceDur.textContent = clock(media.duration);
  el.sourceNote.textContent = media.note || '';
  el.sourceNote.hidden = !media.note;
  for (const node of all('[data-media]')) node.classList.toggle('is-audio', !media.hasVideo);
  for (const btn of all('[data-mode]')) {
    btn.disabled = btn.dataset.mode !== 'audio' && !media.hasVideo;
    const small = btn.querySelector('small[data-default]');
    if (small) small.textContent = btn.disabled ? 'Needs a video. This link only has sound' : small.dataset.default;
  }
}

// ---------- start ----------

function enterStart() {
  startDepth = depth;
  showResume();
}

function showResume() {
  const m = state.main;
  el.resumeBtn.hidden = !m || state.loading;
  if (m) el.resumeTitle.textContent = m.title || 'your last video';
}

const looksLikeLink = (v) => /https?:\/\/|tiktok\.com|www\./i.test(v);

/** A link box with a Paste button that turns into a Go arrow once something is typed. */
function bindLinkField({ form, input, paste, goBtn, msg, onLink }) {
  const sync = () => {
    const has = input.value.trim().length > 0;
    paste.hidden = has;
    goBtn.hidden = !has;
  };
  const submit = (value) => {
    input.blur();
    onLink(value);
  };
  input.addEventListener('input', sync);
  // Pasting a link starts right away, no extra tap needed.
  input.addEventListener('paste', () =>
    setTimeout(() => {
      sync();
      if (looksLikeLink(input.value)) submit(input.value.trim());
    }, 0),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const value = input.value.trim();
    if (value) submit(value);
    else input.focus();
  });
  paste.addEventListener('click', async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) throw new Error('empty clipboard');
      input.value = text;
      sync();
      submit(text);
    } catch {
      input.focus();
      setMsg(msg, 'Long-press the box and tap Paste.');
    }
  });
  return sync;
}

const syncStartField = bindLinkField({
  form: el.linkForm,
  input: el.linkInput,
  paste: el.pasteBtn,
  goBtn: el.goBtn,
  msg: el.startMsg,
  onLink: (link) => loadMain({ link }),
});

// ---------- step 1: what to make ----------

function enterType() {
  placeMedia('type');
  const m = state.main;
  if (m.hasVideo && m.playable !== false && !reducedMotion.matches) {
    const v = el.previewVideo;
    v.muted = true;
    v.loop = true;
    v.play().catch(() => {});
  }
}

for (const btn of all('[data-mode]')) {
  btn.addEventListener('click', () => {
    state.mode = btn.dataset.mode;
    go('moment');
  });
}

// ---------- step 2: pick the moment ----------

let resumeAfterDrag = false;
const momentTrim = new Trimmer(el.momentTrim, {
  format: fmtTime,
  onStart: () => {
    resumeAfterDrag = selectionActive;
    stopSelection();
  },
  onInput: ({ start, length, edge }) => {
    state.start = start;
    state.lengths[state.mode] = length;
    updateMomentTimes();
    seekPreview(edge === 'end' ? start + length : start);
  },
  onCommit: () => {
    if (resumeAfterDrag) playSelection();
  },
  onResize: () => paintMomentTrack(),
});

function enterMoment() {
  const m = state.main;
  placeMedia('moment');
  el.momentHint.textContent =
    m.playable === false ? "Your browser can't preview this file, but it can still convert it." : MODES[state.mode].hint;
  applyFrame();
  const max = maxLength();
  momentTrim.configure({
    duration: m.duration,
    start: state.start,
    length: Math.min(state.lengths[state.mode], max),
    min: Math.min(MIN_LENGTH, m.duration),
    max,
  });
  state.start = momentTrim.start;
  state.lengths[state.mode] = momentTrim.length;
  updateMomentTimes();
  paintMomentTrack();
  seekPreview(state.start);
}

function updateMomentTimes() {
  const len = effectiveLength();
  el.tStart.textContent = fmtTime(state.start);
  el.tEnd.textContent = fmtTime(state.start + len);
  el.tLen.textContent = `${len.toFixed(1)} s`;
}

function seekPreview(t) {
  const p = player();
  if (p.getAttribute('src') && Math.abs(p.currentTime - t) > 0.03) p.currentTime = t;
}

function nudge(delta) {
  stopSelection();
  momentTrim.set(momentTrim.start + delta, momentTrim.length);
  state.start = momentTrim.start;
  updateMomentTimes();
  seekPreview(state.start);
}

/** Fill the trimmer's track: video frames, or the waveform for sound-only work. */
function paintMomentTrack() {
  const m = state.main;
  const canvas = momentTrim.canvas;
  if (!m || state.screen !== 'moment' || !canvas.width) return;
  if (state.mode === 'audio' || !m.hasVideo) {
    if (m.peaks === undefined) {
      m.peaks = null; // working on it
      computePeaks(m.file).then(
        (peaks) => {
          m.peaks = peaks;
          paintMomentTrack();
        },
        () => {},
      );
    }
    paintWave(canvas, m.peaks, cssVar('--text'));
    return;
  }
  if (!m.frames) {
    const aspect = m.width && m.height ? m.width / m.height : 9 / 16;
    m.frameCount = clamp(Math.ceil(canvas.clientWidth / (canvas.clientHeight * aspect)), 6, 16);
    m.frames = [];
    if (m.playable !== false) {
      extractFrames(m.url, {
        duration: m.duration,
        count: m.frameCount,
        isStale: () => state.main !== m,
        onFrame: (frames) => {
          m.frames = frames;
          paintMomentTrack();
        },
      });
    }
  }
  paintFrames(canvas, m.frames, m.frameCount);
}

/** Size the preview frames to the output's shape and mirror the square crop. */
function applyFrame() {
  const m = state.main;
  if (!m) return;
  const frame = currentFrame();
  const square = m.hasVideo && frame === 'square';
  const ar = !m.hasVideo || square ? 1 : m.width && m.height ? m.width / m.height : 9 / 16;
  const portrait = m.height > m.width;
  const p = `${(state.cropPos * 100).toFixed(1)}%`;
  const pos = square ? (portrait ? `50% ${p}` : `${p} 50%`) : '50% 50%';
  for (const f of [el.momentFrame, el.soundFrame, el.formatFrame]) {
    f.style.setProperty('--ar', String(ar));
    f.style.setProperty('--pos', pos);
  }
  const canChoose = m.hasVideo && state.mode !== 'audio' && m.width !== m.height;
  el.frameToggle.hidden = !canChoose;
  setRadio(el.frameToggle, 'frame', frame);
  const croppable = canChoose && square;
  el.momentFrame.classList.toggle('croppable', croppable);
  el.dragHint.hidden = !croppable;
  el.dragHint.classList.toggle('gone', state.dragHintSeen);
}

/** Tap a preview to play or pause; on "Pick the moment", drag it to move the square crop. */
function bindFrame(frame, { crop = false } = {}) {
  let drag = null;
  frame.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || e.target.closest('button')) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, pos: state.cropPos, moved: false };
    frame.setPointerCapture(e.pointerId);
  });
  frame.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 8) return;
    drag.moved = true;
    if (!crop || !frame.classList.contains('croppable')) return;
    const m = state.main;
    const portrait = m.height > m.width;
    const size = frame.clientWidth;
    const hidden = size * (portrait ? m.height / m.width : m.width / m.height) - size;
    if (!(hidden > 0)) return;
    state.cropPos = clamp(drag.pos - (portrait ? dy : dx) / hidden, 0, 1);
    state.dragHintSeen = true;
    applyFrame();
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const tapped = !drag.moved && e.type === 'pointerup';
    drag = null;
    if (tapped) toggleSelection();
  };
  frame.addEventListener('pointerup', end);
  frame.addEventListener('pointercancel', end);
}

// ---------- playing the selection ----------

let selectionFrame = 0;
let selectionActive = false;

function playSelection() {
  const m = state.main;
  if (!m) return;
  const p = player();
  stopSelection();
  const useOther = state.mode !== 'audio' && state.sound === 'other' && state.other;
  p.muted = state.mode !== 'audio' && (state.sound === 'none' || Boolean(useOther));
  const start = state.start;
  const end = start + effectiveLength();
  p.currentTime = start;
  const plays = [p.play()];
  if (useOther) {
    el.otherAudio.currentTime = state.audioStart;
    plays.push(el.otherAudio.play());
  }
  selectionActive = true;
  setPlaying(true);
  const tick = () => {
    if (!selectionActive) return;
    if (p.currentTime >= end - 0.02 || p.ended) {
      // Loop, the way a sticker does.
      p.currentTime = start;
      if (useOther) el.otherAudio.currentTime = state.audioStart;
      if (p.paused) p.play().catch(() => {});
    }
    if (state.screen === 'moment') momentTrim.setPlayhead(p.currentTime);
    selectionFrame = requestAnimationFrame(tick);
  };
  Promise.allSettled(plays).then((results) => {
    if (results[0].status === 'rejected') stopSelection();
    else if (selectionActive) selectionFrame = requestAnimationFrame(tick);
  });
}

function stopSelection() {
  cancelAnimationFrame(selectionFrame);
  if (!selectionActive) return;
  selectionActive = false;
  const p = player();
  p.pause();
  p.muted = false;
  el.otherAudio.pause();
  momentTrim.setPlayhead(null);
  setPlaying(false);
}

function toggleSelection() {
  if (selectionActive) stopSelection();
  else playSelection();
}

function setPlaying(on) {
  for (const f of [el.momentFrame, el.soundFrame, el.formatFrame]) f.classList.toggle('playing', on);
  for (const b of [el.momentPlay, el.soundPlay, el.formatPlay]) {
    setIcon(b, on ? 'i-pause' : 'i-play');
    b.setAttribute('aria-label', on ? 'Pause' : 'Play');
  }
}

// ---------- step 3: sound (or format for audio) ----------

function enterSound() {
  placeMedia('sound');
  applyFrame();
  if (state.sound === 'other' && !state.other) state.sound = 'same';
  renderSound();
  el.makeBtn.textContent = MODES[state.mode].make;
  setMsg(el.soundMsg, '');
}

function renderSound() {
  setRadio(el.soundOptions, 'sound', state.sound);
  el.otherSummary.textContent = state.other
    ? `${state.other.title || 'Your sound'} · from ${fmtTime(state.audioStart)}`
    : 'From another TikTok, link or file';
}

function enterFormat() {
  placeMedia('format');
  applyFrame();
  setRadio(el.formatOptions, 'format', state.audioFormat);
  setMsg(el.formatMsg, '');
}

// ---------- another sound ----------

let otherResume = false;
const otherTrim = new Trimmer(el.otherTrim, {
  format: fmtTime,
  onStart: () => {
    otherResume = otherPlaying;
    stopOther();
  },
  onInput: ({ start }) => {
    state.audioStart = start;
    updateOtherTimes();
  },
  onCommit: () => {
    if (otherResume) playOther();
  },
  onResize: () => paintOtherTrack(),
});

const syncOtherField = bindLinkField({
  form: el.otherForm,
  input: el.otherInput,
  paste: el.otherPaste,
  goBtn: el.otherGo,
  msg: el.otherMsg,
  onLink: (link) => loadOther({ link }),
});

function enterOther() {
  state.otherChanging = false;
  setMsg(el.otherMsg, '');
  renderOther();
}

function renderOther() {
  const loading = state.otherLoading;
  const ready = Boolean(state.other) && !loading && !state.otherChanging;
  el.otherPick.hidden = loading || ready;
  el.otherReady.hidden = !ready;
  el.otherUse.disabled = !ready;
  if (ready) setupOtherTrim();
}

function setupOtherTrim() {
  const o = state.other;
  const len = Math.min(effectiveLength(), o.duration);
  otherTrim.configure({ duration: o.duration, start: state.audioStart, length: len, min: len, max: len, resizable: false });
  state.audioStart = otherTrim.start;
  el.otherTitle.textContent = o.title || 'Your sound';
  el.otherInfo.textContent = `${clock(o.duration)} long`;
  updateOtherTimes();
  paintOtherTrack();
}

function updateOtherTimes() {
  const len = otherTrim.length;
  el.oStart.textContent = fmtTime(state.audioStart);
  el.oEnd.textContent = fmtTime(state.audioStart + len);
  el.oLen.textContent = `${len.toFixed(1)} s`;
}

function paintOtherTrack() {
  const o = state.other;
  const canvas = otherTrim.canvas;
  if (!o || state.screen !== 'other' || !canvas.width) return;
  if (o.peaks === undefined) {
    o.peaks = null;
    computePeaks(o.file).then(
      (peaks) => {
        o.peaks = peaks;
        paintOtherTrack();
      },
      () => {},
    );
  }
  paintWave(canvas, o.peaks, cssVar('--pink'));
}

/**
 * True when we're sure a file has no sound, so a silent pick is refused here instead of failing
 * later at Make. Only ffmpeg can tell reliably, so if the engine isn't loaded yet we don't know
 * and let it through (Make still reports it).
 */
async function hasNoSound(media) {
  if (media.hasAudio !== undefined) return !media.hasAudio; // already probed by ffmpeg
  if (!isEngineReady()) return false;
  try {
    return !(await probe(media.file)).hasAudio;
  } catch {
    return false;
  }
}

let otherToken = 0;
async function loadOther(input) {
  const token = ++otherToken;
  const report = (title, sub, fraction) => {
    if (token === otherToken) otherLoader.show(title, sub, fraction);
  };
  stopOther();
  state.otherLoading = true;
  setMsg(el.otherMsg, '');
  renderOther();
  report('Getting it ready…');
  try {
    const media = await acquire(input, report);
    if (token !== otherToken) return URL.revokeObjectURL(media.url);
    const silent = await hasNoSound(media);
    if (token !== otherToken) return URL.revokeObjectURL(media.url);
    if (silent) {
      URL.revokeObjectURL(media.url);
      throw new Error('That one has no sound in it. Pick a different sound.');
    }
    if (state.other) URL.revokeObjectURL(state.other.url);
    state.other = media;
    state.audioStart = 0;
    state.otherChanging = false;
    el.otherAudio.src = media.url;
    el.otherInput.value = '';
    syncOtherField();
  } catch (err) {
    if (token === otherToken) setMsg(el.otherMsg, messageOf(err), 'error');
  } finally {
    if (token === otherToken) {
      state.otherLoading = false;
      otherLoader.hide();
      if (state.screen === 'other') renderOther();
    }
  }
}

let otherFrame = 0;
let otherPlaying = false;

function playOther() {
  stopOther();
  const a = el.otherAudio;
  const start = state.audioStart;
  const end = start + otherTrim.length;
  a.currentTime = start;
  otherPlaying = true;
  setIcon(el.otherPlay, 'i-pause');
  const tick = () => {
    if (!otherPlaying) return;
    if (a.currentTime >= end - 0.02 || a.ended) {
      a.currentTime = start;
      if (a.paused) a.play().catch(() => {});
    }
    otherTrim.setPlayhead(a.currentTime);
    otherFrame = requestAnimationFrame(tick);
  };
  a.play().then(
    () => {
      if (otherPlaying) otherFrame = requestAnimationFrame(tick);
    },
    () => stopOther(),
  );
}

function stopOther() {
  cancelAnimationFrame(otherFrame);
  if (!otherPlaying) return;
  otherPlaying = false;
  el.otherAudio.pause();
  otherTrim.setPlayhead(null);
  setIcon(el.otherPlay, 'i-play');
}

// ---------- making the file ----------

let makeToken = 0;

function setMaking(fraction, title, sub) {
  const f = clamp(fraction, 0, 1);
  el.ringFg.style.strokeDashoffset = String(RING * (1 - f));
  el.ringFg.style.opacity = f > 0 ? '1' : '0'; // a round line cap would draw a dot at 0%
  el.ringPct.textContent = `${Math.round(f * 100)}%`;
  el.ring.setAttribute('aria-valuenow', String(Math.round(f * 100)));
  if (title) el.makingTitle.textContent = title;
  if (sub != null) el.makingSub.textContent = sub;
}

async function make() {
  const m = state.main;
  if (state.busy || !m) return;
  const mode = state.mode;
  if (mode !== 'audio' && state.sound === 'other' && !state.other) return go('other');
  stopSelection();
  const token = ++makeToken;
  const alive = () => token === makeToken;
  state.busy = true;
  const info = MODES[mode];
  const quick = 'This only takes a few seconds.';
  setMaking(0, info.working, quick);
  show('making', 'fwd');
  try {
    if (!isEngineReady()) {
      const first = 'First time only: downloading the video tools (about 7 MB).';
      setMaking(0, 'Getting ready…', first);
      await loadEngine((p) => alive() && setMaking(p, 'Getting ready…', first));
      if (!alive()) return;
    }
    setMaking(0, info.working, quick);
    const job = {
      mode,
      main: { file: m.file, width: m.width, height: m.height },
      start: state.start,
      length: effectiveLength(),
      sound: mode === 'audio' ? 'same' : state.sound,
      other: state.other?.file || null,
      audioStart: state.audioStart,
      frame: currentFrame(),
      cropPos: state.cropPos,
      audioFormat: state.audioFormat,
    };
    const output = await render(job, (p) => alive() && setMaking(p));
    if (!alive()) return;
    setMaking(1);
    setResult(output, job);
    state.busy = false;
    go('done');
  } catch (err) {
    if (!alive()) return;
    state.busy = false;
    if (state.screen === 'making') show(finalStep(), 'back');
    setMsg(mode === 'audio' ? el.formatMsg : el.soundMsg, messageOf(err), 'error');
  }
}

/** Stop a make in progress. The engine reloads from the browser's cache next time. */
function cancelMaking() {
  if (!state.busy) return;
  makeToken += 1;
  state.busy = false;
  cancelEngine();
}

// ---------- done ----------

function clearResult() {
  if (!state.result) return;
  URL.revokeObjectURL(state.result.url);
  state.result = null;
  el.resultVideo.removeAttribute('src');
  el.resultAudio.removeAttribute('src');
}

function setResult(output, job) {
  clearResult();
  const name = `${slugify(state.main.title, 'video')}-${MODES[job.mode].suffix}.${output.ext}`;
  state.result = {
    ...output,
    job,
    name,
    url: URL.createObjectURL(output.blob),
    file: new File([output.blob], name, { type: output.mime }),
    howtoShown: false,
  };
}

function enterDone() {
  const r = state.result;
  const { job } = r;
  const isVideo = r.mime.startsWith('video/');
  el.doneTitle.textContent = MODES[job.mode].done;

  const m = state.main;
  const ar = !isVideo || job.frame === 'square' ? 1 : m.width && m.height ? m.width / m.height : 9 / 16;
  el.doneFrame.style.setProperty('--ar', String(ar));
  el.doneFrame.classList.toggle('is-audio', !isVideo);
  el.resultAudio.hidden = isVideo;
  el.soundToggle.hidden = !isVideo || !r.hasAudio;
  if (isVideo) {
    if (el.resultVideo.getAttribute('src') !== r.url) el.resultVideo.src = r.url;
    el.resultVideo.muted = true;
    setSoundIcon(false);
    el.resultVideo.play().catch(() => {});
  } else if (el.resultAudio.getAttribute('src') !== r.url) {
    el.resultAudio.src = r.url;
  }

  const shape = !isVideo ? r.ext.toUpperCase() : job.mode === 'sticker' && job.frame === 'square' ? '512×512 MP4' : 'MP4';
  el.resultInfo.textContent = [shape, `${job.length.toFixed(1)} s`, formatBytes(r.blob.size)].join(' · ');
  const silent = job.mode !== 'audio' && job.sound !== 'none' && !r.hasAudio;
  el.resultWarn.hidden = !silent;
  el.resultWarn.textContent = 'This video has no sound, so the result is silent. Go back and pick “Another sound” to add one.';
  el.howtoBtn.hidden = job.mode !== 'sticker';

  el.saveBtn.href = r.url;
  el.saveBtn.download = r.name;
  const canShare = Boolean(navigator.canShare?.({ files: [r.file] }));
  // On iPhone, the share sheet's "Save Video" is how a file gets into Photos, where WhatsApp looks.
  const shareFirst = isIOS && canShare;
  el.shareBtn.hidden = !canShare;
  el.doneFoot.classList.toggle('single', !canShare);
  el.doneFoot.classList.toggle('share-first', shareFirst);
  el.saveLabel.textContent = shareFirst ? 'Download' : isVideo ? 'Save video' : 'Save audio';
  el.shareLabel.textContent = shareFirst ? (isVideo ? 'Save to Photos' : 'Save or share') : 'Share';
  el.saveBtn.classList.toggle('primary', !shareFirst);
  el.saveBtn.classList.toggle('secondary', shareFirst);
  el.shareBtn.classList.toggle('primary', shareFirst);
  el.shareBtn.classList.toggle('secondary', !shareFirst);
}

function setSoundIcon(on) {
  el.soundToggle.classList.toggle('on', on);
  setIcon(el.soundToggle, on ? 'i-volume' : 'i-mute');
  el.soundToggle.setAttribute('aria-label', on ? 'Turn sound off' : 'Turn sound on');
}

/** Like a sound sticker in WhatsApp: it loops silently until you tap for sound. */
function toggleResultSound() {
  const v = el.resultVideo;
  v.muted = !v.muted;
  if (!v.muted) v.currentTime = 0;
  v.play().catch(() => {});
  setSoundIcon(!v.muted);
}

/** After a sticker is saved, show how to add it in WhatsApp (once per result). */
function afterSave() {
  const r = state.result;
  if (r?.job.mode !== 'sticker' || r.howtoShown) return;
  r.howtoShown = true;
  setTimeout(() => {
    if (state.screen === 'done') openSheet(el.howtoSheet);
  }, 800);
}

// ---------- sheets ----------

function openSheet(dialog) {
  if (dialog.open) return;
  dialog.showModal();
  // showModal() focuses the first button, which sits at the bottom. On short screens that
  // scrolls the sheet down and hides its heading, so put it back at the top.
  dialog.scrollTop = 0;
}

for (const d of all('dialog.sheet')) {
  d.addEventListener('click', (e) => {
    if (e.target === d) d.close(); // tapped the dimmed area around the sheet
  });
  for (const b of d.querySelectorAll('[data-close]')) b.addEventListener('click', () => d.close());
}

function openSettings() {
  const s = getSettings();
  el.setProxy.value = s.proxyUrl || '';
  el.setCobalt.value = s.cobaltUrl || '';
  el.setCobaltKey.value = s.cobaltApiKey || '';
  openSheet(el.settingsSheet);
}

el.settingsForm.addEventListener('submit', (e) => {
  if (e.submitter?.value !== 'save') return;
  saveSettings({
    proxyUrl: el.setProxy.value.trim(),
    cobaltUrl: el.setCobalt.value.trim(),
    cobaltApiKey: el.setCobaltKey.value.trim(),
  });
  toast('Settings saved.');
});

// ---------- wiring ----------

for (const b of all('[data-back]')) b.addEventListener('click', back);
el.resumeBtn.addEventListener('click', () => go('type'));
el.startCancel.addEventListener('click', () => {
  mainToken += 1;
  setStartBusy(false);
});
el.fileInput.addEventListener('change', () => {
  const file = el.fileInput.files?.[0];
  el.fileInput.value = '';
  if (file) loadMain({ file });
});
el.aboutBtn.addEventListener('click', () => openSheet(el.aboutSheet));
el.openSettings.addEventListener('click', () => {
  el.aboutSheet.close();
  openSettings();
});

el.frameToggle.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-frame]');
  if (!btn) return;
  state.frames[state.mode] = btn.dataset.frame;
  applyFrame();
});
bindFrame(el.momentFrame, { crop: true });
bindFrame(el.soundFrame);
bindFrame(el.formatFrame);
for (const b of [el.momentPlay, el.soundPlay, el.formatPlay]) b.addEventListener('click', toggleSelection);
el.nudgeBack.addEventListener('click', () => nudge(-0.1));
el.nudgeFwd.addEventListener('click', () => nudge(0.1));
el.momentNext.addEventListener('click', () => go(finalStep()));

el.soundOptions.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-sound]');
  if (!btn) return;
  stopSelection();
  if (btn.dataset.sound === 'other') {
    go('other');
    return;
  }
  state.sound = btn.dataset.sound;
  renderSound();
});
el.formatOptions.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-format]');
  if (!btn) return;
  state.audioFormat = btn.dataset.format;
  setRadio(el.formatOptions, 'format', state.audioFormat);
});

el.otherFile.addEventListener('change', () => {
  const file = el.otherFile.files?.[0];
  el.otherFile.value = '';
  if (file) loadOther({ file });
});
el.otherCancel.addEventListener('click', () => {
  otherToken += 1;
  state.otherLoading = false;
  otherLoader.hide();
  renderOther();
});
el.otherChange.addEventListener('click', () => {
  stopOther();
  state.otherChanging = true;
  renderOther();
});
el.otherPlay.addEventListener('click', () => (otherPlaying ? stopOther() : playOther()));
el.otherUse.addEventListener('click', () => {
  if (!state.other) return;
  state.sound = 'other';
  back();
});

el.makeBtn.addEventListener('click', make);
el.makeAudioBtn.addEventListener('click', make);
el.cancelBtn.addEventListener('click', () => {
  cancelMaking();
  show(finalStep(), 'back');
  toast('Cancelled.');
});

el.soundToggle.addEventListener('click', toggleResultSound);
el.doneFrame.addEventListener('click', (e) => {
  if (!e.target.closest('button') && !el.soundToggle.hidden) toggleResultSound();
});
el.saveBtn.addEventListener('click', afterSave);
el.shareBtn.addEventListener('click', async () => {
  const r = state.result;
  if (!r) return;
  try {
    await navigator.share({ files: [r.file] });
    afterSave();
  } catch {
    // The share sheet was closed without sharing.
  }
});
el.howtoBtn.addEventListener('click', () => openSheet(el.howtoSheet));
el.newBtn.addEventListener('click', startOver);

// Space plays or pauses the preview on a computer.
document.addEventListener('keydown', (e) => {
  if (e.key !== ' ' || !['moment', 'sound', 'format'].includes(state.screen)) return;
  if (e.target.closest('input, button, [role="slider"], a, dialog')) return;
  e.preventDefault();
  toggleSelection();
});

if (config.repoUrl) {
  el.repoLink.href = config.repoUrl;
  el.repoLink.hidden = false;
}

// Opened from the phone's share menu (installed app) or a link like ?url=https://www.tiktok.com/...
const params = new URLSearchParams(location.search);
const shared = ['url', 'text', 'title'].map((k) => params.get(k)).filter(Boolean).join(' ');
history.replaceState({ screen: 'start', depth: 0 }, '', shared ? location.pathname : location.href);
enterStart();
if (looksLikeLink(shared)) {
  el.linkInput.value = shared;
  syncStartField();
  loadMain({ link: shared });
}

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
