// ==UserScript==
// @name         EQ Player – EQ on YouTube songs
// @description  Puts EQ Player's equalizer, bass, treble and sound mode on songs that play in YouTube's embedded player.
// @version      3.0
// @match        *://www.youtube.com/embed/*
// @match        *://www.youtube-nocookie.com/embed/*
// @run-at       document-start
// @grant        none
// @downloadURL  https://eq-player.vercel.app/eq-youtube.user.js
// @updateURL    https://eq-player.vercel.app/eq-youtube.user.js
// ==/UserScript==

// How it works: EQ Player opens a small hidden YouTube frame and asks this script for a song's sound. The script asks YouTube
// for it and hands it to the app on the same page, which puts the EQ on it and plays it, also when the phone is locked.
// If YouTube doesn't give the sound out, the song plays in YouTube's own player, and this builds the same sound chain on that
// player's <video> (only when it streams through MediaSource, a blob: address, because browsers let a page work on that sound).
// It answers EQ Player only, does nothing on any other page and sends nothing anywhere else.
// This file is made from the app's own sound code (v3/audio.js), so both sound the same.
(() => {
  'use strict';
  const APP = 'https://eq-player.vercel.app';                // the only page this listens and talks to (anywhere else the browser drops what it says)
  const AC = window.AudioContext || window.webkitAudioContext;
  if (window.parent === window) return;
  if (/[?&]eqp=1\b/.test(location.search)) return helper();
  if (!AC || document.documentElement?.dataset.eqp) return;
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
    // when the bass is turned up, overtones of what's below 110 Hz could be added. Off (over: 0): on headphones it was the biggest dirt in the sound.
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

  let ctx = null, live = null, cfg = null, status = '', slow = 0;
  const done = new WeakSet(), nums = (a, n) => Array.isArray(a) && a.length === n && a.every(Number.isFinite);
  const report = s => { status = s; try { window.parent.postMessage({eqp: 'status', s, v: 2}, APP); } catch {} };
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
    if (e.source !== window.parent || !e.data || e.data.eqp !== 'set' || e.origin !== APP) return;
    const v = read(e.data); if (!v) return;
    cfg = v; apply(); attach(); report(status || 'waiting'); watch();
  });
  for (const ev of ['touchend', 'click', 'play', 'playing', 'loadeddata']) document.addEventListener(ev, attach, true);
  // Looks every 0.7 s for a song to take over, but only once EQ Player has sent its settings: before that there's nothing to do.
  let poll = 0; const watch = () => { if (!poll) poll = setInterval(attach, 700); };
  report('here');                                            // so EQ Player knows it's there before a song is tapped

  /* The hidden frame: gives EQ Player the sound of a song.
     asked: {eqp: 'ask', n, id}  a song: how long, its head, and where its pieces are      {eqp: 'ask', n, id, from, to}  one piece */
  function helper() {
    if (window.__eqpHelp) return; window.__eqpHelp = true;
    try { window.stop(); } catch {}                          // the player itself isn't needed here
    const YT = location.origin, songs = new Map(); let visitor = null, good = 0;
    const say = (m, move) => window.parent.postMessage({eqp: 'help', v: 3, ...m}, APP, move || []);
    const plain = {credentials: 'omit', referrerPolicy: 'strict-origin-when-cross-origin'}, late = s => ({signal: AbortSignal.timeout(s * 1000)});
    // The kinds of player YouTube gives plain sound to, the same as in the iPhone app.
    const KINDS = [
      [101, {clientName: 'VISIONOS', clientVersion: '1.02', deviceMake: 'Apple', deviceModel: 'RealityDevice17,1', osName: 'visionOS', osVersion: '26.5.23O471'}],
      [28, {clientName: 'ANDROID_VR', clientVersion: '1.65.10', deviceMake: 'Oculus', deviceModel: 'Quest 3', androidSdkVersion: 32, osName: 'Android', osVersion: '12L'}],
      [5, {clientName: 'IOS', clientVersion: '21.26.4', deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.3.2.22D82'}]
    ];
    const u32 = (b, o) => (b[o] << 24 | b[o + 1] << 16 | b[o + 2] << 8 | b[o + 3]) >>> 0;
    const load = async (url, a, b) => {
      const r = await fetch(url + '&range=' + a + '-' + b, {...plain, ...late(20)});
      if (!r.ok) throw new Error('sound ' + r.status);
      const x = await r.arrayBuffer(); if (x.byteLength !== b - a + 1) throw new Error('sound cut off'); return x;
    };
    // The list of pieces at the front of the file ("sidx"): how many bytes and how many seconds each one is.
    function list(b, o, next) {
      if (String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]) !== 'sidx') throw new Error('no list of pieces');
      const wide = b[o + 8] ? 8 : 4, scale = u32(b, o + 16); let p = o + 20 + wide, at = next + u32(b, p + wide - 4); p += wide + 2;
      const cuts = [], secs = []; let n = b[p] << 8 | b[p + 1]; p += 2;
      for (; n--; p += 12) { if (b[p] >> 7) throw new Error('nested list'); const size = u32(b, p) & 0x7fffffff; cuts.push([at, at + size - 1]); secs.push(u32(b, p + 4) / scale); at += size; }
      if (!cuts.length || !secs.every(x => x > 0)) throw new Error('empty list'); return {cuts, secs};
    }
    async function ask([num, kind], id) {
      if (visitor === null) visitor = await fetch(YT + '/sw.js_data', {...plain, ...late(5)}).then(r => r.text()).then(t => JSON.parse(t.replace(/^\)\]\}'/, ''))[0][2][0][0][13]).then(v => typeof v === 'string' ? v : '').catch(() => '');
      const r = await fetch(YT + '/youtubei/v1/player?prettyPrint=false', {...plain, ...late(12), method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-YouTube-Client-Name': String(num), 'X-YouTube-Client-Version': kind.clientVersion, ...(visitor ? {'X-Goog-Visitor-Id': visitor} : {})},
        body: JSON.stringify({context: {client: {hl: 'en', gl: 'US', ...kind, ...(visitor ? {visitorData: visitor} : {})}}, videoId: id, playbackContext: {contentPlaybackContext: {html5Preference: 'HTML5_PREF_WANTS'}}, contentCheckOk: true, racyCheckOk: true})});
      if (!r.ok) throw new Error('asked ' + r.status);
      const j = await r.json(), ps = j.playabilityStatus || {}; if (ps.status !== 'OK') throw new Error((ps.status || 'no answer') + ' ' + (ps.reason || ''));
      // The original language and the untouched volume first, then quality.
      const odd = f => (f.audioTrack && !f.audioTrack.audioIsDefault ? 2 : 0) + (f.isDrc ? 1 : 0);
      const f = (j.streamingData?.adaptiveFormats || []).filter(f => f.url && f.initRange && f.indexRange && /^audio\/mp4.*mp4a/.test(f.mimeType || '')).sort((a, b) => odd(a) - odd(b) || b.bitrate - a.bitrate)[0];
      if (!f) throw new Error('no plain sound');
      const end = +f.indexRange.end, b = new Uint8Array(await load(f.url, 0, end));
      return {url: f.url, on: Date.now(), size: +f.contentLength || 0, init: b.slice(0, +f.initRange.end + 1).buffer, ...list(b, +f.indexRange.start, end + 1)};
    }
    function song(id) {
      const old = songs.get(id); if (old && !(Date.now() - old.on > 36e5)) return old.p;
      const e = {on: Date.now()}; songs.set(id, e); if (songs.size > 60) songs.delete(songs.keys().next().value);
      return e.p = (async () => {
        const errs = [];
        for (const k of [good, 0, 1, 2].filter((x, i, a) => a.indexOf(x) === i)) try { const s = await ask(KINDS[k], id); good = k; return s; } catch (x) { errs.push(KINDS[k][1].clientName + ': ' + (x?.message || x)); }
        songs.delete(id); throw new Error(errs.join('; '));
      })();
    }
    async function answer(d) {
      if (d.from == null) { const s = await song(d.id); return {init: s.init, cuts: s.cuts, secs: s.secs}; }
      const from = +d.from, to = +d.to; if (!(from >= 0 && to >= from && to - from < 2e7)) throw new Error('bad piece');
      let s = await song(d.id);
      try { return {part: await load(s.url, from, to)}; }
      catch (x) {                                            // the address ran out: a new one for the same file
        if (!/^sound 4/.test(x.message)) throw x;
        const size = s.size; songs.delete(d.id); s = await song(d.id); if (s.size !== size) throw new Error('another file'); return {part: await load(s.url, from, to)};
      }
    }
    window.addEventListener('message', e => {
      const d = e.data; if (e.source !== window.parent || !d || d.eqp !== 'ask' || e.origin !== APP || !/^[\w-]{6,20}$/.test(d.id || '')) return;
      answer(d).then(a => say({n: d.n, ...a}, a.part ? [a.part] : []), x => say({n: d.n, err: String(x?.message || x).slice(0, 300)}));
    });
    say({here: 1});
  }
})();
