/* xor.js — XOR filter: model (no DOM) and the animated view.
 *
 * The model is a port of include/filters/xor_filter.hpp and builds exactly
 * the table that XorFilter<f>::build(keys) builds for the same words
 * (checked against the compiled header): c = ⌊(32 + 1.23·n) / 3⌋·3 cells in
 * three blocks of L, one seed per attempt from SplitMix64(0x5eed000000000001),
 * and from h = mix64(hash_bytes(word), seed)
 *     h0 = reduce32(low32(h), L)
 *     h1 = L  + reduce32(low32(rotl64(h, 21)), L)
 *     h2 = 2L + reduce32(low32(rotl64(h, 42)), L)
 *     fingerprint = (h XOR (h >> 32)) & (2^f - 1).
 * Peeling keeps, per cell, a count and the XOR of its words' hashes
 * (PeelCell), and the cells are filled in reverse peeling order. */
(function () {
  'use strict';
  const FV = window.FV;
  const { hex, w, sub } = FV;
  const C = FV.cpp;

  const OPTIONS_SEED = 0x5eed000000000001n; // BuildOptions::seed
  const CAPACITY_FACTOR = 1.23; // BuildOptions::capacity_factor
  const MAX_ATTEMPTS = 100; // BuildOptions::max_attempts
  const MAX_KEYS = 10;
  const copy = (x) => JSON.parse(JSON.stringify(x));

  // ================================================================ model
  class XorModel {
    constructor({ fpBits = 8 } = {}) {
      this.f = fpBits;
      this.mask = 2 ** fpBits - 1;
      this.keys = [];
      this.built = null; // {seed (BigInt), c, L, pos, table, attempts}
    }

    /** The C++ call this model reproduces. */
    get cppCall() {
      return `XorFilter<${this.f}>::build(keys)`;
    }
    /** allocate(): 32 + 1.23·n cells, rounded down to a multiple of 3. */
    static capacityFor(n) {
      return Math.floor(Math.floor(32 + CAPACITY_FACTOR * n) / 3) * 3;
    }
    hashOf(word, seed) {
      return C.mix64(C.hashBytes(word), seed);
    }
    /** positions(): one cell in each block, from three rotations of the same hash. */
    positionsOfHash(h, L) {
      return [
        C.reduce32(C.low32(h), L),
        L + C.reduce32(C.low32(C.rotl64(h, 21)), L),
        2 * L + C.reduce32(C.low32(C.rotl64(h, 42)), L),
      ];
    }
    fingerprintOfHash(h) {
      return Number((h ^ (h >> 32n)) & BigInt(this.mask));
    }
    positions(word, seed, L) {
      return this.positionsOfHash(this.hashOf(word, seed), L);
    }
    fingerprint(word, seed) {
      return this.fingerprintOfHash(this.hashOf(word, seed));
    }
    fpHex(v) {
      return hex(v, Math.ceil(this.f / 4));
    }
    has(word) {
      return this.keys.includes(word);
    }
    contains(word) {
      if (!this.built) return false;
      const { seed, L, table } = this.built;
      const h = this.hashOf(word, seed);
      const [a, b, c] = this.positionsOfHash(h, L);
      return (table[a] ^ table[b] ^ table[c]) === this.fingerprintOfHash(h);
    }

    /**
     * One peeling attempt, as XorFilter::peel(): every cell keeps how many
     * words use it and the XOR of their hashes. A cell with count 1 holds
     * exactly one hash, so that XOR IS the hash of its only word.
     */
    peel(seed, L) {
      const n = this.keys.length;
      const c = 3 * L;
      const hashes = this.keys.map((k) => this.hashOf(k, seed));
      const wordOf = new Map(hashes.map((h, k) => [h, k]));
      const pos = hashes.map((h) => this.positionsOfHash(h, L));
      const count = new Array(c).fill(0);
      const xorOfHashes = new Array(c).fill(0n);
      pos.forEach((cells, k) =>
        cells.forEach((cell) => {
          count[cell]++; // add_key()
          xorOfHashes[cell] ^= hashes[k];
        }),
      );
      const initialCounts = count.slice();
      const leaves = [];
      for (let cell = 0; cell < c; cell++) if (count[cell] === 1) leaves.push(cell);
      const initialLeaves = leaves.slice();
      const events = [];
      const stack = [];
      while (leaves.length) {
        const cell = leaves.pop();
        if (count[cell] !== 1) continue; // emptied in the meantime
        const h = xorOfHashes[cell]; // the only word left in this cell
        const k = wordOf.get(h);
        stack.push({ k, cell });
        const newLeaves = [];
        for (const other of pos[k]) {
          count[other]--; // remove_key()
          xorOfHashes[other] ^= h;
          if (count[other] === 1) {
            leaves.push(other);
            newLeaves.push(other);
          }
        }
        events.push({ k, cell, hash: FV.hex64(h), counts: count.slice(), newLeaves });
      }
      return { pos, hashes, initialCounts, initialLeaves, events, stack, ok: stack.length === n, finalCounts: count };
    }

    /** Replace the word set and build from scratch, recording every step. */
    build(keys) {
      this.keys = keys.slice();
      const n = this.keys.length;
      const c = XorModel.capacityFor(n);
      const L = c / 3;

      // The attempts, exactly as construct(): a new seed per attempt until peeling succeeds.
      const seeds = new C.SplitMix64(OPTIONS_SEED);
      const attempts = [];
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        const seed = seeds.next();
        const r = this.peel(seed, L);
        attempts.push({ attempt, seed, r });
        if (r.ok) break;
      }

      const frames = [];
      let snap = null;
      const push = (f, hl) => frames.push({ snap: copy(snap), hl: copy(hl), ...f });
      const base = (a) => ({
        keys: this.keys, c, L, f: this.f, seed: FV.hex64(a.seed), attempt: a.attempt, pos: a.r.pos,
        counts: null, stack: [], table: new Array(c).fill(null), phase: 'intro',
      });
      const empty = { keyState: {}, cellState: {}, edges: {}, cells: {} };

      snap = base(attempts[0]);
      push(
        {
          title: `Build the filter from ${n} word${n === 1 ? '' : 's'}`,
          text: `${c} cells in 3 blocks of ${L}. Like the C++ code, the table gets 32 spare cells, so small sets always fit. Cells no word uses stay 0 and are drawn thin.`,
          math: `c = ⌊(32 + 1.23·${n}) / 3⌋ · 3 = ${c} cells × ${this.f} bits`,
          code: 'xor_filter.hpp · allocate()',
          hold: 1.6,
        },
        empty,
      );

      let shownFailure = false;
      let skipped = 0;
      for (const a of attempts) {
        if (a.r.ok || !shownFailure) {
          if (a.attempt > 1) {
            snap = base(a);
            push(
              {
                title: `Try again with a new seed (attempt ${a.attempt})`,
                text: 'A new seed gives every word three new cells.' + (skipped ? ` ${skipped} more seed${skipped === 1 ? '' : 's'} also failed (not shown).` : ''),
                math: `seed = SplitMix64 #${a.attempt} = ${FV.hex64(a.seed)}`,
                code: 'xor_filter.hpp · construct()',
                hold: 1,
              },
              empty,
            );
          }
          this.recordPeel(a.r, push, base(a), (s) => (snap = s), L);
          if (!a.r.ok) shownFailure = true;
        } else {
          skipped++;
        }
      }
      const result = attempts[attempts.length - 1];
      if (!result.r.ok) {
        this.built = null;
        push({ title: `No seed worked in ${MAX_ATTEMPTS} attempts`, code: 'xor_filter.hpp · build() throws', tone: 'miss' }, empty);
        return frames;
      }

      // ---- assignment, in reverse peeling order (the vertex row steps back)
      const r = result.r;
      const table = new Array(c).fill(null);
      const order = r.stack.slice().reverse();
      snap.phase = 'assign';
      snap.counts = null;
      order.forEach(({ k, cell }, step) => {
        const fp = this.fingerprintOfHash(r.hashes[k]);
        const others = r.pos[k].filter((p) => p !== cell);
        const v = (p) => this.fpHex(table[p] ?? 0);
        const before = [v(others[0]), v(others[1])];
        const value = fp ^ (table[others[0]] ?? 0) ^ (table[others[1]] ?? 0);
        table[cell] = value;
        snap.table = table.slice();
        snap.stackDone = step + 1;
        push(
          {
            title: `Fill cell ${cell} for ${w(this.keys[k])}`,
            text: step === 0 ? 'Pop the stack. The word’s other two cells are already final, so this cell can make its XOR come out right.' : '',
            math: `B[${cell}] = fp(${FV.esc(this.keys[k])}) ⊕ B[${others[0]}] ⊕ B[${others[1]}] = ${this.fpHex(fp)} ⊕ ${before[0]} ⊕ ${before[1]} = ${this.fpHex(value)}`,
            code: 'xor_filter.hpp · assign_fingerprints()',
            hold: 1,
          },
          { keyState: { [k]: 'active' }, cellState: {}, edges: { [k]: 'is-on is-strong' }, cells: { [cell]: 'fresh', [others[0]]: 'probe', [others[1]]: 'probe' }, stackCurrent: step },
        );
      });

      this.built = { seed: result.seed, c, L, pos: r.pos, table: table.map((x) => x ?? 0), attempts: result.attempt };
      snap.table = this.built.table.slice(); // cells nobody filled keep 0, as in the C++ table
      snap.phase = 'built';
      push(
        {
          title: `Done: ${c} cells × ${this.f} bits`,
          text: 'Every word in the set now satisfies fp(x) = B[h₀] ⊕ B[h₁] ⊕ B[h₂]. A query reads exactly 3 cells.',
          tone: 'hit',
        },
        empty,
      );
      return frames;
    }

    /** Frames for one peeling attempt (hashing, leaves, each peel, outcome). */
    recordPeel(r, push, snap, setSnap, L) {
      const n = this.keys.length;
      setSnap(snap);
      snap.phase = 'hash';
      snap.counts = r.initialCounts.slice();
      const quiet = Object.fromEntries(this.keys.map((_, k) => [k, 'is-quiet']));
      push(
        {
          title: 'Each word points to one cell in every block',
          text: 'The number in a circle is how many words use that cell.',
          math: `h = mix64(hash_bytes(word), seed)\nh₀ = ⌊low32(h) · ${L} / 2<sup>32</sup>⌋\nh₁ = ${L} + ⌊low32(rotl64(h, 21)) · ${L} / 2<sup>32</sup>⌋\nh₂ = ${2 * L} + ⌊low32(rotl64(h, 42)) · ${L} / 2<sup>32</sup>⌋`,
          code: 'xor_filter.hpp · positions(), add_key()',
          hold: 1.8,
        },
        { keyState: {}, cellState: {}, edges: quiet, cells: {} },
      );
      const leafState = (cells) => Object.fromEntries(cells.map((c) => [c, 'probe']));
      push(
        {
          title: r.initialLeaves.length ? `Cells used by only one word: ${r.initialLeaves.join(', ')}` : 'No cell is used by only one word',
          text: r.initialLeaves.length ? 'Those words can be removed (“peeled”) first, because nobody else needs their cell. The C++ code takes them from the back.' : 'Peeling cannot even start.',
          code: 'xor_filter.hpp · peel()',
          hold: 1.1,
        },
        { keyState: {}, cellState: leafState(r.initialLeaves), edges: quiet, cells: {} },
      );

      const keyState = {};
      const edges = { ...quiet };
      const peeledCells = {};
      r.events.forEach((ev, i) => {
        const key = this.keys[ev.k];
        const others = r.pos[ev.k].filter((p) => p !== ev.cell);
        snap.counts = ev.counts.slice();
        snap.stack = r.stack.slice(0, i + 1);
        keyState[ev.k] = 'active';
        edges[ev.k] = 'is-hit';
        const cellState = { ...peeledCells, [ev.cell]: 'hit' };
        snap.counts.forEach((cnt, cell) => {
          if (cnt === 1 && !(cell in peeledCells) && cell !== ev.cell) cellState[cell] = 'probe';
        });
        push(
          {
            title: `Peel ${w(key)}: it is alone in cell ${ev.cell}`,
            text:
              i === 0
                ? `The cell's XOR of hashes is then exactly the hash of ${w(key)}, so no list of words is needed. Push it on the stack; cells ${others[0]} and ${others[1]} lose one word.`
                : `Push it on the stack. Cells ${others[0]} and ${others[1]} now have one word less.`,
            math: `cell ${ev.cell}: count = 1, xor_of_hashes = ${ev.hash} = h("${FV.esc(key)}")`,
            code: 'xor_filter.hpp · peel(), PeelCell',
            hold: i === 0 ? 1.6 : 1,
          },
          { keyState: { ...keyState }, cellState, edges: { ...edges }, cells: {}, stackNew: true },
        );
        keyState[ev.k] = 'peeled';
        edges[ev.k] = null; // a peeled word's edges disappear
        peeledCells[ev.cell] = 'empty';
      });

      if (r.ok) {
        push(
          { title: `All ${n} words peeled`, text: 'Now fill the cells by popping the stack: the last word peeled is filled first.', tone: 'hit', hold: 1 },
          { keyState: { ...keyState }, cellState: { ...peeledCells }, edges: { ...edges }, cells: {} },
        );
      } else {
        const stuckKeys = this.keys.map((_, k) => k).filter((k) => !(k in keyState));
        const stuckCells = {};
        r.finalCounts.forEach((cnt, cell) => {
          if (cnt >= 2) stuckCells[cell] = 'stuck';
        });
        stuckKeys.forEach((k) => {
          keyState[k] = 'stuck';
          edges[k] = 'is-stuck';
        });
        push(
          {
            title: 'Stuck: every remaining cell has 2 or more words',
            text: `${stuckKeys.map((k) => w(this.keys[k])).join(', ')} block each other. The build starts over with a new seed.`,
            tone: 'miss',
            code: 'xor_filter.hpp · peel() returns false',
          },
          { keyState: { ...keyState }, cellState: { ...peeledCells, ...stuckCells }, edges: { ...edges }, cells: {} },
        );
      }
    }

    query(word) {
      const empty = { keyState: {}, cellState: {}, edges: {}, cells: {} };
      if (!this.built) {
        return [{ snap: this.restSnap(), hl: empty, title: 'Build the filter first', text: 'Insert a few words or load the sample set.', tone: 'warn' }];
      }
      const { seed, L } = this.built;
      const h = this.hashOf(word, seed);
      const p = this.positionsOfHash(h, L);
      const fp = this.fingerprintOfHash(h);
      const t = this.built.table;
      const acc = t[p[0]] ^ t[p[1]] ^ t[p[2]];
      const snap = this.restSnap();
      const inSet = this.has(word);
      const q = { word, pos: p, inSet, index: this.keys.indexOf(word) };
      const probe = { [p[0]]: 'probe', [p[1]]: 'probe', [p[2]]: 'probe' };
      const frames = [];
      frames.push({
        snap,
        hl: { ...empty, cells: probe, query: { ...q, state: 'probe' } },
        title: `Query ${w(word)}: cells ${p[0]}, ${p[1]} and ${p[2]}`,
        text: 'Hash the word with the seed the build used: one cell in each block.',
        math: `h = mix64(hash_bytes("${FV.esc(word)}"), seed) = ${FV.hex64(h)}`,
        code: 'xor_filter.hpp · contains(), positions()',
        hold: 1.2,
      });
      frames.push({
        snap,
        hl: { ...empty, cells: probe, query: { ...q, state: 'active' } },
        title: 'XOR the 3 cells',
        math: `B[${p[0]}] ⊕ B[${p[1]}] ⊕ B[${p[2]}] = ${this.fpHex(t[p[0]])} ⊕ ${this.fpHex(t[p[1]])} ⊕ ${this.fpHex(t[p[2]])} = ${this.fpHex(acc)}`,
        code: 'xor_filter.hpp · xor_of_cells()',
        hold: 1.1,
      });
      const match = acc === fp;
      const state = match ? 'hit' : 'miss';
      const cells = { [p[0]]: state, [p[1]]: state, [p[2]]: state };
      const verdict = !match
        ? { title: `No match: ${w(word)} is definitely not in the set`, tone: 'miss' }
        : inSet
          ? { title: 'Match: probably in the set', text: `Correct: ${w(word)} is in the set.`, tone: 'hit' }
          : { title: 'Match, but this is a false positive', text: `${w(word)} was never in the set. Its 3 cells XOR to its fingerprint by chance (1 in ${2 ** this.f}).`, tone: 'warn' };
      frames.push({
        snap,
        hl: { ...empty, cells, query: { ...q, state: match ? (inSet ? 'hit' : 'probe') : 'miss' } },
        math: `${this.fpHex(acc)} ${match ? '=' : '≠'} fingerprint = (h ⊕ (h >> 32)) & ${hex(this.mask)} = ${this.fpHex(fp)}`,
        code: 'xor_filter.hpp · fingerprint()',
        ...verdict,
      });
      return frames;
    }

    restSnap() {
      const b = this.built;
      const c = b ? b.c : XorModel.capacityFor(this.keys.length);
      return {
        keys: this.keys.slice(), c, L: c / 3, f: this.f, seed: b ? FV.hex64(b.seed) : null, attempt: b ? b.attempts : null,
        pos: b ? b.pos : null, counts: null, stack: [], table: b ? b.table.slice() : new Array(c).fill(null),
        phase: b ? 'built' : 'intro',
      };
    }
  }
  FV.XorModel = XorModel;
  FV.XOR_MAX_KEYS = MAX_KEYS;

  // ================================================================= view
  const W = 1000;
  const Y_KEYS = 40;
  const Y_VERT = 196;
  const Y_CELLS = 254;
  const CELL_H = 44;
  const BLOCK_GAP = 26;
  const CELL_GAP = 3;
  const THIN = 5;

  class XorView {
    constructor(root) {
      this.root = root;
      this.svg = root.querySelector('[data-stage]');
      this.narr = root.querySelector('[data-narration]');
      this.statsEl = root.querySelector('[data-stats]');
      this.chipsEl = root.querySelector('[data-keys]');
      this.stackEl = root.querySelector('[data-stack]');
      this.fpBits = 8;
      this.player = new FV.Player(root.querySelector('[data-player]'), {
        onFrame: (f, i, n) => this.render(f, i, n),
        onReset: () => this.reset(),
      });
      this.input = FV.bindToolbar(root, {
        insert: (word) => this.insert(word),
        query: (word) => this.player.load(this.model.query(word)),
        sample: () => this.loadSample(),
        falsepos: () => this.findFalsePositive(),
      });
      FV.segmented(root.querySelector('[data-param="fpBits"]'), (v) => {
        this.fpBits = Number(v);
        const keys = this.model.keys;
        this.model = new FV.XorModel({ fpBits: this.fpBits });
        if (keys.length) this.player.load(this.model.build(keys));
        else this.reset();
      });
      this.reset();
    }

    rest(title, text, tone) {
      return { snap: this.model.restSnap(), hl: { keyState: {}, cellState: {}, edges: {}, cells: {} }, title, text, tone };
    }

    reset() {
      this.model = new FV.XorModel({ fpBits: this.fpBits });
      this.player.load([this.rest('No words yet', 'Insert words one by one (each insert rebuilds the filter), or load the sample set.')]);
    }

    insert(word) {
      const m = this.model;
      if (m.has(word)) return this.player.load([this.rest(`${w(word)} is already in the set`, 'Query it to see the lookup.', 'warn')]);
      if (m.keys.length >= MAX_KEYS) return this.player.load([this.rest(`This demo stops at ${MAX_KEYS} words`, 'More would make the picture unreadable. Reset, or query the words you have.', 'warn')]);
      this.player.load(m.build([...m.keys, word]));
    }

    loadSample() {
      this.player.load(this.model.build(FV.SAMPLE_WORDS.slice(0, 7)));
    }

    findFalsePositive() {
      const word = FV.findWord((x) => this.model.contains(x), new Set(this.model.keys));
      if (!word) return this.player.load(this.model.query(FV.PROBE_WORDS[0]));
      this.input.value = word;
      this.player.load(this.model.query(word));
    }

    // ----- layout depends on the words, c and which cells they use; rebuilt when that changes
    layout(snap) {
      const used = new Set(snap.pos ? snap.pos.flat() : []);
      const sig = `${snap.keys.join('|')}#${snap.c}#${[...used].sort((a, b) => a - b).join(',')}`;
      if (sig === this.sig) return;
      this.sig = sig;
      const svg = this.svg;
      svg.replaceChildren();
      const n = snap.keys.length;
      const { c, L } = snap;
      svg.setAttribute('viewBox', `0 0 ${W} ${Y_CELLS + CELL_H + 66}`);

      // Widths: every used cell gets the same width, unused cells (always 0) a thin sliver.
      const uniform = used.size === 0; // nothing hashed yet: all cells alike
      const isWide = (cell) => uniform || used.has(cell);
      const wideCount = uniform ? c : used.size;
      const room = W - 40 - 2 * BLOCK_GAP - (c - 3) * CELL_GAP - (c - wideCount) * THIN;
      const wide = Math.min(56, room / wideCount);
      const boxes = [];
      let x = 0;
      for (let cell = 0; cell < c; cell++) {
        if (cell > 0) x += cell % L === 0 ? BLOCK_GAP : CELL_GAP;
        const width = isWide(cell) ? wide : THIN;
        boxes.push({ x, w: width, wide: isWide(cell) });
        x += width;
      }
      const shift = (W - x) / 2;
      boxes.forEach((b) => (b.x += shift));
      const cellX = (cell) => boxes[cell].x + boxes[cell].w / 2;
      this.cellX = cellX;
      this.compact = wide < 40; // narrow cells show "a7" instead of "0xa7"
      const r = Math.min(20, wide / 2 - 2);

      for (let b = 0; b < 3; b++) {
        const first = boxes[b * L];
        const last = boxes[b * L + L - 1];
        const x0 = first.x - 8;
        const width = last.x + last.w - first.x + 16;
        FV.svg('rect', { class: 'block-panel', x: x0, y: Y_VERT - 32, width, height: Y_CELLS + CELL_H + 34 - (Y_VERT - 32), rx: 12 }, svg);
        FV.svg('text', { x: x0 + width / 2, y: Y_CELLS + CELL_H + 56, 'text-anchor': 'middle', class: 'block-label' }, svg).textContent = `block ${b} · h${sub(b)}`;
      }

      const spacing = (W - 40) / (n + 1); // n words, plus a slot on the right for a query word
      this.keyX = (k) => 20 + spacing * (k + 0.5);
      this.spacing = spacing;
      this.edgeEls = snap.keys.map(() => [FV.flowPath(svg), FV.flowPath(svg), FV.flowPath(svg)]);
      this.queryEdges = [FV.flowPath(svg), FV.flowPath(svg), FV.flowPath(svg)];
      this.vertexEls = [];
      this.cellEls = [];
      for (let cell = 0; cell < c; cell++) {
        const box = boxes[cell];
        const cx = cellX(cell);
        this.vertexEls.push(box.wide ? FV.node(svg, cx, Y_VERT, '', r) : null);
        const base = box.wide ? 'cell' : 'cell thin';
        const g = FV.svg('g', { class: base }, svg);
        FV.svg('rect', { x: box.x, y: Y_CELLS, width: box.w, height: CELL_H, rx: box.wide ? 6 : 2 }, g);
        const text = FV.svg('text', { x: cx, y: Y_CELLS + CELL_H / 2 + 5, 'text-anchor': 'middle' }, g);
        FV.svg('title', {}, g).textContent = box.wide ? `cell ${cell}` : `cell ${cell}: no word uses it, so it stays 0`;
        const idx = FV.svg('text', { x: cx, y: Y_CELLS + CELL_H + 20, 'text-anchor': 'middle', class: 'idx' }, svg);
        idx.textContent = cell;
        this.cellEls.push({ g, text, idx, base, wide: box.wide });
      }
      this.pills = snap.keys.map((key, k) => {
        const pill = FV.pill(svg, this.keyX(k), Y_KEYS, key, 34);
        this.fitPill(pill, key);
        return pill;
      });
      this.queryPill = FV.pill(svg, this.keyX(n), Y_KEYS, '?', 34);
    }

    fitPill(pill, text) {
      // ~8.6px per character at 15px; truncate with an ellipsis if the slot is too narrow
      const max = this.spacing - 8;
      const fits = (s) => s.length * 8.6 + 24 <= max;
      let label = text;
      if (!fits(label)) {
        while (label.length > 2 && !fits(label + '…')) label = label.slice(0, -1);
        label += '…';
      }
      FV.setPill(pill, label, Math.min(70, max), 8.6, 24);
      pill.text.setAttribute('font-size', '15');
    }

    render(frame, index, count) {
      const { snap, hl } = frame;
      this.layout(snap);
      const n = snap.keys.length;
      const pos = snap.pos;
      const graph = snap.counts != null; // vertex row visible only while hashing / peeling
      const targetY = graph ? Y_VERT - 21 : Y_CELLS - 3;

      snap.keys.forEach((key, k) => {
        FV.setClass(this.pills[k].g, 'pill', hl.keyState[k] || 'key');
        for (let j = 0; j < 3; j++) {
          const d = pos ? FV.curve(this.keyX(k), Y_KEYS + 17, this.cellX(pos[k][j]), targetY) : null;
          FV.setFlow(this.edgeEls[k][j], d, pos ? hl.edges[k] || null : null);
        }
      });

      const q = hl.query;
      if (q) {
        const qx = q.inSet ? this.keyX(q.index) : this.keyX(n);
        if (!q.inSet) {
          this.fitPill(this.queryPill, q.word);
          FV.setClass(this.queryPill.g, 'pill', q.state === 'active' ? 'probe' : q.state);
        } else {
          FV.setClass(this.queryPill.g, 'pill', 'hidden');
          FV.setClass(this.pills[q.index].g, 'pill', q.state === 'active' ? 'active' : q.state);
        }
        const state = q.state === 'hit' ? 'is-hit' : q.state === 'miss' ? 'is-miss' : 'is-probe';
        q.pos.forEach((cell, j) => FV.setFlow(this.queryEdges[j], FV.curve(qx, Y_KEYS + 17, this.cellX(cell), Y_CELLS - 3), state));
      } else {
        FV.setClass(this.queryPill.g, 'pill', 'hidden');
        this.queryEdges.forEach((e) => FV.setFlow(e, null, null));
      }

      for (let cell = 0; cell < snap.c; cell++) {
        const node = this.vertexEls[cell];
        const cnt = graph ? snap.counts[cell] : null;
        if (node) {
          FV.setText(node.text, cnt == null ? '' : String(cnt));
          node.g.style.opacity = graph ? '' : '0';
          FV.setClass(node.g, 'node', hl.cellState[cell] || (cnt === 0 ? 'empty' : 'count'));
        }
        const el = this.cellEls[cell];
        const value = snap.table[cell];
        const overlay = hl.cells[cell];
        FV.setClass(el.g, el.base, overlay || (value != null && el.wide ? 'filled' : null));
        const label = value == null || !el.wide ? '' : this.compact ? value.toString(16).padStart(Math.ceil(snap.f / 4), '0') : this.model.fpHex(value);
        FV.setText(el.text, label);
        const on = overlay || hl.cellState[cell] === 'hit';
        el.idx.setAttribute('class', on ? 'idx is-on' : el.wide ? 'idx' : 'idx is-hidden');
      }

      FV.narrate(this.narr, frame, index, count);
      this.renderStack(snap, hl);
      this.renderStats(snap);
      FV.renderChips(this.chipsEl, snap.keys, (word) => {
        this.input.value = word;
        this.player.load(this.model.query(word));
      }, 'nothing yet');
    }

    /** The peeling stack as one row: bottom on the left, top on the right. */
    renderStack(snap, hl) {
      const el = this.stackEl;
      el.replaceChildren();
      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = 'Peeling stack';
      el.appendChild(label);
      if (!snap.stack.length) {
        const s = document.createElement('span');
        s.textContent = snap.phase === 'built' ? 'used up by the fill step' : 'empty';
        el.appendChild(s);
        return;
      }
      const top = snap.stack.length - 1;
      snap.stack.forEach((e, i) => {
        const chip = document.createElement('span');
        chip.className = 'stack-chip';
        chip.textContent = `${snap.keys[e.k]} · ${e.cell}`;
        const fromTop = top - i;
        if (snap.phase === 'assign') {
          if (fromTop === hl.stackCurrent) chip.classList.add('is-current');
          else if (fromTop < hl.stackCurrent) chip.classList.add('is-done');
        } else if (hl.stackNew && i === top) {
          chip.classList.add('is-new');
        }
        el.appendChild(chip);
      });
      const arrow = document.createElement('span');
      arrow.textContent = '← top';
      el.appendChild(arrow);
    }

    renderStats(snap) {
      const n = snap.keys.length;
      const bits = snap.c * snap.f;
      this.statsEl.innerHTML =
        `<code>${this.model.cppCall}</code> · <b>${n}</b> word${n === 1 ? '' : 's'} · <b>${snap.c}</b> cells × ${snap.f} bits` +
        (n ? ` = ${(bits / n).toFixed(1)} bits per word (mostly the 32 spare cells; ${(1.23 * snap.f).toFixed(1)} for big sets)` : '') +
        ` · false-positive rate 2<sup>−${snap.f}</sup> = <b>${FV.prob(Math.pow(2, -snap.f))}</b>`;
    }
  }
  FV.XorView = XorView;
})();
