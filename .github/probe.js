// See .github/workflows/probe.yml. Prints what each request answered, and nothing else.
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1';
const YT = 'https://www.youtube.com', BAN = /^(origin|referer|user-agent|cookie|host)$/i, seen = [];
global.nativeLog = () => {};
global.nativeHttp = (json, done, fail) => {
  const o = JSON.parse(json), h = {};
  if (/piped|soundcloud/.test(o.url)) return fail('not in this test');
  for (const k in o.headers || {}) if (!BAN.test(k)) h[k] = o.headers[k];
  Object.assign(h, {'User-Agent': UA, Origin: YT, Referer: YT + '/embed/'});
  fetch(o.url, {method: o.method || 'GET', headers: h, body: o.body, signal: AbortSignal.timeout(12000)}).then(async r => {
    const b = await r.text(), who = (String(o.body || '').match(/"clientName":"(\w+)"/) || [])[1] || '', st = (b.match(/"playabilityStatus":\s*\{\s*"status":\s*"(\w+)"/) || [])[1] || '';
    seen.push([r.status, new URL(o.url).host.replace(/^.*googlevideo/, 'googlevideo'), who, st, b.length, 'allow-origin=' + r.headers.get('access-control-allow-origin')].join(' '));
    done({status: r.status, body: b, url: r.url, type: r.headers.get('content-type') || '', range: r.headers.get('content-range') || ''});
  }).catch(e => { seen.push('ERR ' + e.message); fail(String(e.message)); });
};
const E = require('../ios/EQPlayer/resolver.js'), call = (n, a) => E.call(n, JSON.stringify(a)).then(JSON.parse);
(async () => {
  for (const id of ['CCHdMIEGaaM', 'PVjiKRfKpPI', 'TUVcZfQe-Kw', '5M5ISVgcOWs']) {
    try {
      const r = await call('resolve', {yt: id}), t = Date.now(), p = await fetch(r.parts[Math.min(1, r.parts.length - 1)], {headers: {'User-Agent': UA, Origin: YT, Referer: YT + '/'}}), b = await p.arrayBuffer();
      console.log('PLAYS', id, r.via, r.parts.length + ' pieces', Math.round(r.dur) + ' s; piece 2:', p.status, b.byteLength, 'bytes', Date.now() - t + ' ms allow-origin=' + p.headers.get('access-control-allow-origin'));
    } catch (e) { console.log('NO', id, String(e.message).slice(0, 260)); }
  }
  console.log(seen.join('\n'));
})();
