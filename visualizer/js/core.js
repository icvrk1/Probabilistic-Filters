/* core.js — shared building blocks of the visualizer:
 *   hashing and formatting, SVG helpers, the step-by-step Player, the
 *   narration panel and the toolbar wiring used by all three filter views.
 *
 * Every operation (insert, query, delete, build) is computed up front by a
 * small model class and recorded as a list of frames. A frame is a snapshot
 * of the structure plus what to highlight and what to say; the Player just
 * moves through that list, so stepping back is as cheap as stepping forward. */
(function () {
  'use strict';
  const FV = (window.FV = window.FV || {});

  // ------------------------------------------------------------- hashing
  // Line-by-line port of include/filters/hash.hpp. 64-bit values are BigInt
  // (masked to 64 bits after every + and ·), so every hash, position and
  // fingerprint is bit-identical to the C++ library. 32-bit halves and
  // indices are plain numbers.
  const utf8 = new TextEncoder();
  const MASK64 = (1n << 64n) - 1n;
  const cpp = (FV.cpp = {});

  /** murmur64 (MurmurHash3 fmix64). */
  cpp.murmur64 = (h) => {
    h ^= h >> 33n;
    h = (h * 0xff51afd7ed558ccdn) & MASK64;
    h ^= h >> 33n;
    h = (h * 0xc4ceb9fe1a85ec53n) & MASK64;
    h ^= h >> 33n;
    return h;
  };
  /** mix64(key, seed) = murmur64(key + seed). */
  cpp.mix64 = (key, seed) => cpp.murmur64((key + seed) & MASK64);
  cpp.add64 = (a, b) => (a + b) & MASK64;
  cpp.rotl64 = (x, r) => {
    r &= 63;
    return ((x << BigInt(r)) | (x >> BigInt((64 - r) & 63))) & MASK64;
  };
  cpp.low32 = (h) => Number(h & 0xffffffffn);
  cpp.high32 = (h) => Number(h >> 32n);
  /** Fast range: ⌊hash · n / 2³²⌋ for a 32-bit hash. */
  cpp.reduce32 = (hash, n) => Number((BigInt(hash) * BigInt(n)) >> 32n);
  /** Fast range for a 64-bit hash: ⌊hash · n / 2⁶⁴⌋. */
  cpp.reduce64 = (hash, n) => Number((hash * BigInt(n)) >> 64n);
  /** hash_bytes(): FNV-1a over the UTF-8 bytes, then murmur64(h ^ length). The demo programs turn words into keys this way. */
  cpp.hashBytes = (text) => {
    const bytes = utf8.encode(text);
    let h = 0xcbf29ce484222325n;
    for (const byte of bytes) {
      h ^= BigInt(byte);
      h = (h * 0x100000001b3n) & MASK64;
    }
    return cpp.murmur64(h ^ BigInt(bytes.length));
  };
  /** SplitMix64, the generator behind the C++ seeds and Cuckoo kicks. */
  cpp.SplitMix64 = class {
    constructor(seed) {
      this.state = seed & MASK64;
    }
    next() {
      this.state = (this.state + 0x9e3779b97f4a7c15n) & MASK64;
      let z = this.state;
      z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
      z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
      return z ^ (z >> 31n);
    }
  };

  // ---------------------------------------------------------- formatting
  FV.hex = (value, digits = 2) => '0x' + (value >>> 0).toString(16).padStart(digits, '0');
  /** A 64-bit BigInt as 0x + 16 hex digits. */
  FV.hex64 = (value) => '0x' + value.toString(16).padStart(16, '0');
  /** 64-bit hash split into its halves, "0xhigh32 low32": Cuckoo uses one half for each job. */
  FV.hex64split = (value) => {
    const s = value.toString(16).padStart(16, '0');
    return `0x${s.slice(0, 8)} ${s.slice(8)}`;
  };
  FV.hex32 = (value) => '0x' + (value >>> 0).toString(16).padStart(8, '0');
  FV.bin = (value, bits) => (value >>> 0).toString(2).padStart(bits, '0');
  FV.pct = (x, digits = 1) => (100 * x).toFixed(digits) + '%';
  /** Probability, readable at any magnitude: 4.2%, 0.39%, 0.0012%. */
  FV.prob = (p) => {
    if (!(p > 0)) return '0%';
    if (p >= 0.1) return FV.pct(p, 1);
    if (p >= 0.01) return FV.pct(p, 2);
    if (p >= 0.0001) return FV.pct(p, 3);
    return (100 * p).toPrecision(2) + '%';
  };
  FV.esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  /** A key as it appears in narration text (escaped: keys are typed by the user). */
  FV.w = (word) => `<span class="word">“${FV.esc(word)}”</span>`;
  FV.sub = (i) => '₀₁₂₃₄₅₆₇₈₉'[i];

  /** Normalise what the user typed into a key. */
  FV.cleanWord = (raw) => raw.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 14);

  FV.SAMPLE_WORDS = [
    'apple', 'banana', 'cherry', 'grape', 'lemon', 'mango', 'peach', 'pear', 'plum', 'kiwi',
    'fig', 'lime', 'melon', 'olive', 'date', 'guava', 'papaya', 'quince', 'apricot', 'orange',
  ];
  // Words we try when looking for a false positive (no fruit, so they are not in the sample set).
  FV.PROBE_WORDS = (
    'house river stone cloud bread chair table piano tiger zebra eagle shark whale horse sheep ' +
    'camel otter panda koala lemur bison moose llama raven robin swan crane heron goose quail ' +
    'brick glass paper metal steel copper silver gold amber coral pearl ruby jade onyx topaz ' +
    'north south east west winter summer autumn spring storm rain snow frost wind thunder ' +
    'laptop mouse screen cable socket router server kernel thread mutex socket cache memory ' +
    'bloom cuckoo xor filter hash set member query insert delete bucket slot finger print'
  ).split(' ');

  /** First word (from the probe list, then synthetic ones) that `test` accepts. */
  FV.findWord = (test, exclude) => {
    for (const word of FV.PROBE_WORDS) if (!exclude.has(word) && test(word)) return word;
    for (let i = 1; i < 20000; i++) {
      const word = 'word' + i;
      if (!exclude.has(word) && test(word)) return word;
    }
    return null;
  };

  // ------------------------------------------------------------ SVG helpers
  const SVG_NS = 'http://www.w3.org/2000/svg';

  /** Create an SVG element with attributes, optionally appending it to a parent. */
  FV.svg = (tag, attrs = {}, parent = null) => {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) if (value != null) el.setAttribute(key, value);
    if (parent) parent.appendChild(el);
    return el;
  };

  /** Smooth cubic Bezier between two points with vertical tangents at both ends. */
  FV.curve = (x0, y0, x1, y1) => {
    const my = (y0 + y1) / 2;
    return `M${x0.toFixed(1)},${y0.toFixed(1)} C${x0.toFixed(1)},${my.toFixed(1)} ${x1.toFixed(1)},${my.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  };
  /** Arc that dips below a row of boxes, from one box to another (eviction moves). */
  FV.underArc = (x0, x1, y, depth) =>
    `M${x0.toFixed(1)},${y} C${x0.toFixed(1)},${y + depth} ${x1.toFixed(1)},${y + depth} ${x1.toFixed(1)},${y}`;

  /** A "flow" edge: pathLength = 1, so stroke-dashoffset 1 -> 0 draws it in. */
  FV.flowPath = (parent, extraClass = '') => FV.svg('path', { class: `flow ${extraClass}`, pathLength: 1 }, parent);

  /**
   * Point a flow edge at new coordinates and set its state class.
   * When the geometry changes, the edge first snaps back to "undrawn" without
   * animation, so it is drawn in again along the new route.
   */
  FV.setFlow = (path, d, state) => {
    if (d != null && path.getAttribute('d') !== d) {
      path.style.transition = 'none';
      path.setAttribute('d', d);
      path.setAttribute('class', 'flow');
      void path.getBoundingClientRect(); // commit the undrawn state before animating
      path.style.transition = '';
    }
    path.setAttribute('class', 'flow' + (state ? ' is-on ' + state : ''));
  };

  /** Rounded "pill" with a centred label; returns {g, rect, text}. */
  FV.pill = (parent, x, y, label, h = 36) => {
    const g = FV.svg('g', { class: 'pill' }, parent);
    const rect = FV.svg('rect', { y: y - h / 2, height: h, rx: h / 2 }, g);
    const text = FV.svg('text', { x, y: y + 5, 'text-anchor': 'middle' }, g);
    const pill = { g, rect, text, x, y, h };
    FV.setPill(pill, label);
    return pill;
  };
  FV.setPill = (pill, label, minWidth = 72, charWidth = 9.2, padding = 28) => {
    if (pill.text.textContent !== label) pill.text.textContent = label;
    const width = Math.max(minWidth, label.length * charWidth + padding);
    pill.rect.setAttribute('x', pill.x - width / 2);
    pill.rect.setAttribute('width', width);
    pill.width = width;
  };

  /** Circular node, r = 20 with a 2px stroke (see .node in the CSS). */
  FV.node = (parent, x, y, label, r = 20) => {
    const g = FV.svg('g', { class: 'node is-idle' }, parent);
    FV.svg('circle', { cx: x, cy: y, r }, g);
    const text = FV.svg('text', { x, y: y + 4.5, 'text-anchor': 'middle' }, g);
    text.textContent = label;
    return { g, text, x, y, r };
  };

  FV.setClass = (el, base, state) => {
    const next = state ? `${base} is-${state}` : base;
    if (el.getAttribute('class') !== next) el.setAttribute('class', next);
  };
  FV.setText = (el, text) => {
    if (el.textContent !== text) el.textContent = text;
  };

  // --------------------------------------------------------------- Player
  const ICONS = {
    restart: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3h2v10H3zM13 3v10L6 8z"/></svg>',
    back: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11 3v10L4 8z"/></svg>',
    step: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11 3h2v10h-2zM3 3v10l7-5z"/></svg>',
    play: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 2.5v11l9-5.5z"/></svg>',
    pause: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 3h3v10H4zM9 3h3v10H9z"/></svg>',
  };

  /**
   * Step-by-step playback of a list of frames.
   *   onFrame(frame, index, count) renders one frame.
   *   onReset() clears the filter (the Reset button).
   * Auto-play is a mode: while it is on, each new operation plays by itself.
   */
  class Player {
    constructor(root, { onFrame, onReset }) {
      this.onFrame = onFrame;
      this.onReset = onReset;
      this.frames = [];
      this.index = 0;
      this.playing = true;
      this.speed = 1;
      this.timer = null;
      const id = root.id || 'p' + Math.random().toString(36).slice(2, 7);
      root.innerHTML = `
        <button type="button" class="icon-btn" data-p="replay" title="Start this operation again" aria-label="Start again">${ICONS.restart}</button>
        <button type="button" class="icon-btn" data-p="back" title="Previous step (←)" aria-label="Previous step">${ICONS.back}</button>
        <button type="button" class="icon-btn" data-p="play" title="Auto-play on/off (space)" aria-label="Auto-play" aria-pressed="true">${ICONS.pause}</button>
        <button type="button" class="icon-btn" data-p="step" title="Step forward (→)" aria-label="Step forward">${ICONS.step}</button>
        <label class="speed" for="${id}-speed" title="Playback speed">
          <span class="visually-hidden">Speed</span>
          <input type="range" id="${id}-speed" min="0.25" max="3" step="0.25" value="1">
          <output>1×</output>
        </label>
        <button type="button" class="link" data-p="reset" title="Empty the filter">Reset</button>`;
      this.btn = Object.fromEntries([...root.querySelectorAll('[data-p]')].map((b) => [b.dataset.p, b]));
      this.speedInput = root.querySelector('input[type=range]');
      this.speedOut = root.querySelector('output');
      this.btn.back.addEventListener('click', () => this.prev());
      this.btn.step.addEventListener('click', () => this.next());
      this.btn.play.addEventListener('click', () => this.toggle());
      this.btn.replay.addEventListener('click', () => this.replay());
      this.btn.reset.addEventListener('click', () => this.onReset());
      this.speedInput.addEventListener('input', () => this.setSpeed(Number(this.speedInput.value)));
      this.root = root;
      this.update();
    }

    /** Show a new operation's frames, starting at the first one. */
    load(frames) {
      this.frames = frames;
      this.index = 0;
      this.show();
      this.schedule();
    }

    show() {
      if (!this.frames.length) return this.update();
      this.onFrame(this.frames[this.index], this.index, this.frames.length);
      this.update();
    }

    next() {
      if (this.index < this.frames.length - 1) {
        this.index++;
        this.show();
      }
      this.schedule();
    }

    prev() {
      if (this.index > 0) {
        this.index--;
        this.show();
      }
      this.pauseTimer();
    }

    replay() {
      if (!this.frames.length) return;
      this.index = 0;
      this.show();
      this.schedule();
    }

    toggle() {
      this.playing = !this.playing;
      this.schedule();
      this.update();
    }

    /** Jump to the last frame (used before starting another operation). */
    finish() {
      this.pauseTimer();
      if (this.frames.length) {
        this.index = this.frames.length - 1;
        this.show();
      }
    }

    setSpeed(speed) {
      this.speed = speed;
      this.speedOut.textContent = speed + '×';
      // CSS transitions follow the playback speed as well.
      document.documentElement.style.setProperty('--t', (0.35 / Math.max(0.75, speed)).toFixed(3) + 's');
      this.schedule();
    }

    pauseTimer() {
      clearTimeout(this.timer);
      this.timer = null;
    }

    schedule() {
      this.pauseTimer();
      if (!this.playing || this.index >= this.frames.length - 1) return;
      const hold = this.frames[this.index].hold ?? 1;
      this.timer = setTimeout(() => this.next(), (1500 * hold) / this.speed);
    }

    update() {
      const n = this.frames.length;
      this.btn.back.disabled = this.index <= 0;
      this.btn.step.disabled = !n || this.index >= n - 1;
      this.btn.replay.disabled = n < 2;
      this.btn.play.setAttribute('aria-pressed', String(this.playing));
      this.btn.play.innerHTML = this.playing ? ICONS.pause : ICONS.play;
    }
  }
  FV.Player = Player;

  // ------------------------------------------------------------ Narration
  /** The explanation under the stage: step badge, title, text, formula, code ref. */
  FV.narrate = (root, frame, index, count) => {
    root.dataset.tone = frame.tone || 'info';
    root.innerHTML = `
      <span class="step-badge${count > 1 ? '' : ' is-empty'}">${count > 1 ? `${index + 1}/${count}` : ''}</span>
      <div class="n-body">
        <p class="n-title">${frame.title}</p>
        ${frame.text ? `<p class="n-text">${frame.text}</p>` : ''}
        ${frame.math ? `<p class="n-math">${frame.math}</p>` : ''}
      </div>
      <p class="n-code">${frame.code || ''}</p>`;
  };

  // --------------------------------------------------------------- toolbar
  /**
   * Wire a view's toolbar: the key input, Insert / Query / Delete, and the
   * helper buttons. `handlers` maps an action name to a function(word).
   */
  FV.bindToolbar = (root, handlers) => {
    const form = root.querySelector('[data-op-form]');
    const input = root.querySelector('[data-word]');
    const run = (action) => {
      const word = FV.cleanWord(input.value);
      if (!word && action !== 'sample' && action !== 'falsepos') {
        input.focus();
        return;
      }
      handlers[action](word);
    };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      run('insert');
    });
    root.querySelectorAll('[data-action]').forEach((btn) => {
      if (btn.type !== 'submit') btn.addEventListener('click', () => run(btn.dataset.action));
    });
    return input;
  };

  /** Render the ground-truth key list as chips; clicking a chip queries it. */
  FV.renderChips = (container, words, onPick, emptyText = 'Nothing inserted yet.') => {
    container.replaceChildren();
    if (!words.length) {
      const span = document.createElement('span');
      span.className = 'empty';
      span.textContent = emptyText;
      container.appendChild(span);
      return;
    }
    for (const word of words) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.textContent = word;
      chip.title = `Query “${word}”`;
      chip.addEventListener('click', () => onPick(word));
      container.appendChild(chip);
    }
  };

  /** Segmented control: buttons with data-value inside `root`. */
  FV.segmented = (root, onChange) => {
    const buttons = [...root.querySelectorAll('button')];
    const select = (value) => buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.value === String(value))));
    buttons.forEach((b) =>
      b.addEventListener('click', () => {
        select(b.dataset.value);
        onChange(b.dataset.value);
      }),
    );
    return select;
  };
})();
