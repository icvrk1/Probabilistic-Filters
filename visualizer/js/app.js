/* app.js — tab routing (#bloom, #cuckoo, #xor, #benchmarks) and presenter
 * keyboard shortcuts:  → next step,  ← previous step,  space play/pause
 * (space only when no button or field has focus, so buttons keep working). */
(function () {
  'use strict';
  const FV = window.FV;
  const TABS = ['bloom', 'cuckoo', 'xor', 'benchmarks'];
  const views = {};
  let current = null;

  function show(name) {
    if (!TABS.includes(name)) name = 'bloom';
    if (name === current) return;
    current = name;
    document.querySelectorAll('[data-view]').forEach((v) => (v.hidden = v.dataset.view !== name));
    document.querySelectorAll('[data-tab]').forEach((a) => a.setAttribute('aria-selected', String(a.dataset.tab === name)));
    // only the visible view keeps auto-playing
    for (const [key, view] of Object.entries(views)) {
      if (key === name) view.player.schedule();
      else view.player.pauseTimer();
    }
  }

  function init() {
    views.bloom = new FV.BloomView(document.querySelector('[data-view="bloom"]'));
    views.cuckoo = new FV.CuckooView(document.querySelector('[data-view="cuckoo"]'));
    views.xor = new FV.XorView(document.querySelector('[data-view="xor"]'));
    FV.mountBenchmarks(document.querySelector('[data-bench]'));
    // Open on a working state (Reset gives an empty filter): a few sample keys in
    // Bloom and Cuckoo, and the XOR sample set already built.
    views.bloom.addSamples();
    views.cuckoo.addSamples();
    views.xor.loadSample();
    views.xor.player.finish();

    show(location.hash.slice(1));
    window.addEventListener('hashchange', () => show(location.hash.slice(1)));

    document.addEventListener('keydown', (e) => {
      const view = views[current];
      if (!view || e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target;
      const typing = t.matches('input, textarea, select, [contenteditable="true"]');
      const control = t.matches('button, a, summary, svg[tabindex]');
      if (e.key === 'ArrowRight' && !typing) {
        e.preventDefault();
        view.player.next();
      } else if (e.key === 'ArrowLeft' && !typing) {
        e.preventDefault();
        view.player.prev();
      } else if (e.key === ' ' && !typing && !control) {
        e.preventDefault();
        view.player.toggle();
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
