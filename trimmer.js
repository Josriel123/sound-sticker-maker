// The range picker on "Pick the moment" and "Pick another sound": a track (video frames or a
// sound waveform) with a highlighted window and two handles.
//   drag a handle   -> move the start or the end (when resizing is allowed)
//   drag the window -> slide it, keeping its length
//   tap the track   -> jump the window there
// The handles are also keyboard sliders: arrow keys move 0.1 s, Shift + arrow moves 1 s.

const HANDLE = 18; // px; keep in sync with .trim-handle width in styles.css

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v) => Math.round(v * 100) / 100;

export class Trimmer {
  /**
   * @param {HTMLElement} root  empty element to build the trimmer in
   * @param {{onStart?: Function, onInput?: Function, onCommit?: Function, onResize?: Function,
   *          format?: (t: number) => string}} callbacks
   *   onInput({start, length, edge}) fires while dragging; edge is 'start' or 'end' (the frame
   *   worth showing). onResize(canvas) fires when the track's canvas needs repainting.
   */
  constructor(root, { onStart, onInput, onCommit, onResize, format = (t) => `${t.toFixed(1)} s` } = {}) {
    this.root = root;
    this.cb = { onStart, onInput, onCommit, onResize };
    this.format = format;
    this.duration = 1;
    this.start = 0;
    this.length = 1;
    this.min = 0.5;
    this.max = Infinity;
    this.resizable = true;
    this.drag = null;
    this.size = { w: 0, h: 0 };

    root.classList.add('trim');
    root.innerHTML = `
      <div class="trim-track"><canvas></canvas><i class="trim-shade l"></i><i class="trim-shade r"></i></div>
      <div class="trim-window"></div>
      <div class="trim-handle s" role="slider" tabindex="0" aria-label="Start"></div>
      <div class="trim-handle e" role="slider" tabindex="0" aria-label="End"></div>
      <i class="trim-playhead" hidden></i>`;
    const q = (sel) => root.querySelector(sel);
    this.track = q('.trim-track');
    this.canvas = q('canvas');
    this.win = q('.trim-window');
    this.shadeL = q('.trim-shade.l');
    this.shadeR = q('.trim-shade.r');
    this.hs = q('.trim-handle.s');
    this.he = q('.trim-handle.e');
    this.head = q('.trim-playhead');

    root.addEventListener('pointerdown', (e) => this.down(e));
    root.addEventListener('pointermove', (e) => this.move(e));
    root.addEventListener('pointerup', (e) => this.up(e));
    root.addEventListener('pointercancel', (e) => this.up(e));
    this.hs.addEventListener('keydown', (e) => this.key(e, 'start'));
    this.he.addEventListener('keydown', (e) => this.key(e, 'end'));
    new ResizeObserver(() => this.resize()).observe(this.track);
  }

  /** Set the timeline. With resizable: false, the window keeps its length and only slides. */
  configure({ duration, start, length, min = 0.5, max = Infinity, resizable = true }) {
    this.duration = Math.max(0.1, duration);
    this.min = Math.min(min, this.duration);
    this.max = Math.max(this.min, Math.min(max, this.duration));
    this.resizable = resizable;
    this.root.classList.toggle('fixed', !resizable);
    this.hs.setAttribute('aria-label', resizable ? 'Start' : 'Position');
    this.he.setAttribute('aria-label', resizable ? 'End' : 'Position');
    this.set(start, length);
  }

  get end() {
    return this.start + this.length;
  }

  /** Move the window (values are clamped to the timeline and the length limits). */
  set(start, length) {
    this.length = round(clamp(length, this.min, this.max));
    this.start = round(clamp(start, 0, this.duration - this.length));
    this.layout();
  }

  /** Show the white playback line at time t, or hide it with null. */
  setPlayhead(t) {
    if (t == null) {
      this.head.hidden = true;
      return;
    }
    this.head.hidden = false;
    this.head.style.left = `${(clamp(t, 0, this.duration) / this.duration) * 100}%`;
  }

  layout() {
    const pct = (t) => `${(t / this.duration) * 100}%`;
    const left = pct(this.start);
    const right = pct(this.end);
    this.win.style.left = left;
    this.win.style.width = pct(this.length);
    this.shadeL.style.width = left;
    this.shadeR.style.left = right;
    this.hs.style.left = `calc(${left} - ${HANDLE}px)`;
    this.he.style.left = right;
    for (const [h, value] of [
      [this.hs, this.start],
      [this.he, this.end],
    ]) {
      h.setAttribute('aria-valuemin', '0');
      h.setAttribute('aria-valuemax', this.duration.toFixed(1));
      h.setAttribute('aria-valuenow', value.toFixed(1));
      h.setAttribute('aria-valuetext', this.format(value));
    }
  }

  resize() {
    const w = this.track.clientWidth;
    const h = this.track.clientHeight;
    if (!w || !h || (w === this.size.w && h === this.size.h)) return;
    this.size = { w, h };
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.cb.onResize?.(this.canvas);
  }

  timeAt(clientX) {
    const r = this.track.getBoundingClientRect();
    return ((clientX - r.left) / r.width) * this.duration;
  }

  emit(edge) {
    this.cb.onInput?.({ start: this.start, length: this.length, edge });
  }

  down(e) {
    if (e.button > 0 || this.drag) return;
    const t = this.timeAt(e.clientX);
    const handle = e.target.closest('.trim-handle');
    let mode = 'move';
    if (handle && this.resizable) mode = handle === this.hs ? 'start' : 'end';
    this.cb.onStart?.();
    if (!handle && (t < this.start || t > this.end)) this.set(t - this.length / 2, this.length); // jump
    this.drag = { mode, grab: t - this.start, id: e.pointerId };
    this.root.setPointerCapture(e.pointerId);
    this.root.classList.add('dragging');
    this.emit(mode === 'end' ? 'end' : 'start');
    e.preventDefault();
  }

  move(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const t = this.timeAt(e.clientX);
    const end = this.end;
    if (d.mode === 'start') {
      const s = clamp(t, Math.max(0, end - this.max), end - this.min);
      this.set(s, end - s);
    } else if (d.mode === 'end') {
      const en = clamp(t, this.start + this.min, Math.min(this.duration, this.start + this.max));
      this.set(this.start, en - this.start);
    } else {
      this.set(t - d.grab, this.length);
    }
    this.emit(d.mode === 'end' ? 'end' : 'start');
  }

  up(e) {
    if (!this.drag || e.pointerId !== this.drag.id) return;
    this.drag = null;
    this.root.classList.remove('dragging');
    this.cb.onCommit?.();
  }

  key(e, which) {
    const step = e.shiftKey ? 1 : 0.1;
    const delta = { ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step }[e.key];
    if (!delta) return;
    e.preventDefault();
    this.cb.onStart?.();
    if (!this.resizable) {
      this.set(this.start + delta, this.length);
    } else if (which === 'start') {
      const end = this.end;
      const s = clamp(this.start + delta, Math.max(0, end - this.max), end - this.min);
      this.set(s, end - s);
    } else {
      const en = clamp(this.end + delta, this.start + this.min, Math.min(this.duration, this.start + this.max));
      this.set(this.start, en - this.start);
    }
    this.emit(which === 'end' && this.resizable ? 'end' : 'start');
    this.cb.onCommit?.();
  }
}
