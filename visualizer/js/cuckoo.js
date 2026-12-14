/* cuckoo.js — Cuckoo filter: model (no DOM) and the animated view.
 *
 * The model is a port of include/filters/cuckoo_filter.hpp and ends every
 * operation in exactly the state the C++ class reaches for the same words
 * (checked against the compiled header): m buckets of 4 slots, f-bit
 * fingerprints (0 = empty slot), and from h = mix64(hash_bytes(word), seed)
 *     h1 = reduce32(low32(h), m),   f = reduce32(high32(h), 2^f - 1) + 1,
 *     h2 = (hash(f) - h1) mod m     with hash(f) = reduce32(low32(murmur64(f)), m).
 * Kicks use the C++ SplitMix64 generator, give up after 500 kicks, and the
 * fingerprint left over goes to the single "victim" slot. */
(function () {
  'use strict';
  const FV = window.FV;
  const { hex, w } = FV;
  const C = FV.cpp;

  const clone = (x) => JSON.parse(JSON.stringify(x));

  const DEFAULT_SEED = 0x5eedc0c000000001n; // CuckooFilter::kDefaultSeed
  const SLOTS = 4; // kSlotsPerBucket
  const MAX_KICKS = 500; // kMaxKicks
  const SHOWN_KICKS = 10; // kicks animated one by one; the rest of a long chain is summarised

  // ================================================================ model
  class CuckooModel {
    /** Built like the C++ CuckooFilter<fpBits>(4·buckets, 1.0): room for exactly 4·buckets fingerprints. */
    constructor({ buckets = 8, fpBits = 8 } = {}) {
      this.expectedKeys = SLOTS * buckets;
      this.loadFactor = 1.0;
      this.m = Math.ceil(this.expectedKeys / (SLOTS * this.loadFactor)); // num_buckets_
      this.b = SLOTS;
      this.f = fpBits;
      this.fpMask = 2 ** fpBits - 1; // kFpMask
      this.maxKicks = MAX_KICKS;
      this.shownKicks = SHOWN_KICKS;
      this.table = Array.from({ length: this.m }, () => Array(SLOTS).fill(null)); // entries {fp, key}
      this.victim = null; // {fp, key, bucket}
      this.keys = []; // ground truth (a multiset: the same word may be inserted twice, as in the C++)
      this.kicks = 0; // total_kicks_
      this.rng = new C.SplitMix64(DEFAULT_SEED ^ 0xabcdefn); // rng_(seed ^ 0xabcdef)
    }

    /** The C++ call this model reproduces. */
    get cppCall() {
      return `CuckooFilter<${this.f}>(${this.expectedKeys}, 1.0)`;
    }
    fpHex(fp) {
      return hex(fp, Math.ceil(this.f / 4));
    }

    /** hash_key(): one 64-bit hash; the low half picks the bucket, the high half makes the fingerprint. */
    hashKey(word) {
      const h = C.mix64(C.hashBytes(word), DEFAULT_SEED);
      const lo = C.low32(h);
      const hi = C.high32(h);
      return { h, lo, hi, bucket: C.reduce32(lo, this.m), fp: C.reduce32(hi, this.fpMask) + 1 }; // make_fingerprint()
    }
    fingerprint(word) {
      return this.hashKey(word).fp;
    }
    index(word) {
      return this.hashKey(word).bucket;
    }
    /** hash(f) in alternate_bucket(): reduce32(low32(murmur64(f)), m). */
    fpHash(fp) {
      return C.reduce32(C.low32(C.murmur64(BigInt(fp))), this.m);
    }
    /** alternate_bucket(): (hash(f) - bucket) mod m. Needs only (bucket, fp), never the word. */
    alt(bucket, fp) {
      const g = this.fpHash(fp);
      return g >= bucket ? g - bucket : g + this.m - bucket;
    }
    altFormula(bucket, fp, name = 'h₂', from = 'h₁') {
      const g = this.fpHash(fp);
      return `${name} = (hash(f) − ${from}) mod ${this.m} = (${g} − ${bucket}) mod ${this.m} = ${this.alt(bucket, fp)}`;
    }
    coinFlip() {
      return (this.rng.next() & 1n) === 1n;
    }
    randomSlot() {
      return Number(this.rng.next() % BigInt(SLOTS));
    }

    count() {
      return this.table.reduce((n, bucket) => n + bucket.filter(Boolean).length, 0) + (this.victim ? 1 : 0);
    }
    has(word) {
      return this.keys.includes(word);
    }
    contains(word) {
      const { fp, bucket: i1 } = this.hashKey(word);
      const i2 = this.alt(i1, fp);
      const inBucket = (i) => this.table[i].some((e) => e && e.fp === fp);
      const inVictim = this.victim && this.victim.fp === fp && (this.victim.bucket === i1 || this.victim.bucket === i2);
      return inBucket(i1) || inBucket(i2) || Boolean(inVictim);
    }
    freeSlot(bucket) {
      return this.table[bucket].findIndex((e) => e === null);
    }
    snapshot() {
      return { table: clone(this.table), victim: this.victim ? { ...this.victim } : null, keys: this.keys.slice(), kicks: this.kicks, m: this.m, b: this.b, f: this.f, call: this.cppCall };
    }

    // ---------------------------------------------------- frame recording
    recorder(word) {
      const K = this.hashKey(word);
      const fp = K.fp;
      const i1 = K.bucket;
      const i2 = this.alt(i1, fp);
      const hl = {
        word, fp, i1, i2,
        input: 'active',
        nodes: { f: 'idle', h1: 'idle', h2: 'idle', gate: 'idle' },
        flows: {}, buckets: {}, slots: {}, carry: null, arcs: [], victim: null, kicking: false,
      };
      const frames = [];
      const push = (f) => frames.push({ snap: this.snapshot(), hl: clone(hl), ...f });
      return { K, fp, i1, i2, hl, frames, push };
    }

    /** The frames every operation starts with: the hash, f, h1, h2. */
    hashFrames(rec, verb) {
      const { K, fp, i1, i2, hl, push } = rec;
      push({
        title: `${verb} ${w(hl.word)}`,
        text: 'One 64-bit hash: its high half becomes a short fingerprint, its low half picks the first bucket.',
        math: `h = mix64(hash_bytes("${FV.esc(hl.word)}"), seed) = ${FV.hex64split(K.h)}`,
        code: 'cuckoo_filter.hpp · hash_key()',
        hold: 1.3,
      });
      hl.nodes.f = 'active';
      hl.flows.inF = 'is-on';
      push({
        title: `Fingerprint f = ${this.fpHex(fp)}`,
        text: `Scaled into 1…${this.fpMask}, because 0 means “empty slot”.`,
        math: `f = ⌊high32(h) · ${this.fpMask} / 2<sup>32</sup>⌋ + 1 = ⌊${FV.hex32(K.hi)} · ${this.fpMask} / 2<sup>32</sup>⌋ + 1 = ${this.fpHex(fp)}`,
        code: 'cuckoo_filter.hpp · make_fingerprint()',
        hold: 1.1,
      });
      hl.nodes.f = 'done';
      hl.nodes.h1 = 'active';
      hl.flows.inH1 = 'is-on';
      hl.flows.h1B = 'is-on';
      hl.buckets[i1] = 'target';
      push({
        title: `First bucket: ${i1}`,
        math: `h₁ = ⌊low32(h) · ${this.m} / 2<sup>32</sup>⌋ = ⌊${FV.hex32(K.lo)} · ${this.m} / 2<sup>32</sup>⌋ = ${i1}`,
        code: 'cuckoo_filter.hpp · hash_key()',
        hold: 1,
      });
      hl.nodes.h1 = 'done';
      hl.nodes.gate = 'active';
      hl.nodes.h2 = 'active';
      Object.assign(hl.flows, { fGate: 'is-on', h1Gate: 'is-on', gateH2: 'is-on', h2B: 'is-on' });
      hl.buckets[i2] = 'target';
      push({
        title: i1 === i2 ? `Second bucket: ${i2} (the same one)` : `Second bucket: ${i2}`,
        text: 'Computed from h₁ and f only, so a stored fingerprint can be moved later without knowing its word.',
        math: this.altFormula(i1, fp),
        code: 'cuckoo_filter.hpp · alternate_bucket()',
        hold: 1.2,
      });
      hl.nodes.gate = 'done';
      hl.nodes.h2 = 'done';
    }

    /**
     * place_fingerprint(): put `entry` into `bucket` or its other bucket,
     * kicking fingerprints out if both are full (kick_out_until_placed()).
     * Records frames; returns true if it landed in the table, false if it
     * ended in the victim slot.
     */
    place(rec, entry, bucket) {
      const { hl, push } = rec;
      const other = this.alt(bucket, entry.fp);
      for (const target of other === bucket ? [bucket] : [bucket, other]) {
        const s = this.freeSlot(target);
        if (s >= 0) {
          this.table[target][s] = { ...entry };
          hl.slots[`${target}:${s}`] = 'fresh';
          hl.buckets[target] = 'hit';
          push({ title: `Bucket ${target} has room: ${this.fpHex(entry.fp)} is stored`, code: 'cuckoo_filter.hpp · try_insert_into_bucket()', tone: 'hit' });
          return true;
        }
        hl.buckets[target] = 'full';
        push({ title: `Bucket ${target} is full`, hold: 0.7 });
      }

      // Both buckets full: random walk, exactly like kick_out_until_placed().
      Object.keys(hl.flows).forEach((k) => (hl.flows[k] = 'is-faint'));
      hl.kicking = true;
      let carried = { ...entry };
      let cur = this.coinFlip() ? other : bucket; // start from a random one of the two buckets
      push({
        title: 'Both buckets are full: kick one out',
        text: 'Take a random slot and move the fingerprint that was there to its own other bucket. Repeat until one lands in a free slot, at most 500 times.',
        code: 'cuckoo_filter.hpp · kick_out_until_placed()',
        tone: 'warn',
      });
      for (let kick = 1; kick <= MAX_KICKS; kick++) {
        const shown = kick <= SHOWN_KICKS;
        const s = this.randomSlot();
        const evicted = this.table[cur][s];
        this.table[cur][s] = carried;
        if (shown) {
          hl.buckets = { [cur]: 'full' };
          hl.slots = { [`${cur}:${s}`]: 'evict' };
          hl.carry = { fp: evicted.fp, bucket: cur };
          push({
            title: `Kick ${kick}: ${this.fpHex(carried.fp)} takes the place of ${this.fpHex(evicted.fp)} in bucket ${cur}`,
            text: `${this.fpHex(evicted.fp)} belongs to ${w(evicted.key)} and now has to move.`,
            code: 'cuckoo_filter.hpp · swap_with_random_slot()',
            tone: 'warn',
            hold: 1,
          });
        }
        carried = evicted;
        const next = this.alt(cur, carried.fp);
        this.kicks++;
        if (shown) {
          hl.arcs.push({ from: cur, to: next, n: kick });
          hl.carry = { fp: carried.fp, bucket: next };
          hl.buckets = { [cur]: 'full', [next]: 'target' };
          hl.slots = {};
          push({
            title: `${this.fpHex(carried.fp)} moves to its other bucket: ${next}`,
            text: `Computed from the bucket and the fingerprint alone. The word ${w(carried.key)} is never needed.`,
            math: this.altFormula(cur, carried.fp, 'other', 'bucket'),
            code: 'cuckoo_filter.hpp · alternate_bucket()',
            hold: 1,
          });
        }
        const free = this.freeSlot(next);
        if (free >= 0) {
          this.table[next][free] = carried;
          if (!shown) hl.arcs = []; // the drawn arcs no longer tell the story of this long chain
          hl.slots = { [`${next}:${free}`]: 'fresh' };
          hl.buckets = { [next]: 'hit' };
          hl.carry = null;
          push({
            title: `Bucket ${next} has room: done after ${kick} kick${kick === 1 ? '' : 's'}`,
            text: shown ? '' : `Kicks ${SHOWN_KICKS + 1}–${kick} ran without being drawn one by one.`,
            code: 'cuckoo_filter.hpp · try_insert_into_bucket()',
            tone: 'hit',
          });
          return true;
        }
        cur = next;
        if (kick === SHOWN_KICKS) {
          hl.carry = null;
          hl.buckets = {};
          push({
            title: `Still no free slot after ${SHOWN_KICKS} kicks`,
            text: 'The C++ code keeps going, up to 500 kicks. The next step skips to the end of the chain.',
            code: 'cuckoo_filter.hpp · kMaxKicks = 500',
            tone: 'warn',
            hold: 1.2,
          });
        }
      }
      this.victim = { ...carried, bucket: cur };
      hl.carry = null;
      hl.arcs = [];
      hl.victim = 'evict';
      hl.buckets = {};
      hl.slots = {};
      push({
        title: `500 kicks without a free slot: ${this.fpHex(carried.fp)} goes to the spare “victim” slot`,
        text: 'Nothing is lost, but the filter is now full and refuses new words until a delete frees a slot.',
        code: 'cuckoo_filter.hpp · victim_',
        tone: 'warn',
      });
      return false;
    }

    summary(rec, title, tone = 'hit') {
      rec.hl.kicking = false;
      const n = this.count();
      const cap = this.m * this.b;
      rec.push({ title, text: `${n} of ${cap} slots used (${FV.pct(n / cap, 0)}).`, tone });
    }

    insert(word) {
      const rec = this.recorder(word);
      if (this.victim) {
        rec.hl.input = 'miss';
        rec.push({ title: 'The filter is full', text: 'The victim slot is in use, so insert refuses until a delete frees a slot.', code: 'cuckoo_filter.hpp · insert() returns false', tone: 'miss' });
        return rec.frames;
      }
      this.hashFrames(rec, 'Insert');
      this.place(rec, { fp: rec.fp, key: word }, rec.i1);
      this.keys.push(word);
      rec.hl.input = 'hit';
      this.summary(rec, `${w(word)} is in the filter`);
      return rec.frames;
    }

    /** Insert without recording frames (sample words). Returns false if full. */
    insertQuiet(word) {
      if (this.victim) return false;
      const rec = this.recorder(word);
      rec.push = () => {};
      this.place(rec, { fp: rec.fp, key: word }, rec.i1);
      this.keys.push(word);
      return true;
    }

    /** Look for f in bucket i: returns the first matching slot (C++ order) or -1, and records a frame. */
    scanBucket(rec, i) {
      const { fp, hl, push } = rec;
      const slot = this.table[i].findIndex((e) => e && e.fp === fp);
      hl.slots = {};
      this.table[i].forEach((e, s) => (hl.slots[`${i}:${s}`] = s === slot ? 'hit' : 'probe'));
      hl.buckets[i] = slot >= 0 ? 'hit' : 'miss';
      push({
        title: slot >= 0 ? `Bucket ${i} holds ${this.fpHex(fp)}` : `Bucket ${i} does not hold ${this.fpHex(fp)}`,
        math: this.table[i].map((e) => (e ? this.fpHex(e.fp) : '—')).join('  ') + `    looking for ${this.fpHex(fp)}`,
        code: 'cuckoo_filter.hpp · bucket_contains(): all 4 slots compared at once (SWAR)',
        tone: slot >= 0 ? 'hit' : 'info',
        hold: 0.9,
      });
      return slot;
    }

    /** Shared by query and delete: the first match in h1, then h2, then the victim slot (the order erase() uses). */
    locate(rec) {
      const { i1, i2, fp } = rec;
      let slot = this.scanBucket(rec, i1);
      if (slot >= 0) return { bucket: i1, slot };
      if (i2 !== i1) {
        slot = this.scanBucket(rec, i2);
        if (slot >= 0) return { bucket: i2, slot };
      }
      if (this.victim) {
        const hit = this.victim.fp === fp && (this.victim.bucket === i1 || this.victim.bucket === i2);
        rec.hl.victim = hit ? 'hit' : 'probe';
        rec.push({ title: hit ? `The victim slot holds ${this.fpHex(fp)}` : 'Not in the victim slot either', code: 'cuckoo_filter.hpp · victim_matches()', tone: hit ? 'hit' : 'info', hold: 0.8 });
        if (hit) return { bucket: 'victim' };
      }
      return null;
    }

    entryAt(found) {
      return found.bucket === 'victim' ? this.victim : this.table[found.bucket][found.slot];
    }

    query(word) {
      const rec = this.recorder(word);
      this.hashFrames(rec, 'Query');
      const found = this.locate(rec);
      if (!found) {
        rec.hl.input = 'miss';
        rec.push(
          this.has(word)
            ? { title: 'Not found: a false negative', text: `${w(word)} was inserted, but an earlier delete of a word that was never inserted removed its fingerprint.`, tone: 'miss' }
            : { title: `Not found, so ${w(word)} is definitely not in the set`, text: 'Had it been inserted, its fingerprint would be in one of its two buckets.', tone: 'miss' },
        );
        return rec.frames;
      }
      const owner = this.entryAt(found).key;
      if (this.has(word)) {
        rec.hl.input = 'hit';
        rec.push({ title: 'Found: probably in the set', text: `Correct: ${w(word)} was inserted.`, tone: 'hit' });
      } else {
        rec.hl.input = 'probe';
        rec.push({
          title: 'Found, but this is a false positive',
          text: `${w(word)} was never inserted. ${this.fpHex(rec.fp)} belongs to ${w(owner)}: same fingerprint, same two buckets.`,
          tone: 'warn',
        });
      }
      return rec.frames;
    }

    /**
     * Every entry with fingerprint fp in bucket i1 or i2 has the same pair of
     * buckets, so the filter cannot tell them apart. erase() removes the first
     * one; if that entry is labelled with another word, swap labels so the
     * word being deleted is the one that disappears from the picture.
     */
    relabel(rec, removed, word) {
      if (removed.key === word) return;
      const pool = [...this.table[rec.i1], ...this.table[rec.i2], this.victim];
      const mine = pool.find((e) => e && e.fp === rec.fp && e.key === word);
      if (mine) [mine.key, removed.key] = [removed.key, word];
    }

    remove(word) {
      const rec = this.recorder(word);
      this.hashFrames(rec, 'Delete');
      const found = this.locate(rec);
      if (!found) {
        rec.hl.input = 'miss';
        rec.push({ title: 'Not found: nothing to delete', code: 'cuckoo_filter.hpp · erase() returns false', tone: 'miss' });
        return rec.frames;
      }
      const legit = this.has(word);
      const removed = this.entryAt(found);
      if (legit) this.relabel(rec, removed, word);
      const owner = removed.key;
      if (found.bucket === 'victim') {
        this.victim = null;
        rec.hl.victim = 'gone';
      } else {
        this.table[found.bucket][found.slot] = null;
        rec.hl.slots = { [`${found.bucket}:${found.slot}`]: 'gone' };
      }
      if (legit) this.keys.splice(this.keys.indexOf(word), 1);
      rec.push(
        legit
          ? { title: `Deleted one copy of ${this.fpHex(rec.fp)}`, text: 'Only a cuckoo filter can do this: each fingerprint has its own slot, while a Bloom bit is shared.', code: 'cuckoo_filter.hpp · erase()', tone: 'hit' }
          : {
              title: `Wrong delete: ${w(owner)} is now a false negative`,
              text: `${w(word)} was never inserted, but its fingerprint matched the one stored for ${w(owner)}, so that one was removed. Only delete words you inserted.`,
              code: 'cuckoo_filter.hpp · erase(): only for words that were really inserted',
              tone: 'miss',
            },
      );
      rec.hl.slots = {};
      if (found.bucket !== 'victim' && this.victim) {
        const v = this.victim;
        this.victim = null;
        rec.hl.victim = 'probe';
        rec.push({ title: 'A slot is free again: the victim goes back into the table', code: 'cuckoo_filter.hpp · reinsert_victim()', hold: 1 });
        rec.hl.victim = null;
        this.place(rec, { fp: v.fp, key: v.key }, v.bucket);
      }
      this.summary(rec, `Deleted ${w(word)}`, legit ? 'hit' : 'miss');
      return rec.frames;
    }
  }
  FV.CuckooModel = CuckooModel;

  // ================================================================= view
  const W = 1000;
  const Y_KEY = 40;
  const Y_F = 116;
  const Y_ROW = 192;
  const Y_BUCKETS = 286;
  const X_H1 = 310;
  const X_GATE = 500;
  const X_H2 = 690;
  const SLOT_H = 36;

  class CuckooView {
    constructor(root) {
      this.root = root;
      this.svg = root.querySelector('[data-stage]');
      this.narr = root.querySelector('[data-narration]');
      this.statsEl = root.querySelector('[data-stats]');
      this.chipsEl = root.querySelector('[data-keys]');
      this.params = { buckets: 8, fpBits: 8 };
      this.player = new FV.Player(root.querySelector('[data-player]'), {
        onFrame: (f, i, n) => this.render(f, i, n),
        onReset: () => this.reset(),
      });
      this.input = FV.bindToolbar(root, {
        insert: (word) => this.player.load(this.model.insert(word)),
        query: (word) => this.player.load(this.model.query(word)),
        delete: (word) => this.player.load(this.model.remove(word)),
        sample: () => this.addSamples(),
        falsepos: () => this.findFalsePositive(),
      });
      for (const name of ['buckets', 'fpBits']) {
        FV.segmented(root.querySelector(`[data-param="${name}"]`), (v) => {
          this.params[name] = Number(v);
          this.reset();
        });
      }
      this.reset();
    }

    reset() {
      this.model = new FV.CuckooModel(this.params);
      this.build();
      this.player.load([this.restFrame('The filter is empty', 'Insert words until the buckets fill up and the kicking starts.')]);
    }

    restFrame(title, text, tone) {
      return {
        snap: this.model.snapshot(),
        hl: { word: null, input: 'idle', nodes: {}, flows: {}, buckets: {}, slots: {}, carry: null, arcs: [], victim: null },
        title,
        text,
        tone,
      };
    }

    addSamples() {
      const added = [];
      for (const word of FV.SAMPLE_WORDS) {
        if (added.length === 5) break;
        if (this.model.has(word)) continue;
        if (!this.model.insertQuiet(word)) break;
        added.push(word);
      }
      const full = this.model.victim ? ' The filter is now full.' : '';
      this.player.load([this.restFrame(added.length ? `Added ${added.map(w).join(', ')}` : 'Nothing added', 'Insert another word to watch it find a bucket.' + full)]);
    }

    findFalsePositive() {
      const word = FV.findWord((x) => this.model.contains(x), new Set(this.model.keys));
      if (!word) {
        this.player.load([this.restFrame('No false positive yet', 'Insert more words, or use 4-bit fingerprints in Settings.')]);
        return;
      }
      this.input.value = word;
      this.player.load(this.model.query(word));
    }

    build() {
      const svg = this.svg;
      svg.replaceChildren();
      const { m, b } = this.model;
      const bucketGap = m >= 16 ? 8 : m >= 8 ? 18 : 44;
      const bw = Math.min(150, (W - 40 - (m - 1) * bucketGap) / m);
      const x0 = (W - (m * bw + (m - 1) * bucketGap)) / 2;
      const bh = b * SLOT_H + (b - 1) * 5 + 10;
      this.geo = { bw, bh, yArc: Y_BUCKETS + bh + 30 };
      svg.setAttribute('viewBox', `0 0 ${W} ${this.geo.yArc + 72}`);
      this.bucketCx = (i) => x0 + i * (bw + bucketGap) + bw / 2;

      // the word's own computation, in .compute groups so it can fade during kicks
      const computeFlows = FV.svg('g', { class: 'compute' }, svg);
      this.flows = {
        inF: FV.flowPath(computeFlows),
        inH1: FV.flowPath(computeFlows),
        fGate: FV.flowPath(computeFlows),
        h1Gate: FV.flowPath(computeFlows),
        gateH2: FV.flowPath(computeFlows),
        h1B: FV.flowPath(svg),
        h2B: FV.flowPath(svg),
      };
      this.flows.inF.setAttribute('d', `M${X_GATE},${Y_KEY + 21} L${X_GATE},${Y_F - 20}`);
      this.flows.inH1.setAttribute('d', FV.curve(X_GATE - 50, Y_KEY + 18, X_H1, Y_ROW - 20));
      this.flows.fGate.setAttribute('d', `M${X_GATE},${Y_F + 20} L${X_GATE},${Y_ROW - 14}`);
      this.flows.h1Gate.setAttribute('d', `M${X_H1 + 20},${Y_ROW} L${X_GATE - 14},${Y_ROW}`);
      this.flows.gateH2.setAttribute('d', `M${X_GATE + 14},${Y_ROW} L${X_H2 - 20},${Y_ROW}`);

      // buckets
      this.bucketFrames = [];
      this.slotEls = [];
      this.bucketLabels = [];
      for (let i = 0; i < m; i++) {
        const x = x0 + i * (bw + bucketGap);
        this.bucketFrames.push(FV.svg('rect', { class: 'bucket-frame', x: x - 5, y: Y_BUCKETS - 5, width: bw + 10, height: bh, rx: 10 }, svg));
        const slots = [];
        for (let s = 0; s < b; s++) {
          const y = Y_BUCKETS + s * (SLOT_H + 5);
          const g = FV.svg('g', { class: 'cell' }, svg);
          FV.svg('rect', { x, y, width: bw, height: SLOT_H, rx: 6 }, g);
          const text = FV.svg('text', { x: x + bw / 2, y: y + SLOT_H / 2 + 5, 'text-anchor': 'middle' }, g);
          const title = FV.svg('title', {}, g);
          slots.push({ g, text, title });
        }
        this.slotEls.push(slots);
        const label = FV.svg('text', { x: x + bw / 2, y: Y_BUCKETS + bh + 12, 'text-anchor': 'middle', class: 'idx' }, svg);
        label.textContent = i;
        this.bucketLabels.push(label);
      }

      // eviction arcs + numbered badges (one pool, reused)
      this.arcEls = [];
      for (let k = 0; k < this.model.shownKicks; k++) {
        const path = FV.flowPath(svg);
        const badge = FV.svg('g', { class: 'badge', opacity: 0 }, svg);
        FV.svg('circle', { r: 10 }, badge);
        const t = FV.svg('text', { 'text-anchor': 'middle', y: 4 }, badge);
        this.arcEls.push({ path, badge, t });
      }

      // computation nodes
      const compute = FV.svg('g', { class: 'compute' }, svg);
      this.inputPill = FV.pill(compute, X_GATE, Y_KEY, 'x', 42);
      this.nodeF = FV.node(compute, X_GATE, Y_F, 'f');
      this.nodeH1 = FV.node(compute, X_H1, Y_ROW, 'h₁');
      this.nodeH2 = FV.node(compute, X_H2, Y_ROW, 'h₂');
      const gate = FV.svg('g', { class: 'gate is-idle' }, compute);
      FV.svg('circle', { cx: X_GATE, cy: Y_ROW, r: 14 }, gate);
      FV.svg('text', { x: X_GATE, y: Y_ROW + 5.5, 'text-anchor': 'middle' }, gate).textContent = '−';
      this.gate = gate;
      const val = (x, y, anchor) => FV.svg('text', { x, y, class: 't-val', 'text-anchor': anchor }, compute);
      this.valF = val(X_GATE + 32, Y_F + 5, 'start');
      this.valH1 = val(X_H1 - 32, Y_ROW + 5, 'end');
      this.valH2 = val(X_H2 + 32, Y_ROW + 5, 'start');

      // victim slot (only visible while in use or being checked)
      this.victimG = FV.svg('g', { class: 'victim', opacity: 0 }, svg);
      FV.svg('text', { x: W - 80, y: 26, 'text-anchor': 'middle', class: 'idx' }, this.victimG).textContent = 'victim slot';
      const vg = FV.svg('g', { class: 'cell' }, this.victimG);
      FV.svg('rect', { x: W - 140, y: 34, width: 120, height: SLOT_H, rx: 6 }, vg);
      const vt = FV.svg('text', { x: W - 80, y: 34 + SLOT_H / 2 + 5, 'text-anchor': 'middle' }, vg);
      this.victimEl = { g: vg, text: vt };

      this.carry = FV.svg('g', { class: 'carry', opacity: 0 }, svg);
      FV.svg('rect', { x: -30, y: -14, width: 60, height: 28, rx: 14 }, this.carry);
      this.carryText = FV.svg('text', { 'text-anchor': 'middle', y: 5 }, this.carry);
    }

    render(frame, index, count) {
      const { snap, hl } = frame;
      const model = this.model;
      const fpHex = (v) => model.fpHex(v);
      this.svg.classList.toggle('is-dimtop', Boolean(hl.kicking));

      snap.table.forEach((bucket, i) => {
        FV.setClass(this.bucketFrames[i], 'bucket-frame', hl.buckets[i]);
        this.bucketLabels[i].setAttribute('class', hl.buckets[i] ? 'idx is-on' : 'idx');
        bucket.forEach((e, s) => {
          const el = this.slotEls[i][s];
          const overlay = hl.slots[`${i}:${s}`];
          FV.setClass(el.g, 'cell', overlay || (e ? 'filled' : null));
          FV.setText(el.text, e ? fpHex(e.fp) : overlay === 'gone' ? '×' : '');
          FV.setText(el.title, `bucket ${i}, slot ${s}: ` + (e ? `${fpHex(e.fp)} ← ${e.key}` : 'empty'));
        });
      });

      const v = snap.victim;
      this.victimG.setAttribute('opacity', v || hl.victim ? 1 : 0);
      FV.setClass(this.victimEl.g, 'cell', hl.victim || (v ? 'evict' : null));
      FV.setText(this.victimEl.text, v ? fpHex(v.fp) : '');

      FV.setPill(this.inputPill, hl.word || 'word', 96, 10, 36);
      FV.setClass(this.inputPill.g, 'pill', hl.word ? hl.input : 'idle');
      FV.setClass(this.nodeF.g, 'node', hl.nodes.f || 'idle');
      FV.setClass(this.nodeH1.g, 'node', hl.nodes.h1 || 'idle');
      FV.setClass(this.nodeH2.g, 'node', hl.nodes.h2 || 'idle');
      FV.setClass(this.gate, 'gate', hl.nodes.gate || 'idle');
      const shown = (state) => state && state !== 'idle';
      FV.setText(this.valF, shown(hl.nodes.f) ? fpHex(hl.fp) : '');
      FV.setText(this.valH1, shown(hl.nodes.h1) ? String(hl.i1) : '');
      FV.setText(this.valH2, shown(hl.nodes.h2) ? String(hl.i2) : '');

      const topOf = (i) => [this.bucketCx(i), Y_BUCKETS - 8];
      for (const [name, path] of Object.entries(this.flows)) {
        let d = null;
        if (name === 'h1B' && hl.i1 != null) d = FV.curve(X_H1, Y_ROW + 20, ...topOf(hl.i1));
        if (name === 'h2B' && hl.i2 != null) d = FV.curve(X_H2, Y_ROW + 20, ...topOf(hl.i2));
        FV.setFlow(path, d, hl.flows[name]);
      }

      this.arcEls.forEach((el, k) => {
        const arc = hl.arcs[k];
        if (!arc) {
          FV.setFlow(el.path, null, null);
          el.badge.setAttribute('opacity', 0);
          return;
        }
        const xa = this.bucketCx(arc.from);
        const xb = this.bucketCx(arc.to);
        const depth = 22 + Math.abs(xb - xa) * 0.05 + (k % 2) * 10;
        const y = this.geo.yArc;
        FV.setFlow(el.path, FV.underArc(xa, xb === xa ? xa + 0.1 : xb, y, depth), 'is-kick');
        el.badge.setAttribute('transform', `translate(${((xa + xb) / 2).toFixed(1)},${(y + depth * 0.75).toFixed(1)})`);
        el.badge.setAttribute('opacity', 1);
        FV.setText(el.t, String(arc.n));
      });

      if (hl.carry) {
        const x = this.bucketCx(hl.carry.bucket);
        if (!this.carryVisible) this.carry.style.transition = 'none'; // appear in place, don't slide in
        this.carry.setAttribute('transform', `translate(${x.toFixed(1)},${Y_BUCKETS - 26})`);
        void this.carry.getBoundingClientRect();
        this.carry.style.transition = '';
        this.carry.setAttribute('opacity', 1);
        FV.setText(this.carryText, fpHex(hl.carry.fp));
      } else {
        this.carry.setAttribute('opacity', 0);
      }
      this.carryVisible = Boolean(hl.carry);

      FV.narrate(this.narr, frame, index, count);
      this.renderStats(snap);
      FV.renderChips(this.chipsEl, [...new Set(snap.keys)], (word) => {
        this.input.value = word;
        this.player.load(this.model.query(word));
      });
    }

    renderStats(snap) {
      const { m, b, f } = snap;
      const n = snap.table.reduce((c, bucket) => c + bucket.filter(Boolean).length, 0) + (snap.victim ? 1 : 0);
      const cap = m * b;
      const alpha = n / cap;
      const eps = 1 - Math.pow(1 - 1 / ((1 << f) - 1), 2 * b * alpha);
      this.statsEl.innerHTML =
        `<code>${snap.call}</code> · <b>${n}</b> of ${cap} slots used (${FV.pct(alpha, 0)}) · ` +
        `false-positive rate ε ≈ 1 − (1 − 1/(2<sup>f</sup>−1))<sup>2bα</sup> = <b>${FV.prob(eps)}</b>` +
        (snap.victim ? ' · <b>full</b>' : '');
    }
  }
  FV.CuckooView = CuckooView;
})();
