// The app's song finder (ios/EQPlayer/resolver.js) for the web page. SoundCloud and YouTube don't answer other websites,
// so a host that can run a small function (for example Vercel's free plan) asks them for the page. The sound itself never
// passes through here: the page gets it straight from SoundCloud.
//
//   GET api/find?c=search&a={"src":"sc","q":"..."}      c: up (is this here?), warm, search, radio or resolve; a: the same as in the app
const EQR = require('../ios/EQPlayer/resolver.js');

// Only the places the finder needs, so this can't be used to fetch anything else.
const SITES = /(^|\.)(youtube\.com|soundcloud\.com|soundcloud\.cloud|sndcdn\.com|spotify\.com|spotify\.link|spoti\.fi|spotify\.app\.link)$|^soundcloud\.app\.goo\.gl$/;
const fine = u => { try { const x = new URL(u); return x.protocol === 'https:' && !x.port && SITES.test(x.hostname); } catch { return false; } };

globalThis.nativeLog = s => { if (process.env.EQP_LOG) console.log(s); };
globalThis.nativeHttp = (json, done, fail) => {
  const o = JSON.parse(json), stop = AbortSignal.timeout((o.timeout || 15) * 1000);
  (async () => {
    let url = o.url, r;
    for (let hop = 0; ; hop++) {            // redirects one by one, so each place is checked
      if (!fine(url) || hop > 5) throw new Error('not allowed');
      r = await fetch(url, {method: o.method || 'GET', headers: o.headers || {}, body: o.body, redirect: 'manual', signal: stop});
      const to = r.status >= 300 && r.status < 400 && r.headers.get('location');
      if (!to) break;
      const next = new URL(to, url).href;
      if (!fine(next)) return done({status: 200, body: '', url: next, type: '', range: ''});      // a short link that leads elsewhere
      url = next;
    }
    done({status: r.status, body: await r.text(), url, type: r.headers.get('content-type') || '', range: r.headers.get('content-range') || ''});
  })().catch(e => fail(String(e.message || e)));
};

const text = (x, max) => typeof x === 'string' ? x.slice(0, max) : '';
const word = x => /^[\w.:=-]{0,400}$/.test(String(x ?? '')) ? String(x ?? '') : '';       // ids: nothing that could change an address
const num = x => Number.isFinite(+x) ? +x : 0;

// What the page may ask, rebuilt from its parts.
function ask(c, a) {
  if (c === 'warm') return {};
  if (c === 'radio') return a.yt ? {yt: word(a.yt)} : {sc: num(a.sc)};
  if (c === 'resolve') return {yt: word(a.yt) || undefined, sc: num(a.sc) || undefined, title: text(a.title, 300), artist: text(a.artist, 300), dur: num(a.dur), only: true};
  if (c === 'search' && /^(yt|sc|find|artist|list|cards|link|match)$/.test(a.src)) return {src: a.src, at: a.at === 'sc' ? 'sc' : 'yt', kind: word(a.kind), q: text(a.q, 500), id: word(a.id),
    name: text(a.name, 200), yt: word(a.yt), sc: num(a.sc) || '', next: word(a.next), alt: word(a.alt), params: word(a.params), title: text(a.title, 300), artist: text(a.artist, 300), dur: num(a.dur)};
  return null;
}

module.exports = async (req, res) => {
  const send = (status, body, keep) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', keep || 'no-store');
    res.end(JSON.stringify(body));
  };
  const from = req.headers['sec-fetch-site'];
  if (req.method !== 'GET' || from && from !== 'same-origin') return send(403, {error: 'only for this page'});
  try {
    const p = new URL(req.url, 'http://x').searchParams, c = p.get('c') || 'up';
    if (c === 'up') return send(200, true);
    let a; try { a = JSON.parse(p.get('a') || '{}'); } catch {}
    const q = a && typeof a === 'object' && ask(c, a);
    if (!q) return send(400, {error: 'unknown question'});
    const r = JSON.parse(await EQR.call(c, JSON.stringify(q)));
    // The same search is answered from Vercel's cache for a while. An address of a song only works for minutes, so that isn't kept.
    send(200, r, c === 'search' && a.src !== 'link' || c === 'radio' ? 'public, max-age=300, s-maxage=1800, stale-while-revalidate=86400' : '');
  } catch (e) { send(502, {error: String(e && e.message || e).slice(0, 300)}); }
};
