/* charts.js — small inline-SVG line chart for the benchmark showcase.
 *
 * Conventions: hairline solid grid, 2px lines, ringed markers (r = 4 with a
 * 2px surface ring), one y-axis, a legend for two or more series, sparse
 * direct labels, a hover/focus tooltip (crosshair when series share x
 * values, nearest point otherwise) and a data-table twin under every chart. */
(function () {
  'use strict';
  const FV = window.FV;

  const scale = (type, [d0, d1], [r0, r1]) => {
    if (type === 'log') {
      const l0 = Math.log10(d0);
      const l1 = Math.log10(d1);
      return (v) => r0 + ((Math.log10(v) - l0) / (l1 - l0)) * (r1 - r0);
    }
    return (v) => r0 + ((v - d0) / (d1 - d0)) * (r1 - r0);
  };

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  /**
   * Render a line chart into `root`. Returns an object with update(cfg).
   * cfg: {width, height, x:{type,domain,ticks,format,title}, y:{...},
   *       series:[{name,color,points:[{x,y,...}],area,dots}], refs:[{name,points}],
   *       vlines:[{x,label}], hover:'x'|'nearest', tooltip(ctx)->{head,rows}, table:{head,rows},
   *       directLabels:boolean}
   */
  FV.lineChart = (root, initial) => {
    root.classList.add('chart');
    const legend = el('ul', 'chart-legend');
    const svg = FV.svg('svg', { role: 'img', tabindex: 0 });
    const tooltip = el('div', 'tooltip');
    tooltip.setAttribute('role', 'status');
    const details = el('details', 'data-table');
    details.appendChild(el('summary', null, 'Show data table'));
    const tableWrap = el('div', 'table-wrap');
    details.appendChild(tableWrap);
    root.append(legend, svg, tooltip, details);

    let cfg;
    let hoverTargets = [];
    let hoverIndex = -1;
    let geometry;

    function draw(next) {
      cfg = next;
      const W = cfg.width || 640;
      const H = cfg.height || 300;
      const m = { t: 14, r: cfg.marginRight ?? 96, b: 44, l: 58, ...(cfg.margin || {}) };
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      svg.setAttribute('aria-label', cfg.label || '');
      svg.replaceChildren();
      const sx = scale(cfg.x.type, cfg.x.domain, [m.l, W - m.r]);
      const sy = scale(cfg.y.type, cfg.y.domain, [H - m.b, m.t]);
      geometry = { W, H, m, sx, sy };

      // legend (only for two or more series)
      legend.replaceChildren();
      const named = [...cfg.series, ...(cfg.refs || []).filter((r) => r.legend !== false).map((r) => ({ ...r, ref: true }))];
      if (named.length >= 2) {
        for (const s of named) {
          const li = el('li');
          const key = el('span', s.ref ? 'lk lk--ref' : 'lk');
          if (!s.ref) key.style.background = s.color;
          li.append(key, document.createTextNode(s.name));
          legend.appendChild(li);
        }
      }

      // grid + axes
      for (const t of cfg.y.ticks) {
        const y = sy(t);
        FV.svg('line', { class: 'gridline', x1: m.l, x2: W - m.r, y1: y, y2: y }, svg);
        FV.svg('text', { x: m.l - 8, y: y + 4, 'text-anchor': 'end' }, svg).textContent = cfg.y.format(t);
      }
      for (const t of cfg.x.ticks) {
        const x = sx(t);
        FV.svg('line', { class: 'gridline', x1: x, x2: x, y1: m.t, y2: H - m.b }, svg);
        FV.svg('text', { x, y: H - m.b + 18, 'text-anchor': 'middle' }, svg).textContent = cfg.x.format(t);
      }
      FV.svg('line', { class: 'axis-line', x1: m.l, x2: W - m.r, y1: H - m.b, y2: H - m.b }, svg);
      if (cfg.x.title) FV.svg('text', { class: 'axis-title', x: (m.l + W - m.r) / 2, y: H - 6, 'text-anchor': 'middle' }, svg).textContent = cfg.x.title;
      if (cfg.y.title) {
        const t = FV.svg('text', { class: 'axis-title', x: -(m.t + H - m.b) / 2, y: 14, 'text-anchor': 'middle', transform: 'rotate(-90)' }, svg);
        t.textContent = cfg.y.title;
      }

      const pathOf = (pts) => pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');

      // reference lines (theory, lower bounds) and vertical markers
      for (const r of cfg.refs || []) {
        FV.svg('path', { class: 'ref-line', d: pathOf(r.points) }, svg);
        if (r.label) {
          const last = r.points[r.points.length - 1];
          FV.svg('text', { class: 'vline-label', x: sx(last.x) + 6, y: sy(last.y) + 4 }, svg).textContent = r.label;
        }
      }
      for (const v of cfg.vlines || []) {
        const x = sx(v.x);
        FV.svg('line', { class: 'vline', x1: x, x2: x, y1: m.t, y2: H - m.b }, svg);
        if (v.label) FV.svg('text', { class: 'vline-label', x: x + (v.anchor === 'end' ? -6 : 6), y: m.t + 12 + (v.dy || 0), 'text-anchor': v.anchor || 'start' }, svg).textContent = v.label;
      }

      // series: area wash, line, dots
      for (const s of cfg.series) {
        if (s.area) {
          const base = sy(cfg.y.domain[0]);
          const d = pathOf(s.points) + ` L${sx(s.points[s.points.length - 1].x).toFixed(1)},${base} L${sx(s.points[0].x).toFixed(1)},${base} Z`;
          FV.svg('path', { class: 'area', d, fill: s.color }, svg);
        }
        FV.svg('path', { class: 'series-line', d: pathOf(s.points), stroke: s.color }, svg);
        if (s.dots !== false) for (const p of s.points) FV.svg('circle', { class: 'dot', cx: sx(p.x), cy: sy(p.y), r: 4, fill: s.color }, svg);
      }

      // direct labels at line ends, only when they do not collide
      if (cfg.directLabels !== false && cfg.series.length <= 4) {
        const ends = cfg.series.map((s) => {
          const p = s.points[s.points.length - 1];
          return { s, x: sx(p.x), y: sy(p.y) };
        });
        const sorted = ends.slice().sort((a, b) => a.y - b.y);
        const clear = sorted.every((e, i) => i === 0 || e.y - sorted[i - 1].y >= 14);
        if (clear) for (const e of ends) FV.svg('text', { class: 'direct-label', x: e.x + 9, y: e.y + 4 }, svg).textContent = e.s.short || e.s.name;
      }

      // hover layer
      const crosshair = FV.svg('line', { class: 'crosshair', y1: m.t, y2: H - m.b, opacity: 0 }, svg);
      const rings = FV.svg('g', {}, svg);
      FV.svg('rect', { class: 'hit-layer', x: m.l - 10, y: 0, width: W - m.l - m.r + 20, height: H - m.b + 10 }, svg);
      geometry.crosshair = crosshair;
      geometry.rings = rings;

      if (cfg.hover === 'x') {
        const xs = [...new Set(cfg.series.flatMap((s) => s.points.map((p) => p.x)))].sort((a, b) => a - b);
        hoverTargets = xs.map((x) => ({
          x,
          px: sx(x),
          points: cfg.series.map((s) => ({ s, p: s.points.find((p) => p.x === x) })).filter((e) => e.p),
        }));
      } else {
        hoverTargets = cfg.series.flatMap((s) => s.points.map((p) => ({ s, p, px: sx(p.x), py: sy(p.y) })));
      }
      hoverIndex = -1;

      // data table twin
      tableWrap.replaceChildren();
      if (cfg.table) tableWrap.appendChild(FV.table(cfg.table));
    }

    function show(i) {
      hoverIndex = i;
      const g = geometry;
      g.rings.replaceChildren();
      if (i < 0 || !hoverTargets[i]) {
        tooltip.classList.remove('is-on');
        tooltip.style.left = '0px';
        tooltip.style.top = '0px';
        g.crosshair.setAttribute('opacity', 0);
        return;
      }
      const t = hoverTargets[i];
      let ctx;
      if (cfg.hover === 'x') {
        g.crosshair.setAttribute('x1', t.px);
        g.crosshair.setAttribute('x2', t.px);
        g.crosshair.setAttribute('opacity', 1);
        for (const e of t.points) FV.svg('circle', { class: 'hover-ring', cx: t.px, cy: g.sy(e.p.y), r: 7, stroke: e.s.color }, g.rings);
        ctx = { x: t.x, points: t.points };
      } else {
        FV.svg('circle', { class: 'hover-ring', cx: t.px, cy: t.py, r: 7, stroke: t.s.color }, g.rings);
        ctx = { series: t.s, point: t.p };
      }
      const content = cfg.tooltip(ctx);
      tooltip.replaceChildren();
      tooltip.appendChild(el('div', 'tt-head', content.head));
      for (const row of content.rows) {
        const r = el('div', 'tt-row');
        const key = el('span', 'tt-key');
        key.style.background = row.color || 'transparent';
        r.append(key, el('span', null, row.name), el('span', 'tt-val', row.value));
        tooltip.appendChild(r);
      }
      // position next to the point, flipped near the right edge
      const box = svg.getBoundingClientRect();
      const rootBox = root.getBoundingClientRect();
      const k = box.width / g.W;
      const px = box.left - rootBox.left + t.px * k;
      const py = box.top - rootBox.top + (cfg.hover === 'x' ? g.m.t * k : t.py * k);
      tooltip.classList.add('is-on');
      const tw = tooltip.offsetWidth;
      const left = px + 14 + tw > rootBox.width ? px - 14 - tw : px + 14;
      tooltip.style.left = Math.max(0, left) + 'px';
      tooltip.style.top = Math.max(0, py - 8) + 'px';
    }

    function nearest(evt) {
      const pt = svg.createSVGPoint();
      pt.x = evt.clientX;
      pt.y = evt.clientY;
      const loc = pt.matrixTransform(svg.getScreenCTM().inverse());
      let best = -1;
      let bestD = Infinity;
      hoverTargets.forEach((t, i) => {
        const d = cfg.hover === 'x' ? Math.abs(t.px - loc.x) : Math.hypot(t.px - loc.x, t.py - loc.y);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      return cfg.hover === 'x' || bestD < 40 ? best : -1;
    }

    svg.addEventListener('pointermove', (e) => show(nearest(e)));
    svg.addEventListener('pointerleave', () => show(-1));
    svg.addEventListener('focus', () => show(Math.max(0, hoverIndex)));
    svg.addEventListener('blur', () => show(-1));
    svg.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.key === 'ArrowRight' ? 1 : -1;
      show(Math.min(hoverTargets.length - 1, Math.max(0, hoverIndex + step)));
    });

    draw(initial);
    return { update: draw };
  };

  /** Plain HTML table from {head:[...], rows:[[...]]}; cells may be strings or {html} / {text, cls}. */
  FV.table = ({ head, rows, className = 't' }) => {
    const table = el('table', className);
    const thead = el('thead');
    const tr = el('tr');
    head.forEach((h) => tr.appendChild(typeof h === 'object' ? el('th', h.cls, h.text) : el('th', null, h)));
    thead.appendChild(tr);
    const tbody = el('tbody');
    for (const row of rows) {
      const r = el('tr', row.cls || null);
      (row.cells || row).forEach((c) => {
        const td = el('td', c && c.cls ? c.cls : null);
        if (c && typeof c === 'object' && 'node' in c) td.appendChild(c.node);
        else td.textContent = c && typeof c === 'object' ? c.text : c;
        r.appendChild(td);
      });
      tbody.appendChild(r);
    }
    table.append(thead, tbody);
    return table;
  };
})();
