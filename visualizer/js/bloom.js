/* bloom.js — Bloom filter: model (no DOM) and the animated view.
 *
 * The model is a port of include/filters/bloom_filter.hpp and sets exactly
 * the bits the C++ class sets for the same words (checked against the
 * compiled header): key = hash_bytes(word), h = mix64(key, seed),
 * step = rotl64(h, 32) | 1, and position i is reduce64(h + i·step, m),
 * i.e. ProbeSequence::next(). As in the C++, two positions may coincide. */
(function () {
  'use strict';
  const FV = window.FV;
  const { w, sub } = FV;
  const C = FV.cpp;

  const DEFAULT_SEED = 0x5eedb10000000001n; // BloomFilter's default seed

  // ================================================================ model
  class BloomModel {
    /** Sized like the C++ constructor BloomFilter(expected_keys, bits_per_key, k): m = max(64, ⌈n · bpk⌉). */
    constructor({ expectedKeys = 8, bitsPerKey = 8, k = 3 } = {}) {
      this.expectedKeys = expectedKeys;
      this.bitsPerKey = bitsPerKey;
      this.m = Math.max(64, Math.ceil(expectedKeys * bitsPerKey));
      this.k = k;
      this.bits = new Array(this.m).fill(0);
      this.owners = Array.from({ length: this.m }, () => []); // which words set each bit (for explanations only)
      this.keys = []; // ground truth: what was really inserted
    }

    /** The C++ call this model reproduces. */
    get cppCall() {
      return `BloomFilter(${this.expectedKeys}, ${this.bitsPerKey}, ${this.k})`;
    }

    /** ProbeSequence: all k positions from one 64-bit hash. */
    probe(word) {
      const h = C.mix64(C.hashBytes(word), DEFAULT_SEED);
      const step = C.rotl64(h, 32) | 1n; // odd, so never 0
      const xs = [];
      const pos = [];
      let x = h;
      for (let i = 0; i < this.k; i++) {
        xs.push(FV.hex64(x));
        pos.push(C.reduce64(x, this.m));
        x = C.add64(x, step);
      }
      return { h: FV.hex64(h), step: FV.hex64(step), xs, pos };
    }
    has(word) {
      return this.keys.includes(word);
    }
    contains(word) {
      return this.probe(word).pos.every((p) => this.bits[p] === 1);
    }
    snapshot() {
      return { bits: this.bits.slice(), keys: this.keys.slice(), owners: this.owners.map((o) => o.slice()), m: this.m, k: this.k, call: this.cppCall };
    }
    setBits(word) {
      for (const p of this.probe(word).pos) {
        this.bits[p] = 1;
        if (!this.owners[p].includes(word)) this.owners[p].push(word);
      }
      if (!this.has(word)) this.keys.push(word);
    }
    hashMath(word, H) {
      return `h = mix64(hash_bytes("${FV.esc(word)}"), seed) = ${H.h}\nstep = rotl64(h, 32) | 1 = ${H.step}`;
    }
    formula(H, i) {
      const x = i === 0 ? 'h' : i === 1 ? 'h + step' : `h + ${i}·step`;
      return `${x} = ${H.xs[i]}\nbit = ⌊(${x}) · ${this.m} / 2<sup>64</sup>⌋ = ${H.pos[i]}`;
    }

    /** Recorder: every frame carries a snapshot plus what to highlight. */
    recorder(word) {
      const k = this.k;
      const hl = {
        word, H: this.probe(word), input: 'active',
        nodes: Array(k).fill('idle'), toHash: Array(k).fill(null), toCell: Array(k).fill(null), vals: Array(k).fill(null), cells: {},
      };
      const frames = [];
      const push = (f, snap = this.snapshot()) => frames.push({ snap, hl: JSON.parse(JSON.stringify(hl)), ...f });
      return { hl, frames, push };
    }

    insert(word) {
      const { hl, frames, push } = this.recorder(word);
      const H = hl.H;
      const already = this.has(word);
      push({
        title: `Insert ${w(word)}`,
        text: `One 64-bit hash gives a start h and an odd step. The ${this.k} bits are h, h + step, h + 2·step, each scaled down to 0…${this.m - 1}.`,
        math: this.hashMath(word, H),
        code: 'bloom_filter.hpp · ProbeSequence',
        hold: 1.6,
      });
      let fresh = 0;
      for (let i = 0; i < this.k; i++) {
        const p = H.pos[i];
        Object.assign(hl, { cells: { [p]: 'probe' } });
        hl.nodes[i] = 'active';
        hl.toHash[i] = 'is-on';
        hl.toCell[i] = 'is-on';
        hl.vals[i] = p;
        push({ title: `h${sub(i + 1)} points to bit ${p}`, math: this.formula(H, i), code: 'bloom_filter.hpp · ProbeSequence::next()', hold: 1 });
        const wasSet = this.bits[p] === 1;
        this.bits[p] = 1;
        if (!this.owners[p].includes(word)) this.owners[p].push(word);
        if (!wasSet) fresh++;
        hl.nodes[i] = 'done';
        hl.cells = {};
        const first = H.pos.indexOf(p); // an earlier hash of this same word may have landed here
        const others = this.owners[p].filter((o) => o !== word);
        let step;
        if (!wasSet) step = { title: `Set bit ${p} to 1`, code: 'bloom_filter.hpp · set_bit()', hold: 0.7 };
        else if (first < i)
          step = {
            title: `Bit ${p} again: h${sub(first + 1)} landed here too`,
            text: `Positions can coincide; the C++ code does not prevent it (about 1 word in ${Math.round(this.m / 3)} at m = ${this.m}).`,
            code: 'bloom_filter.hpp · set_bit()',
            hold: 1.2,
          };
        else if (others.length)
          step = { title: `Bit ${p} is already 1`, text: `It is shared with ${others.map(w).join(', ')}. That is why bits can never be cleared, and why there is no delete.`, code: 'bloom_filter.hpp · set_bit()', hold: 1 };
        else step = { title: `Bit ${p} is already 1`, code: 'bloom_filter.hpp · set_bit()', hold: 0.7 };
        push(step);
      }
      if (!already) this.keys.push(word);
      hl.input = 'hit';
      push({
        title: already ? `${w(word)} was already in the set` : `${w(word)} is in the filter`,
        text: `${fresh} new bit${fresh === 1 ? '' : 's'} set.`,
        tone: 'hit',
      });
      return frames;
    }

    query(word) {
      const { hl, frames, push } = this.recorder(word);
      const H = hl.H;
      const snap = this.snapshot();
      push({ title: `Query ${w(word)}`, text: `Same hash, so the same ${this.k} bits an insert would have set.`, math: this.hashMath(word, H), code: 'bloom_filter.hpp · contains()', hold: 1.4 }, snap);
      for (let i = 0; i < this.k; i++) {
        const p = H.pos[i];
        hl.nodes[i] = 'active';
        hl.toHash[i] = 'is-on';
        hl.toCell[i] = 'is-probe';
        hl.vals[i] = p;
        hl.cells[p] = 'probe';
        push({ title: `h${sub(i + 1)} points to bit ${p}`, math: this.formula(H, i), code: 'bloom_filter.hpp · test_bit()', hold: 0.9 }, snap);
        if (this.bits[p]) {
          hl.nodes[i] = 'hit';
          hl.toHash[i] = 'is-hit';
          hl.toCell[i] = 'is-hit';
          hl.cells[p] = 'hit';
          push({ title: `Bit ${p} is 1`, tone: 'hit', hold: 0.6 }, snap);
        } else {
          hl.nodes[i] = 'miss';
          hl.toHash[i] = 'is-miss';
          hl.toCell[i] = 'is-miss';
          hl.cells[p] = 'miss';
          hl.input = 'miss';
          push(
            {
              title: `Bit ${p} is 0, so ${w(word)} is definitely not in the set`,
              text: 'One zero is proof. A Bloom filter never gives a false negative.',
              tone: 'miss',
              code: 'bloom_filter.hpp · contains(): return false',
            },
            snap,
          );
          return frames;
        }
      }
      if (this.has(word)) {
        hl.input = 'hit';
        push({ title: `All ${this.k} bits are 1: probably in the set`, text: `Correct: ${w(word)} was inserted.`, tone: 'hit' }, snap);
      } else {
        hl.input = 'probe';
        push(
          {
            title: `All ${this.k} bits are 1, but this is a false positive`,
            text: `${w(word)} was never inserted. Other words set all of its bits.`,
            math: [...new Set(H.pos)].map((p) => `bit ${p} ← ${this.owners[p].map(FV.esc).join(', ')}`).join('    '),
            tone: 'warn',
          },
          snap,
        );
      }
      return frames;
    }
  }
  FV.BloomModel = BloomModel;

  // ================================================================= view
  const W = 1000;
  const Y_KEY = 42;
  const Y_HASH = 142;
  const Y_BITS = 232;
  const CELL_H = 46;

  class BloomView {
    constructor(root) {
      this.root = root;
      this.svg = root.querySelector('[data-stage]');
      this.narr = root.querySelector('[data-narration]');
      this.statsEl = root.querySelector('[data-stats]');
      this.chipsEl = root.querySelector('[data-keys]');
      this.m = 64;
      this.player = new FV.Player(root.querySelector('[data-player]'), {
        onFrame: (f, i, n) => this.render(f, i, n),
        onReset: () => this.reset(),
      });
      this.input = FV.bindToolbar(root, {
        insert: (word) => this.player.load(this.model.insert(word)),
        query: (word) => this.player.load(this.model.query(word)),
        sample: () => this.addSamples(),
        falsepos: () => this.findFalsePositive(),
      });
      FV.segmented(root.querySelector('[data-param="m"]'), (v) => {
        this.m = Number(v);
        this.reset();
      });
      this.reset();
    }

    reset() {
      this.model = new BloomModel({ expectedKeys: this.m / 8, bitsPerKey: 8, k: 3 });
      this.build();
      this.player.load([this.restFrame('The filter is empty', `All ${this.m} bits are 0. Type a word and press Insert.`)]);
    }

    restFrame(title, text, tone) {
      return { snap: this.model.snapshot(), hl: { word: null, input: 'idle', nodes: [], toHash: [], toCell: [], vals: [], cells: {} }, title, text, tone };
    }

    addSamples() {
      const added = FV.SAMPLE_WORDS.filter((x) => !this.model.has(x)).slice(0, 4);
      added.forEach((x) => this.model.setBits(x));
      this.player.load([this.restFrame(`Added ${added.map(w).join(', ')}`, 'Insert another word, or query one.')]);
    }

    findFalsePositive() {
      const word = FV.findWord((x) => this.model.contains(x), new Set(this.model.keys));
      if (!word) {
        this.player.load([this.restFrame('No false positive yet', 'Insert a few more words first.')]);
        return;
      }
      this.input.value = word;
      this.player.load(this.model.query(word));
    }

    build() {
      const svg = this.svg;
      svg.replaceChildren();
      const m = this.m;
      // 64 bits per row, so the smallest C++ array (64 bits) is one row and no line crosses another row
      const cols = Math.min(m, 64);
      const rows = Math.ceil(m / cols);
      const gap = cols > 32 ? 2 : 4;
      const cellW = Math.min(54, (W - 24 - (cols - 1) * gap) / cols);
      const cellH = cols > 32 ? 58 : CELL_H;
      const rowH = cellH + 34;
      const x0 = (W - (cols * cellW + (cols - 1) * gap)) / 2;
      this.digits = cellW >= 20; // slim cells show the bit by colour alone
      svg.setAttribute('viewBox', `0 0 ${W} ${Y_BITS + rows * rowH - 12}`);

      this.cellPos = [];
      for (let i = 0; i < m; i++) {
        const r = Math.floor(i / cols);
        const c = i % cols;
        this.cellPos.push({ x: x0 + c * (cellW + gap), y: Y_BITS + r * rowH, w: cellW, h: cellH });
      }
      this.hashX = (i) => W / 2 + (i - 1) * 230;
      this.flowIn = [];
      this.flowOut = [];
      for (let i = 0; i < this.model.k; i++) {
        const p = FV.flowPath(svg);
        p.setAttribute('d', FV.curve(W / 2, Y_KEY + 21, this.hashX(i), Y_HASH - 20));
        this.flowIn.push(p);
      }
      this.inputPill = FV.pill(svg, W / 2, Y_KEY, 'x', 42);
      this.nodes = [];
      this.vals = [];
      for (let i = 0; i < this.model.k; i++) {
        this.nodes.push(FV.node(svg, this.hashX(i), Y_HASH, `h${sub(i + 1)}`));
        this.vals.push(FV.svg('text', { x: this.hashX(i) + 30, y: Y_HASH + 5, class: 't-val' }, svg));
      }
      this.cells = this.cellPos.map((p, i) => {
        const g = FV.svg('g', { class: 'cell' }, svg);
        FV.svg('rect', { x: p.x, y: p.y, width: p.w, height: p.h, rx: this.digits ? 6 : 3 }, g);
        const bit = FV.svg('text', { x: p.x + p.w / 2, y: p.y + p.h / 2 + 5, 'text-anchor': 'middle' }, g);
        const title = FV.svg('title', {}, g);
        const idx = FV.svg('text', { x: p.x + p.w / 2, y: p.y + p.h + 18, 'text-anchor': 'middle', class: 'idx' }, svg);
        idx.textContent = i;
        return { g, bit, title, idx };
      });
      // lines to the bits are drawn above the cells, so a line to a lower row stays visible
      for (let i = 0; i < this.model.k; i++) this.flowOut.push(FV.flowPath(svg));
    }

    render(frame, index, count) {
      const { snap, hl } = frame;
      const last = snap.bits.length - 1;
      snap.bits.forEach((b, i) => {
        const cell = this.cells[i];
        const overlay = hl.cells[i];
        FV.setClass(cell.g, 'cell', overlay || (b ? 'set' : null));
        FV.setText(cell.bit, this.digits ? String(b) : '');
        FV.setText(cell.title, `bit ${i} = ${b}` + (snap.owners[i].length ? ` · set by ${snap.owners[i].join(', ')}` : ''));
        // indices only where they help: the highlighted bits and the two ends
        cell.idx.setAttribute('class', overlay ? 'idx is-on' : i === 0 || i === last ? 'idx' : 'idx is-hidden');
      });
      FV.setPill(this.inputPill, hl.word || 'word', 96, 10, 36);
      FV.setClass(this.inputPill.g, 'pill', hl.word ? hl.input : 'idle');
      for (let i = 0; i < this.model.k; i++) {
        FV.setClass(this.nodes[i].g, 'node', hl.nodes[i] || 'idle');
        FV.setText(this.vals[i], hl.vals[i] == null ? '' : `→ ${hl.vals[i]}`);
        FV.setFlow(this.flowIn[i], null, hl.toHash[i]);
        const pos = hl.H ? hl.H.pos[i] : null;
        const t = pos == null ? null : this.cellPos[pos];
        FV.setFlow(this.flowOut[i], t ? FV.curve(this.hashX(i), Y_HASH + 20, t.x + t.w / 2, t.y - 3) : null, hl.toCell[i]);
      }
      FV.narrate(this.narr, frame, index, count);
      this.renderStats(snap);
      FV.renderChips(this.chipsEl, snap.keys, (word) => {
        this.input.value = word;
        this.player.load(this.model.query(word));
      });
    }

    renderStats(snap) {
      const { m, k } = snap;
      const n = snap.keys.length;
      const ones = snap.bits.reduce((x, y) => x + y, 0);
      const eps = Math.pow(1 - Math.exp((-k * n) / m), k);
      this.statsEl.innerHTML =
        `<code>${snap.call}</code> · <b>${n}</b> word${n === 1 ? '' : 's'} · <b>${ones}</b> of ${m} bits set (${FV.pct(ones / m, 0)}) · ` +
        `false-positive rate ε ≈ (1 − e<sup>−${k}·${n}/${m}</sup>)<sup>${k}</sup> = <b>${FV.prob(eps)}</b>`;
    }
  }
  FV.BloomView = BloomView;
})();
