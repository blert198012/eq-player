// ==UserScript==
// @name         EQ Player – EQ on YouTube songs
// @description  Puts EQ Player's equalizer, bass, treble and sound mode on songs that play in YouTube's embedded player.
// @version      2.0
// @match        *://www.youtube.com/embed/*
// @match        *://www.youtube-nocookie.com/embed/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

// How it works: EQ Player sends its settings into the YouTube player on its page (postMessage), and this builds the same sound
// chain on the player's <video>. It does nothing on any other page, asks for nothing and sends nothing anywhere else. Only
// videos that stream through MediaSource (a blob: address) are touched, because browsers let a page work on their sound.
// This file is made from the app's own sound code (v3/audio.js), so both sound the same.
(() => {
  'use strict';
  const HOSTS = /^https:\/\/(eq-player\.vercel\.app|raw\.githack\.com|rawcdn\.githack\.com)$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC || window.parent === window || document.documentElement?.dataset.eqp) return;
  if (document.documentElement) document.documentElement.dataset.eqp = '1';
  const FREQS = [65, 125, 300, 750, 2000, 4000, 8000, 16000];
  const MODES = {
    chill: {name: 'Chill', icon: 'moon', sub: 'Quiet and soft, for relaxing.', push: 0, out: -7, clear: -1, soft: -3, comp: [-2, 2, 20, .002, .2], add: -7},
    airpods: {name: 'AirPods', icon: 'headphones', sub: 'Clear and full. Recommended for most music.'},
    car: {name: 'Car', icon: 'car', sub: 'Louder, so the road doesn’t drown it out.', push: 10, out: 1, clear: 1.5, soft: 0, comp: [-7, 6, 5, .003, .08], add: 6},
    rave: {name: 'Rave', icon: 'party-popper', sub: 'As loud as it gets. Go easy with AirPods in.', push: 14, out: 5, clear: 3, soft: 0, comp: [-8, 6, 8, .003, .06], add: 10},
    custom: {name: 'Custom', icon: 'sliders-vertical', sub: 'Set your own loudness.'}
  };
  // Custom goes from 1 to 100. The other modes are places on the way; above Rave it only gets louder by clipping, so it distorts.
  const LOUD = {chill: 15, airpods: 35, car: 55, rave: 75};
  const loudNow = () => Math.max(1, Math.min(100, Math.round(+S.loud) || LOUD.airpods));
  const FLAT = {push: 0, out: 0, clear: 0, soft: 0, comp: [-2, 2, 20, .002, .2], add: 0};
  const soundOf = v => v.mode === 'custom' ? custom(v.lv) : v.mode ? MODES[v.mode] : FLAT;
  function custom(lv) {
    const flat = {...FLAT, out: .4}, end = {push: 30, out: 20, clear: 6, soft: 0, comp: [-10, 6, 12, .003, .05], add: 24};
    const at = [[1, {...MODES.chill, out: -24, add: -24}], [LOUD.chill, MODES.chill], [LOUD.airpods, flat], [45, {push: 5, out: 2, clear: .8, soft: 0, comp: [-4.5, 4, 12, .002, .13], add: 3}], [LOUD.car, MODES.car], [LOUD.rave, MODES.rave], [100, end]];
    const i = Math.max(1, at.findIndex(x => lv <= x[0])), [a, p] = at[i - 1], [b, q] = at[i], k = (lv - a) / (b - a), mix = (x, y) => x + (y - x) * k;
    return {...Object.fromEntries(['push', 'out', 'clear', 'soft', 'add'].map(n => [n, mix(p[n], q[n])])), comp: p.comp.map((x, j) => mix(x, q.comp[j]))};
  }
  function chain(c, src, v) {
    const make = (type, f, q) => { const b = c.createBiquadFilter(); b.type = type; b.frequency.value = f; if (q) b.Q.value = q; return b; };
    const pre = c.createGain(), nodes = FREQS.map((f, i) => make(i === 0 ? 'lowshelf' : i === 7 ? 'highshelf' : 'peaking', f, 1.2));
    const bass = make('lowshelf', 200), treb = make('highshelf', 7000), sum = c.createGain();
    const shape = shaper(c);
    pre.gain.value = Math.pow(10, v.pre / 20); nodes.forEach((b, i) => { b.gain.value = v.g[i]; }); bass.gain.value = v.bass; treb.gain.value = v.treble;
    // A phone's speaker can't play deep bass. What it can play are the overtones, and the ear hears the deep note in them. So
    // when the bass is turned up, overtones of what's below 110 Hz are added.
    const over = c.createGain(); over.gain.value = v.over;
    const row = (...l) => l.reduce((a, b) => (a.connect(b), b));
    row(src, pre, ...nodes, bass, treb, sum);
    if (v.over || c === ctx) row(pre, make('lowpass', 110, .7), make('lowpass', 110, .7), shape(1025, x => Math.tanh(3 * x + .6) - Math.tanh(.6)), make('highpass', 130, .7), make('lowpass', 420, .7), over, sum);
    return {out: loudness(c, sum, v), mode: v.mode, pre, nodes, bass, treb, over};
  }
  const shaper = c => (n, f) => { const w = c.createWaveShaper(), y = new Float32Array(n); for (let i = 0; i < n; i++) y[i] = f(i / (n - 1) * 2 - 1); w.curve = y; return w; };
  // The end of the chain: a limiter, and the very top is rounded off softly, so a hard kick doesn't crackle. How loud it gets is the mode's.
  function loudness(c, from, v) {
    const m = MODES[v.mode], gain = x => { const g = c.createGain(); g.gain.value = x; return g; }, dB = x => Math.pow(10, x / 20), row = (...l) => l.reduce((a, b) => (a.connect(b), b));
    const make = (type, f, g, q) => { const b = c.createBiquadFilter(); b.type = type; b.frequency.value = f; b.gain.value = g || 0; if (q) b.Q.value = q; return b; };
    const comp = c.createDynamicsCompressor(), [th, knee, ratio, attack, release] = m?.comp || [-2, 2, 20, .002, .2];
    comp.threshold.value = th; comp.knee.value = knee; comp.ratio.value = ratio; comp.attack.value = attack; comp.release.value = release;
    // The rounding takes in more than full level: made smaller first, then back.
    const top = (room, k) => shaper(c)(room > 2 ? 4097 : 2049, x => { const a = Math.abs(x *= room); return a < k ? x : Math.sign(x) * (k + (1 - k) * Math.tanh((a - k) / (1 - k))); });
    if (v.mode === 'custom' || c === ctx) {                 // everything in it can be turned while it plays, so nothing is ever taken apart
      const push = gain(1), low = make('highpass', 28, 0, .7), clear = make('peaking', 3000, 0, .8), soft = make('highshelf', 6000, 0), out = gain(1), end = row(from, push, low, clear, soft, comp, out, top(16, .8));
      end.set = (v, now) => {
        const x = soundOf(v), t = c.currentTime, to = (p, v) => { if (now) p.value = v; else p.setTargetAtTime(v, t, .04); };
        to(push.gain, dB(x.push)); to(low.frequency, x.push > 0 ? 28 : 10); to(clear.gain, x.clear); to(soft.gain, x.soft); to(out.gain, dB(x.out) / 16);
        ['threshold', 'knee', 'ratio', 'attack', 'release'].forEach((n, i) => to(comp[n], x.comp[i]));
      };
      end.set(v, true); return end;
    }
    if (!m?.comp) return row(from, comp, gain(.5), top(2, .88));
    if (m.push <= 0) return row(from, make('peaking', 3000, m.clear, .8), make('highshelf', 6000, m.soft), comp, gain(.5), top(2, .88), gain(dB(m.out)));
    return row(from, gain(dB(m.push)), make('highpass', 28, 0, .7), make('peaking', 3000, m.clear, .8), comp, gain(dB(m.out) / 4), top(4, .8));      // what's below 28 Hz only takes room
  }

  let ctx = null, live = null, cfg = null, status = '', app = '', slow = 0;
  const done = new WeakSet(), nums = (a, n) => Array.isArray(a) && a.length === n && a.every(Number.isFinite);
  const report = s => { status = s; try { window.parent.postMessage({eqp: 'status', s, v: 2}, app || '*'); } catch {} };
  // Only sensible settings get through, whoever sends them.
  function read(d) {
    const v = d.v || d, lim = (x, m) => Math.max(-m, Math.min(m, +x || 0)); if (!nums(v.g, 8)) return null;
    return {g: v.g.map(x => lim(x, 24)), bass: lim(v.bass, 24), treble: lim(v.treble, 24), pre: lim(v.pre, 24), over: Math.max(0, Math.min(3, +v.over || 0)), mode: Object.hasOwn(MODES, v.mode) ? v.mode : undefined, lv: v.lv == null ? undefined : Math.max(1, Math.min(100, Math.round(+v.lv) || 35))};
  }
  function apply() {
    if (!live || !cfg) return;
    const t = ctx.currentTime, to = (p, v, k = .03) => p.setTargetAtTime(v, t, k);
    live.out.set(cfg); live.nodes.forEach((b, i) => to(b.gain, cfg.g[i]));
    to(live.bass.gain, cfg.bass); to(live.treb.gain, cfg.treble); to(live.over.gain, cfg.over); to(live.pre.gain, Math.pow(10, cfg.pre / 20), .05);
  }
  function attach() {
    if (!cfg) return;
    for (const v of document.querySelectorAll('video')) {
      const src = v.currentSrc || v.src || ''; if (!src || done.has(v)) continue;
      if (!src.startsWith('blob:')) { if (status !== 'unsupported') report('unsupported'); continue; }
      ctx ||= new AC();
      if (ctx.state !== 'running') {                         // until the browser allows it the song plays as it is
        ctx.resume().then(attach).catch(() => {}); if (++slow > 2 && !v.paused && status !== 'needtap') report('needtap'); return;
      }
      try {
        const from = ctx.createMediaElementSource(v);
        if (!live) { live = chain(ctx, from, cfg); live.out.connect(ctx.destination); } else from.connect(live.pre);
        done.add(v); apply(); report('on');
      } catch { report('unsupported'); }
    }
    if (ctx && live && ctx.state !== 'running') ctx.resume().catch(() => {});      // after a phone call, for example
  }
  window.addEventListener('message', e => {
    if (e.source !== window.parent || !e.data || e.data.eqp !== 'set' || !HOSTS.test(e.origin)) return;
    const v = read(e.data); if (!v) return;
    app = e.origin; cfg = v; apply(); attach(); report(status || 'waiting');
  });
  for (const ev of ['touchend', 'click', 'play', 'playing', 'loadeddata']) document.addEventListener(ev, attach, true);
  setInterval(attach, 700);
  report('here');                                            // so EQ Player knows it's there before a song is tapped
})();
