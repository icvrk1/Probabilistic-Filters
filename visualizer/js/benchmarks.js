/* benchmarks.js — the benchmark tab, built from window.BENCH
 * (generated from results/*.csv by scripts/export_visualizer_data.py). */
(function () {
  'use strict';
  const FV = window.FV;

  const FAMILIES = ['Bloom', 'Cuckoo', 'Xor'];
  const NAMES = { Bloom: 'Bloom', Cuckoo: 'Cuckoo', Xor: 'XOR' };
  const PEEL_RAMP = ['#6fbccb', '#1e93a8', '#005a6a']; // ordinal teal ramp: 10K -> 1M words (validated)

  const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const fmtN = (n) => (n >= 1e6 ? n / 1e6 + 'M' : n >= 1e3 ? n / 1e3 + 'K' : String(n));
  const fmtPctTick = (v) => {
    const p = v * 100;
    return (p >= 1 ? p.toFixed(0) : p >= 0.1 ? p.toFixed(1) : p >= 0.01 ? p.toFixed(2) : p.toFixed(3)) + '%';
  };
  const overhead = (bpk, fpr) => bpk / Math.log2(1 / fpr);

  /** 0-based "nice" linear ticks covering [0, max]. */
  function niceTicks(max, target = 5) {
    const raw = max / target;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((s) => s * mag).find((s) => max / s <= target + 0.5);
    const ticks = [];
    for (let v = 0; v < max + step; v += step) ticks.push(Number(v.toPrecision(6)));
    return ticks;
  }
  /** Decade ticks (plus 2× and 5× when the range is short) inside [lo, hi]. */
  function logTicks(lo, hi) {
    const out = [];
    const mult = Math.log10(hi / lo) < 2.5 ? [1, 2, 5] : [1];
    for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++)
      for (const k of mult) {
        const v = k * Math.pow(10, e);
        if (v >= lo && v <= hi) out.push(v);
      }
    return out;
  }

  const TEMPLATE = `
    <div class="bench-cards" data-cards></div>

    <section class="bench-section">
      <header>
        <h3>Accuracy for the memory spent</h3>
        <p>False-positive rate against bits per word, measured with 20 million queries on 1 million words. The grey line is the theoretical minimum: log₂(1/ε) bits per word.</p>
      </header>
      <div class="card"><div data-chart="fpr"></div></div>
    </section>

    <section class="bench-section">
      <header>
        <h3>Speed as the set grows</h3>
        <p>Up to about a million words every filter fits in the CPU cache. Beyond that each memory access is slow, so fewer accesses win: Cuckoo reads 2 places, XOR 3, Bloom up to k.</p>
      </header>
      <div class="filter-row">
        <div class="seg" data-seg="metric">
          <button type="button" data-value="query_neg_ns" aria-pressed="true">Query, word not in set</button>
          <button type="button" data-value="query_pos_ns" aria-pressed="false">Query, word in set</button>
          <button type="button" data-value="build_ns_per_key" aria-pressed="false">Build</button>
        </div>
      </div>
      <div class="card"><div data-chart="speed"></div></div>
    </section>

    <section class="bench-section">
      <header>
        <h3>One design choice per filter</h3>
        <p>Each filter has one knob that decides how well it works.</p>
      </header>
      <div class="bench-grid-3">
        <div class="card">
          <p class="chart-title">Bloom: number of hash functions</p>
          <p class="chart-sub">12 bits per word. Best at k = 8 = 12 · ln 2.</p>
          <div data-chart="bloomk"></div>
        </div>
        <div class="card">
          <p class="chart-title">Cuckoo: how full the table is</p>
          <p class="chart-sub">Evictions per insert stay near 0 until about 85% full.</p>
          <div data-chart="cuckoo"></div>
        </div>
        <div class="card">
          <p class="chart-title">XOR: cells per word</p>
          <p class="chart-sub">Building almost always fails below 1.22 and succeeds at 1.23.</p>
          <div data-chart="peel"></div>
        </div>
      </div>
    </section>

    <section class="bench-section">
      <header>
        <h3>Real words</h3>
        <p data-words-intro></p>
      </header>
      <div class="card"><div class="table-wrap" data-table="words"></div><p class="note" data-words-note></p></div>
    </section>

    <details class="more">
      <summary>Compared with the authors’ own implementations</summary>
      <div class="card">
        <p class="chart-sub">Same 985,000 words and 10 million queries through FastFilter/fastfilter_cpp, efficient/cuckoofilter and FastFilter/xor_singleheader. Matching memory and false-positive rates confirm the implementations are correct.</p>
        <div class="table-wrap" data-table="reference"></div>
      </div>
    </details>

    <p class="note" data-source></p>`;

  FV.mountBenchmarks = (root) => {
    const B = window.BENCH;
    if (!B) {
      root.innerHTML = '<div class="card">Benchmark data is missing. Run <span class="mono">python3 scripts/export_visualizer_data.py</span> and reload.</div>';
      return;
    }
    const C = { Bloom: cssVar('--c-bloom'), Cuckoo: cssVar('--c-cuckoo'), Xor: cssVar('--c-xor') };
    root.innerHTML = TEMPLATE;
    const $ = (sel) => root.querySelector(sel);

    // ---------------------------------------------------------- summary cards
    const at1M = (name) => B.speed_vs_n.find((r) => r.filter === name && r.n === 1000000);
    const cardDefs = [
      { fam: 'Bloom', cfg: 'Bloom10', title: 'Bloom filter', blurb: 'Simplest and fastest to build. Cannot delete.', facts: [['insert', true], ['delete', false]] },
      { fam: 'Cuckoo', cfg: 'Cuckoo12', title: 'Cuckoo filter', blurb: 'Fast queries and real deletes. Inserts slow down near full.', facts: [['insert', true], ['delete', true]] },
      { fam: 'Xor', cfg: 'Xor8', title: 'XOR filter', blurb: 'Smallest and fastest to query, but built once and never changed.', facts: [['insert', false], ['delete', false]] },
    ];
    const cards = $('[data-cards]');
    for (const d of cardDefs) {
      const r = at1M(d.cfg);
      const card = document.createElement('article');
      card.className = 'card family-card';
      card.innerHTML = `
        <div class="name"><span class="key" style="background:${C[d.fam]}"></span>${d.title}</div>
        <div class="figure">${overhead(r.bits_per_key, r.fpr).toFixed(2)}× <small>the minimum memory</small></div>
        <p>${d.blurb}</p>
        <div class="facts">${d.facts.map(([f, ok]) => `<span class="fact fact--${ok ? 'yes' : 'no'}">${f}</span>`).join('')}</div>
        <p class="note">${d.cfg}: ${r.bits_per_key.toFixed(1)} bits per word, ${FV.prob(r.fpr)} false positives, ${r.query_neg_ns.toFixed(1)} ns per query.</p>`;
      cards.appendChild(card);
    }

    // ----------------------------------------------- FPR vs bits per word
    const fprRows = B.fpr_vs_bits.slice().sort((a, b) => a.bits_per_key - b.bits_per_key);
    const lowerBound = [];
    for (let b = 0; b <= 17.6; b += 0.2) lowerBound.push({ x: b, y: Math.pow(2, -b) });
    FV.lineChart($('[data-chart="fpr"]'), {
      label: 'False-positive rate versus bits per word for Bloom, Cuckoo and XOR filters, with the lower bound',
      width: 1240, height: 420, marginRight: 30, margin: { l: 84 },
      x: { type: 'linear', domain: [0, 25], ticks: [0, 4, 8, 12, 16, 20, 24], format: String, title: 'bits per word' },
      y: { type: 'log', domain: [5e-6, 1], ticks: [1, 0.1, 0.01, 1e-3, 1e-4, 1e-5], format: fmtPctTick, title: 'false positives (lower is better)' },
      series: FAMILIES.map((f) => ({ name: NAMES[f], color: C[f], points: fprRows.filter((r) => r.family === f).map((r) => ({ x: r.bits_per_key, y: r.fpr, r })) })),
      refs: [{ name: 'theoretical minimum', points: lowerBound }],
      hover: 'nearest',
      directLabels: false,
      tooltip: ({ series, point }) => ({
        head: point.r.filter,
        rows: [
          { color: series.color, name: 'false positives', value: FV.prob(point.r.fpr) },
          { name: 'bits per word', value: point.r.bits_per_key.toFixed(2) },
          { name: 'vs. minimum', value: overhead(point.r.bits_per_key, point.r.fpr).toFixed(2) + '×' },
        ],
      }),
      table: {
        head: ['Filter', 'Bits per word', 'Measured FPR', 'Theoretical FPR'],
        rows: fprRows.map((r) => [r.filter, r.bits_per_key.toFixed(2), FV.prob(r.fpr), FV.prob(r.fpr_theory)]),
      },
    });

    // ------------------------------------------------------ speed vs n
    const configs = ['Bloom10', 'Cuckoo12', 'Xor8'];
    const metricAxis = { query_neg_ns: 'ns per query', query_pos_ns: 'ns per query', build_ns_per_key: 'ns per word to build' };
    const speedCfg = (metric) => {
      const series = configs.map((name) => {
        const rows = B.speed_vs_n.filter((r) => r.filter === name).sort((a, b) => a.n - b.n);
        return { name: `${NAMES[rows[0].family]} (${name}, ${rows[0].bits_per_key.toFixed(1)} bits per word)`, short: NAMES[rows[0].family], color: C[rows[0].family], points: rows.map((r) => ({ x: r.n, y: r[metric] })) };
      });
      const ticks = niceTicks(Math.max(...series.flatMap((s) => s.points.map((p) => p.y))));
      const sizes = [...new Set(B.speed_vs_n.map((r) => r.n))].sort((a, b) => a - b);
      return {
        label: 'Time versus number of words',
        width: 1240, height: 400, marginRight: 80, margin: { l: 84 },
        x: { type: 'log', domain: [7000, 42e6], ticks: [1e4, 1e5, 1e6, 1e7, 3e7], format: fmtN, title: 'words in the set' },
        y: { type: 'linear', domain: [0, ticks[ticks.length - 1]], ticks, format: String, title: metricAxis[metric] },
        series,
        hover: 'x',
        tooltip: ({ x, points }) => ({
          head: `${x.toLocaleString('en-US')} words`,
          rows: points.map(({ s, p }) => ({ color: s.color, name: s.short, value: p.y.toFixed(1) + ' ns' })),
        }),
        table: {
          head: ['Words', ...series.map((s) => s.short + ' (ns)')],
          rows: sizes.map((n) => [n.toLocaleString('en-US'), ...series.map((s) => (s.points.find((p) => p.x === n)?.y ?? NaN).toFixed(1))]),
        },
      };
    };
    const speedChart = FV.lineChart($('[data-chart="speed"]'), speedCfg('query_neg_ns'));
    FV.segmented($('[data-seg="metric"]'), (v) => speedChart.update(speedCfg(v)));

    // ------------------------------------------- one knob per filter
    const small = { width: 420, height: 300, marginRight: 16, margin: { l: 66 } };
    const bloomRows = B.bloom_k.filter((r) => r.bits_per_key === 12).sort((a, b) => a.k - b.k);
    const lo = Math.min(...bloomRows.map((r) => r.fpr)) * 0.7;
    const hi = Math.max(...bloomRows.map((r) => r.fpr)) * 1.4;
    FV.lineChart($('[data-chart="bloomk"]'), {
      ...small,
      label: 'Bloom filter false-positive rate versus number of hash functions at 12 bits per word',
      x: { type: 'linear', domain: [0.5, 16.5], ticks: [1, 4, 8, 12, 16], format: String, title: 'hash functions k' },
      y: { type: 'log', domain: [lo, hi], ticks: logTicks(lo, hi), format: fmtPctTick, title: 'false positives' },
      series: [{ name: 'Bloom, 12 bits per word', color: C.Bloom, points: bloomRows.map((r) => ({ x: r.k, y: r.fpr, r })) }],
      vlines: [{ x: 8, label: 'k = 8' }],
      hover: 'x',
      directLabels: false,
      tooltip: ({ x, points }) => ({ head: `k = ${x}`, rows: [{ color: C.Bloom, name: 'false positives', value: FV.prob(points[0].p.y) }] }),
      table: { head: ['k', 'Measured FPR', 'Theoretical FPR'], rows: bloomRows.map((r) => [r.k, FV.prob(r.fpr), FV.prob(r.fpr_theory)]) },
    });

    const full = B.log.cuckoo_full_load_pct;
    FV.lineChart($('[data-chart="cuckoo"]'), {
      ...small,
      label: 'Cuckoo filter evictions per insert versus how full the table is',
      x: { type: 'linear', domain: [0, 100], ticks: [0, 25, 50, 75, 100], format: (v) => v + '%', title: 'table full' },
      y: { type: 'linear', domain: [0, 60], ticks: [0, 20, 40, 60], format: String, title: 'kicks per insert' },
      series: [{ name: 'kicks per insert', color: C.Cuckoo, area: true, dots: false, points: B.cuckoo_load.map((r) => ({ x: r.load_pct, y: r.kicks_per_insert, r })) }],
      vlines: full ? [{ x: full, label: `full at ${full.toFixed(0)}%`, anchor: 'end' }] : [],
      hover: 'x',
      directLabels: false,
      tooltip: ({ x, points }) => ({ head: `${x}% full`, rows: [{ color: C.Cuckoo, name: 'kicks per insert', value: points[0].p.y.toFixed(2) }] }),
      table: { head: ['Full', 'Kicks per insert', 'ns per insert'], rows: B.cuckoo_load.map((r) => [r.load_pct + '%', r.kicks_per_insert.toFixed(3), r.ns_per_insert.toFixed(1)]) },
    });

    const peelSizes = [...new Set(B.xor_peeling.map((r) => r.n))].sort((a, b) => a - b);
    const peelSeries = peelSizes.map((n, i) => ({
      name: `${fmtN(n)} words`,
      color: PEEL_RAMP[i % PEEL_RAMP.length],
      points: B.xor_peeling.filter((r) => r.n === n).sort((a, b) => a.capacity_factor - b.capacity_factor).map((r) => ({ x: r.capacity_factor, y: r.success_rate })),
    }));
    FV.lineChart($('[data-chart="peel"]'), {
      ...small,
      label: 'Share of XOR filter builds that succeed versus cells per word',
      x: { type: 'linear', domain: [1.1, 1.3], ticks: [1.1, 1.2, 1.3], format: (v) => v.toFixed(1), title: 'cells per word' },
      y: { type: 'linear', domain: [0, 1], ticks: [0, 0.5, 1], format: (v) => Math.round(v * 100) + '%', title: 'builds that succeed' },
      series: peelSeries,
      vlines: [{ x: 1.23, label: '1.23', dy: 90 }],
      hover: 'x',
      directLabels: false,
      tooltip: ({ x, points }) => ({ head: `${x.toFixed(2)} cells per word`, rows: points.map(({ s, p }) => ({ color: s.color, name: s.name, value: Math.round(p.y * 100) + '%' })) }),
      table: { head: ['Cells per word', ...peelSeries.map((s) => s.name)], rows: peelSeries[0].points.map((p, i) => [p.x.toFixed(2), ...peelSeries.map((s) => Math.round(s.points[i].y * 100) + '%')]) },
    });

    // ------------------------------------------------ real words
    const demo = B.demo || {};
    const words = B.words;
    $('[data-words-intro]').textContent =
      `${words[0].set_size.toLocaleString('en-US')} English words go into each filter; ${words[0].queries.toLocaleString('en-US')} other words are queried. ` +
      'Not a single inserted word was missed. These are the words that came back as false positives.';
    const famOf = (name) => FAMILIES.find((f) => name.startsWith(f));
    const famCell = (name, label = name) => {
      const span = document.createElement('span');
      span.className = 'fam';
      const key = document.createElement('i');
      key.style.background = C[famOf(name)];
      span.append(key, document.createTextNode(label));
      return { node: span };
    };
    const rows = words.map((r) => [
      famCell(r.filter),
      Math.round(r.bytes / 1024).toLocaleString('en-US') + ' KB',
      `${r.false_positives.toLocaleString('en-US')} (${FV.prob(r.fpr)})`,
      { text: (demo.examples?.[r.filter] || []).slice(0, 3).join(', '), cls: 'text' },
    ]);
    if (demo.unordered_set_kb) rows.unshift({ cls: 'is-sub', cells: ['Exact hash set', Math.round(demo.unordered_set_kb).toLocaleString('en-US') + ' KB', '0', { text: 'stores every word', cls: 'text' }] });
    $('[data-table="words"]').appendChild(FV.table({ head: ['Structure', 'Memory', 'False positives', { text: 'Examples', cls: 'text' }], rows }));
    if (demo.unordered_set_kb) {
      const smallest = Math.min(...words.map((r) => r.bytes)) / 1024;
      const largest = Math.max(...words.map((r) => r.bytes)) / 1024;
      $('[data-words-note]').textContent = `The filters use ${Math.round(demo.unordered_set_kb / largest)}–${Math.round(demo.unordered_set_kb / smallest)} times less memory than an exact std::unordered_set.`;
    }

    // ------------------------------------------------ reference table
    $('[data-table="reference"]').appendChild(
      FV.table({
        head: ['Filter', 'Code', 'Bits per word', 'False positives', 'Query (not in set)', 'Build'],
        rows: B.reference.map((r) => ({
          cls: r.impl === 'nasa' ? '' : 'is-sub',
          cells: [
            famCell(r.pair === 'BinaryFuse8' ? 'Xor' : r.pair, r.pair),
            r.impl === 'nasa' ? 'ours' : 'authors',
            r.bits_per_key.toFixed(2),
            FV.prob(r.fpr),
            r.query_neg_ns.toFixed(1) + ' ns',
            r.build_ns_per_key.toFixed(1) + ' ns',
          ],
        })),
      }),
    );

    $('[data-source]').innerHTML =
      `Measured on ${FV.esc(B.source.replace(/^results\/ \(|\)$/g, ''))}. After a new benchmark run, refresh this data with <span class="mono">python3 scripts/export_visualizer_data.py</span>.`;
  };
})();
