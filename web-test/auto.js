// Plays songs by itself after one tap, and reports what happened (web-test/serve.js).
(() => {
  const E = window.__E, T0 = Date.now(), wait = ms => new Promise(r => setTimeout(r, ms));
  const say = m => fetch('/log', {method: 'POST', body: ((Date.now() - T0) / 1000).toFixed(1) + ' ' + m}).catch(() => {});
  const ok = (c, m) => { say((c ? 'ok   ' : 'FAIL ') + m); return c; };
  const until = async (x, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (E(x)) return Date.now() - t; await wait(50); } return -1; };
  const run = x => E('(async () => { ' + x + ' })()');
  addEventListener('error', e => say('ERROR ' + e.message)); addEventListener('unhandledrejection', e => say('PROMISE ' + (e.reason?.message || e.reason)));
  document.addEventListener('visibilitychange', () => say(document.hidden ? '--- the page is hidden' : '--- the page is shown'));
  const b = document.createElement('button'); b.textContent = 'WAIT'; b.style = 'position:fixed;left:10%;right:10%;top:30%;height:40%;z-index:9999;font-size:40px;background:#fff;color:#000';
  document.body.append(b);
  const step = t => { b.textContent = t; say('STEP ' + t); };
  const state = () => E('JSON.stringify({song: idx, at: +hpTime().toFixed(1), plays: HP.on && !HP.cur.paused, with: HP.cur === fx ? "live" : HP.cur === raw ? "A" : "B", ready: READY ? READY.key || "part" : ""})');
  const place = () => E('hpTime()') - performance.now() / 1000;
  let songs, ticks = 0;
  (async () => {
    await until('FULL', 15000); say(navigator.userAgent + ' standalone=' + navigator.standalone + ' ' + innerWidth + 'x' + innerHeight);
    for (let i = 0; i < 4 && !songs?.length; i++) try { songs = (await run(`return (await svc('search', {src: 'sc', q: 'phonk'})).filter(t => t.full && t.dur > 90 && t.dur < 220).map(tidy).slice(0, 4)`)); } catch (e) { say('search: ' + e.message); await wait(3000); }
    window.__s = songs; if (!ok(songs?.length === 4, 'songs: ' + (songs || []).map(t => t.title.slice(0, 20) + ' ' + t.dur).join(' | '))) return; step('START');
  })();
  // YouTube's own player and SoundCloud songs in turn, as from the Home Screen (AUTO=yt).
  const youTube = async () => {
    const V = [{key: 'ydQw4w9WgXcQ', yt: 'dQw4w9WgXcQ', title: 'Never Gonna Give You Up', artist: 'Rick Astley', dur: 213}, {key: 'yYQHsXMglC9A', yt: 'YQHsXMglC9A', title: 'Hello', artist: 'Adele', dur: 367}];
    window.__s = [V[0], songs[0], V[1], songs[1]]; for (const v of V) E(`noSound.set('${v.key}', Date.now())`);
    const yts = () => E('mode + " state " + (ytReady ? yt.getPlayerState() : "not ready") + " at " + (ytReady && yt.getCurrentTime ? (yt.getCurrentTime() || 0).toFixed(1) : "-")');
    E(`startQueue(__s, 0, {from: 'Test', name: 'Test'})`); setInterval(() => say('     ' + E('idx') + ' ' + yts() + ' host ' + E('HP.on && !HP.cur.paused')), 3000);
    const plays = async (i, what) => {
      const n = await until(`idx === ${i} && mode === "yt" && ytReady && yt.getPlayerState() === 1 && yt.getCurrentTime() > .3`, 25000); if (!ok(n >= 0, `${what}: YouTube plays after ${n} ms, ${yts()}`)) return;
      const x = E('yt.getCurrentTime()'); await wait(5000); ok(E('yt.getCurrentTime()') - x > 3.5, `${what}: and goes on, ${(E('yt.getCurrentTime()') - x).toFixed(1)} s in 5 s`); ok(!E('HP.on && !HP.cur.paused'), `${what}: nothing else sounds`);
    };
    const sound = async (i, what) => { const n = await until(`idx === ${i} && mode === "host" && HP.w && !HP.cur.paused && HP.cur.currentTime > .1`, 30000); ok(n >= 0, `${what}: SoundCloud plays after ${n} ms`); await wait(2500); ok(E('!ytReady || yt.getPlayerState() !== 1'), `${what}: YouTube is quiet`); };
    try {
      await plays(0, 'first song'); E('P.next()'); await sound(1, 'next'); E('P.next()'); await plays(2, 'next again');
      step('HOME'); await until('document.hidden', 60000); await wait(8000); say('     away from the app: ' + yts()); step('BACK'); await until('!document.hidden', 60000); await wait(3000); say('     back again: ' + yts());
      if (E('ytReady && yt.getPlayerState() !== 1')) { E('P.play()'); await wait(3000); } ok(E('ytReady && yt.getPlayerState() === 1'), 'back in the app, it plays on: ' + yts());
      E('yt.seekTo(yt.getDuration() - 4, true)'); await sound(3, 'the video ended');
    } catch (e) { say('FAIL CRASH ' + e.message + ' ' + (e.stack || '').slice(0, 300)); }
    step('DONE');
  };
  b.onclick = async () => {
    if (b.textContent !== 'START') return; step('RUNNING');
    if (window.__ytTest) return youTube();
    window.__say = say;           // how long the first few steps take
    E(`(() => { const on = {}, timed = (n, f) => (...a) => { const s = performance.now(), i = on[n] = (on[n] || 0) + 1, r = f(...a); r.then(() => { if (i < 4) __say('     ' + n + ' ' + i + ' took ' + (performance.now() - s).toFixed(0) + ' ms'); }, () => {}); return r; }; openSong = timed('openSong', openSong); finish = timed('finish', finish);
      const net = (n, f, name) => (...a) => { const s = performance.now(), r = f(...a), t = x => () => { if (mode !== 'host' || !HP.w) __say('     ' + n + ' ' + name(a) + x + (performance.now() - s).toFixed(0) + ' ms'); }; r.then(t(' took '), t(' failed after ')); return r; };
      svc = net('asking for', svc, a => a[0] + ' ' + (a[1]?.src || '')); pull = net('a piece from', pull, a => new URL(a[0]).hostname.slice(0, 20));
      const bad = hpFailed; hpFailed = (t, e, at) => { __say('     no sound for “' + t.title.slice(0, 20) + '”: ' + (e?.message || e)); return bad(t, e, at); }; })()`);
    E(`for (const [n, a] of [['live', fx], ['A', raw], ['B', raw2]]) for (const e of ['error', 'emptied', 'stalled']) a.addEventListener(e, () => { if (a === HP.cur && a.dataset.url) __say('     sound ' + n + ': ' + e + ' ' + (a.error?.message || '') + ' at ' + hpTime().toFixed(1)); })`);
    E(`startQueue(__s, 0, {from: 'Test', name: 'Test'})`);
    setInterval(() => { if (++ticks % 3 === 0) say('     ' + state()); }, 1000);
    try {
      const a = await until('mode === "host" && HP.w && !HP.cur.paused && HP.cur.currentTime > .1', 30000); if (!ok(a >= 0, `sound after ${a} ms`) && await until('mode === "host" && HP.w', 30000) < 0) throw new Error('no song starts');
      const w = await until('HP.w && HP.w.to === HP.s.n && !HP.wait', 40000); ok(w >= 0, `the whole song is finished ${w} ms later (${E('HP.w.len.toFixed(3) + " of " + HP.s.total.toFixed(3)')} s)`);
      const r = await until('READY && READY.key', 60000); ok(r >= 0, `the next song is ready ${r} ms later`);
      const j = await run(`const s = HP.s, rd = async w => new Int16Array(await (await fetch(w.url)).arrayBuffer()).subarray(22, 22 + Math.round(w.len * RATE) * 2), no = () => false, W = await finish(s, 0, 8, no), B = await finish(s, 4, 8, no), A = await finish(s, 0, 4, no), w = await rd(W), n = await rd(B), a = await rd(A);
        const same = (from, sh) => { let e = 0, k = 0; for (let i = 0; i < 4000; i++) { const x = w[a.length + (from + i + sh) * 2], y = n[(from + i) * 2]; e += (x - y) ** 2; k += y * y; } return 10 * Math.log10((k + 1) / (e + 1)); };
        let best = [-999, 0]; for (let sh = -3000; sh <= 3000; sh++) { const d = same(0, sh); if (d > best[0]) best = [d, sh]; }
        const at = [2000, 44100, 132300].map(f => same(f, best[1]).toFixed(0)); drop(W); drop(A); drop(B); return [+best[0].toFixed(0), best[1], (a.length + n.length - w.length) / 2, at.join(' ')]`);
      // The limiter settles a little differently in very loud songs, so the place and the length say more than the sameness.
      ok(j[0] > 12 && Math.abs(j[1]) < 3 && Math.abs(j[2]) < 6, `parts of a song fit together: the same to ${j[0]} dB (further on ${j[3]}), shifted by ${j[1]} samples, length off by ${j[2]}`);
      const watch = async (what, f) => {          // every 60 ms: which player is where. "!" is silent, "-" stands still
        const out = [], t = Date.now(), id = setInterval(() => out.push((Date.now() - t) + ':' + E('[fx, raw, raw2].map((a, i) => (a === HP.cur ? "*" : "") + "LAB"[i] + (a.paused ? "-" : a.currentTime.toFixed(2)) + (a.muted ? "!" : "") + (a.playbackRate === 1 ? "" : "x" + a.playbackRate)).join(" ")')), 60);
        const r = await f(); clearInterval(id); const l = out.filter((x, i) => !i || i > out.length - 13 || x.replace(/^\d+/, '').replace(/\d+\.\d+/g, '') !== out[i - 1].replace(/^\d+/, '').replace(/\d+\.\d+/g, '') || i % 12 === 0); for (let i = 0; i < l.length; i += 5) say('  ' + what + ' ' + l.slice(i, i + 5).join(' | ')); return r;
      };
      for (const [n, g] of [['', '[9, 6, 0, 0, 0, 0, -6, -6]'], [' again', '[3, 9, 3, 0, 0, 3, 0, -9]']]) {
        await wait(600); const p0 = place(); E(`S.slots[S.slot] = ${g}, S.eqOn = true, eqChanged()`);
        const l = await watch('live', async () => { const l = await until('HP.cur === fx && !fx.paused && !fx.muted', 12000); await wait(900); return l; }), p1 = place(); ok(l >= 0 && Math.abs(p1 - p0) < .15, `live EQ${n} after ${l} ms, place moved by ${(p1 - p0).toFixed(3)} s`);
        const f = await watch('done', async () => { const f = await until('!HP.live && HP.cur !== fx && HP.w.sig === eqSig()', 40000); await wait(600); return f; }), p2 = place(); ok(f >= 0 && Math.abs(p2 - p1) < .15, `finished with the new EQ${n} after ${f} ms, place moved by ${(p2 - p1).toFixed(3)} s`);
      }
      await until('READY && READY.w.sig === eqSig()', 40000);
      for (const how of ['HOME', 'LOCK']) {
        const first = E('idx'); step(how);
        if (await new Promise(r => { const t = setTimeout(() => r(1), 60000), h = () => { if (document.hidden) { clearTimeout(t); document.removeEventListener('visibilitychange', h); r(0); } }; document.addEventListener('visibilitychange', h); h(); })) { say('note: the page was never hidden for ' + how); }
        const x = E('hpTime()'); await wait(8000); ok(E('hpTime()') - x > 6 && E('HP.on && !HP.cur.paused'), `${how}: the music goes on, ${(E('hpTime()') - x).toFixed(1)} s in 8 s`);
        await until('READY && READY.key', 30000); E('P.seek(HP.s.total - 5)');
        const n = await until(`idx === ${first + 1} && !HP.cur.paused && HP.cur.currentTime > .3`, 25000); ok(n >= 0 && document.hidden, `${how}: the next song starts by itself, ${n} ms after 5 s before the end`);
        const y = E('hpTime()'); await wait(6000); ok(E('hpTime()') - y > 4.5, `${how}: and keeps playing, ${(E('hpTime()') - y).toFixed(1)} s in 6 s`);
        if (how === 'HOME') { step('BACK'); await until('!document.hidden', 40000); await until('READY && READY.key', 40000); await wait(1000); ok(E('HP.on && !HP.cur.paused'), 'back in the page, still playing'); }
      }
      step('BACK2'); await until('!document.hidden', 60000);
      E('SAVED.has(__s[3].key) || toggleLike(__s[3])'); const k = await until('SAVED.has(__s[3].key)', 40000); ok(k >= 0, `a liked song is saved for offline after ${k} ms`);
    } catch (e) { say('FAIL CRASH ' + e.message + ' ' + (e.stack || '').slice(0, 300)); }
    E('P.pause()'); step('DONE');
  };
})();
