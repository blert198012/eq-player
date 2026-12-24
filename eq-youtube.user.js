// ==UserScript==
// @name         EQ Player – YouTube EQ
// @description  Lets the EQ Player app apply its equalizer and bass booster to songs that play in YouTube's embedded player.
// @version      1.1
// @match        *://www.youtube.com/embed/*
// @match        *://www.youtube-nocookie.com/embed/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

// How it works: EQ Player sends its slider/knob settings into the embedded YouTube player with
// postMessage. This script builds the same filter chain on the player's <video> element.
// It only touches videos streamed through MediaSource (a blob: address), whose audio the browser
// lets a page process. Anything else is left alone, so the song never goes silent.
(() => {
  'use strict';
  const FREQS = [65, 125, 300, 750, 2000, 4000, 8000, 16000];
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;

  let ctx = null, chain = null, cfg = null, status = '';
  const done = new WeakSet();

  function report(s) {
    status = s;
    try { window.parent.postMessage({eqp: 'status', s}, '*'); } catch (e) {}
  }

  function build() {
    const pre = ctx.createGain();
    const bands = FREQS.map((f, i) => {
      const b = ctx.createBiquadFilter();
      b.type = i === 0 ? 'lowshelf' : i === 7 ? 'highshelf' : 'peaking';
      b.frequency.value = f; b.Q.value = 1.2; return b;
    });
    const bass = ctx.createBiquadFilter(); bass.type = 'lowshelf'; bass.frequency.value = 200;
    const treble = ctx.createBiquadFilter(); treble.type = 'highshelf'; treble.frequency.value = 7000;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -2; comp.knee.value = 2; comp.ratio.value = 20; comp.attack.value = 0.002; comp.release.value = 0.2;
    let n = pre;
    for (const x of [...bands, bass, treble, comp]) { n.connect(x); n = x; }
    n.connect(ctx.destination);
    chain = {pre, bands, bass, treble};
  }

  function applyCfg() {
    if (!chain || !cfg) return;
    const t = ctx.currentTime;
    chain.bands.forEach((b, i) => b.gain.setTargetAtTime(+cfg.g[i] || 0, t, 0.03));
    chain.bass.gain.setTargetAtTime(+cfg.bass || 0, t, 0.03);
    chain.treble.gain.setTargetAtTime(+cfg.treble || 0, t, 0.03);
    chain.pre.gain.setTargetAtTime(Math.pow(10, (+cfg.pre || 0) / 20), t, 0.05);
  }

  function tryAttach() {
    const v = document.querySelector('video');
    if (!v) return;
    if (done.has(v)) { if (status !== 'on') report('on'); return; }
    const src = v.currentSrc || v.src || '';
    if (!src) return;
    if (!src.startsWith('blob:')) { if (status !== 'unsupported') report('unsupported'); return; }
    if (!ctx) ctx = new AC();
    if (ctx.state !== 'running') { ctx.resume().catch(() => {}); if (status !== 'needtap') report('needtap'); return; }
    if (!chain) build();
    try {
      ctx.createMediaElementSource(v).connect(chain.pre);
      done.add(v);
      applyCfg();
      report('on');
    } catch (e) { report('unsupported'); }
  }

  window.addEventListener('message', e => {
    const d = e.data;
    if (!d || d.eqp !== 'set' || !Array.isArray(d.g)) return;
    cfg = d; applyCfg(); tryAttach();
    report(status || 'waiting');
  });
  // Audio can only start after a tap inside the player; play/tap events give us that chance.
  for (const ev of ['touchend', 'click', 'play', 'playing']) {
    document.addEventListener(ev, () => {
      if (ctx && ctx.state !== 'running') ctx.resume().then(tryAttach).catch(() => {});
      else tryAttach();
    }, true);
  }
  setInterval(tryAttach, 1000);
})();
