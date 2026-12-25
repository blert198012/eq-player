// The app's song finder (ios/EQPlayer/resolver.js) for the web page. SoundCloud and YouTube don't answer other websites,
// so a host that can run a small function (for example Vercel's free plan) asks them for the page. The sound itself never
// passes through here: the page gets it straight from SoundCloud.
//
//   GET api/find?c=search&a={"src":"sc","q":"..."}      c: up (is this here?), warm, search, radio, resolve or apple (official previews, when Apple turns the phone away); a: the same as in the app
const EQR = require('../ios/EQPlayer/resolver.js');

// Only the places the finder needs, so this can't be used to fetch anything else.
const SITES = /(^|\.)(youtube\.com|soundcloud\.com|soundcloud\.cloud|sndcdn\.com|spotify\.com|spotify\.link|spoti\.fi|spotify\.app\.link)$|^soundcloud\.app\.goo\.gl$/;
const fine = u => { try { const x = new URL(u); return x.protocol === 'https:' && !x.port && SITES.test(x.hostname); } catch { return false; } };

globalThis.nativeLog = s => { if (process.env.EQP_LOG) console.log(s); };
const LIMIT = 22e3;                         // the page waits 28 seconds for an answer, so it hears what's wrong before that
let bumps = 0;                              // how often a place refused or didn't answer: what was found then may be only a part
globalThis.nativeHttp = (json, done, fail) => {
  const o = JSON.parse(json), start = Date.now(), stop = AbortSignal.timeout(Math.min(o.timeout || 15, 9) * 1000);
  const once = async () => {
    let url = o.url.replace(/^http:/i, 'https:'), r;
    for (let hop = 0; ; hop++) {            // redirects one by one, so each place is checked
      if (!fine(url) || hop > 5) throw new Error('not allowed');
      r = await fetch(url, {method: o.method || 'GET', headers: o.headers || {}, body: o.body, redirect: 'manual', signal: stop});
      const to = r.status >= 300 && r.status < 400 && r.headers.get('location');
      if (!to) break;
      const next = new URL(to, url).href;
      if (!fine(next)) return {status: 200, body: '', url: next, type: '', range: ''};      // a short link that leads elsewhere
      url = next;
    }
    return {status: r.status, body: await r.text(), url, type: r.headers.get('content-type') || '', range: r.headers.get('content-range') || ''};
  };
  (async () => {                            // a hiccup over there (a cut connection, a 50x) gets one more try
    for (let last = false; ; last = true) {
      const late = last || Date.now() - start > 3000;
      try { const r = await once(); if (late || !/^50[0234]$/.test(r.status)) { if (r.status === 403 || r.status === 429 || r.status >= 500) bumps++; return done(r); } } catch (e) { if (late || Date.now() - start > 3000 || e.message === 'not allowed') throw e; }
      await new Promise(r => setTimeout(r, 300));
    }
  })().catch(e => { bumps++; fail(String(e.message || e)); });
};

const text = (x, max) => typeof x === 'string' ? x.slice(0, max) : '';
const word = x => /^(?!.*\.\.)[\w.:=-]{0,400}$/.test(String(x ?? '')) ? String(x ?? '') : '';       // ids: nothing that could change an address
const mark = x => /^[\w.:=%-]{0,4000}$/.test(String(x ?? '')) ? String(x ?? '') : '';       // YouTube's own bookmarks in a long list ("...%3D%3D"). They only go into the body of a question
const num = x => Number.isFinite(+x) ? +x : 0;

// What the page may ask, rebuilt from its parts.
function ask(c, a) {
  if (c === 'warm') return {};
  if (c === 'apple') return a.q ? {q: text(a.q, 300)} : null;
  if (c === 'radio') return a.yt ? {yt: word(a.yt)} : {sc: num(a.sc)};
  if (c === 'resolve') return {yt: word(a.yt) || undefined, sc: num(a.sc) || undefined, sid: /^\w{22}$/.test(a.sid) ? a.sid : undefined, title: text(a.title, 300), artist: text(a.artist, 300), dur: num(a.dur), only: true, mp3: a.mp3 === true || undefined, ...(a.wide === true ? {wide: true, had: (Array.isArray(a.had) ? a.had : []).slice(0, 60).map(num)} : {})};
  if (c === 'search' && a.src === 'twins') return {src: 'twins', songs: (Array.isArray(a.songs) ? a.songs : []).slice(0, 20).filter(x => x && typeof x === 'object').map(x => ({yt: word(x.yt), title: text(x.title, 200), artist: text(x.artist, 120), dur: num(x.dur)}))};
  if (c === 'search' && /^(yt|sc|sug|lyr|find|artist|list|cards|link|match|whole)$/.test(a.src)) return {src: a.src, page: Math.min(6, Math.max(0, Math.floor(num(a.page)))), at: a.at === 'sc' ? 'sc' : 'yt', kind: /^(artist|album|playlist)$/.test(a.kind) ? a.kind : '', q: text(a.q, 500), id: word(a.id),
    name: text(a.name, 200), yt: word(a.yt), sc: num(a.sc) || '', next: mark(a.next), alt: word(a.alt), params: mark(a.params), title: text(a.title, 300), artist: text(a.artist, 300), dur: num(a.dur)};
  return null;
}

// One visitor gets far more than the app ever asks for, but nobody can use this up for everyone. Vercel sets the address itself.
const MANY = 300, SEEN = new Map();
function tooMany(req) {
  const ip = String(req.headers['x-real-ip'] || ''), now = Date.now(); if (!ip) return false;
  let e = SEEN.get(ip); if (!e || now - e.on > 6e4) { if (SEEN.size > 5000) SEEN.clear(); SEEN.set(ip, e = {on: now, n: 0}); }
  return ++e.n > MANY;
}

module.exports = async (req, res) => {
  const send = (status, body, keep) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', keep || 'no-store');
    res.end(JSON.stringify(body));
  };
  const from = req.headers['sec-fetch-site']; let clock;
  if (req.method !== 'GET' || from && from !== 'same-origin') return send(403, {error: 'only for this page'});
  if (tooMany(req)) return send(429, {error: 'too many questions, wait a minute'});
  try {
    const p = new URL(req.url, 'http://x').searchParams, c = p.get('c') || 'up';
    if (c === 'up') return send(200, true);
    let a; try { a = JSON.parse(p.get('a') || '{}'); } catch {}
    const q = a && typeof a === 'object' && ask(c, a);
    if (!q) return send(400, {error: 'unknown question'});
    if (c === 'apple') {
      const r = await fetch('https://itunes.apple.com/search?entity=song&limit=15&term=' + encodeURIComponent(q.q), {signal: AbortSignal.timeout(6000)});
      if (!r.ok) throw new Error('Apple said ' + r.status);
      const l = ((await r.json()).results || []).map(x => ({trackName: x.trackName, artistName: x.artistName, trackTimeMillis: x.trackTimeMillis, previewUrl: x.previewUrl}));
      return send(200, {results: l}, 'public, max-age=300, s-maxage=86400');
    }
    const was = bumps, slow = new Promise((_, no) => { clock = setTimeout(() => no(new Error('took too long')), LIMIT); });
    const r = JSON.parse(await Promise.race([EQR.call(c, JSON.stringify(q)), slow]));
    // The same search is answered from Vercel's cache for a while. An address of a song only works for a time, so that isn't kept.
    // Nothing found, or a refused question on the way, can be a bad moment over there: that's kept for a minute only.
    const none = !r || bumps !== was || Array.isArray(r.songs || r) && !(r.songs || r).length;
    send(200, r, c === 'search' && a.src !== 'link' || c === 'radio' ? none ? 'public, max-age=30, s-maxage=60' : 'public, max-age=300, s-maxage=1800, stale-while-revalidate=86400' : '');
  } catch (e) { send(502, {error: String(e && e.message || e).slice(0, 300)}); } finally { clearTimeout(clock); }
};
