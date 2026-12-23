/* eqp-api: 2 */
/* eqp-ver: 5 */
// EQ Player network logic for the iPhone app. Runs inside the app's own JavaScript engine
// (JavaScriptCore), not in the web page, so it is not limited by browser CORS rules and keeps
// working while the phone is locked. It only finds songs and works out where their audio is;
// the app downloads the audio and plays it through the EQ.
//
// The app gives this file one function:  nativeHttp(requestJson, onDone, onFail)
//   request:  {url, method, headers, body, timeout}
//   onDone:   {status, body (text), url (final URL after redirects), type (Content-Type)}
// The app calls EQR.call(name, argJson) and gets back a Promise of a JSON string.
//
// When YouTube or SoundCloud change something, fix this file on the main branch and raise
// eqp-ver above: the app picks the new copy up on its next launch, no reinstall needed.
var EQR = (function () {
  'use strict';
  var VERSION = 5;
  var log = function (s) { try { nativeLog(String(s)); } catch (e) {} };

  function http(o) {
    return new Promise(function (res, rej) {
      nativeHttp(JSON.stringify(o), function (r) { res(r); }, function (e) { rej(new Error(String(e))); });
    });
  }
  async function getText(url, headers, timeout) {
    var r = await http({url: url, headers: headers || {}, timeout: timeout || 15});
    if (r.status < 200 || r.status >= 300) throw new Error('HTTP ' + r.status + ' ' + url.slice(0, 80));
    return r.body;
  }
  async function getJson(url, headers, timeout) { return JSON.parse(await getText(url, headers, timeout)); }
  async function postJson(url, body, headers, timeout) {
    var h = Object.assign({'Content-Type': 'application/json'}, headers || {});
    var r = await http({url: url, method: 'POST', headers: h, body: JSON.stringify(body), timeout: timeout || 15});
    if (r.status < 200 || r.status >= 300) throw new Error('HTTP ' + r.status);
    return JSON.parse(r.body);
  }
  // Like Promise.any (not in every JavaScriptCore version).
  function firstOk(ps) {
    return new Promise(function (res, rej) {
      var left = ps.length, errs = [];
      if (!left) rej(new Error('nothing to try'));
      ps.forEach(function (p) {
        Promise.resolve(p).then(res, function (e) { errs.push(e); if (--left === 0) rej(errs[0] || new Error('all failed')); });
      });
    });
  }
  var qs = function (o) { return Object.keys(o).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(o[k]); }).join('&'); };
  var parseTime = function (s) { if (!s) return 0; return String(s).split(':').reduce(function (a, x) { return a * 60 + (+x || 0); }, 0); };
  function joinUrl(base, rel) {
    if (/^https?:\/\//.test(rel)) return rel;
    if (rel.charAt(0) === '/') return base.replace(/^(https?:\/\/[^\/]+).*$/, '$1') + rel;
    return base.replace(/[?#].*$/, '').replace(/[^\/]*$/, '') + rel;
  }

  /* ------------------------------ YouTube ------------------------------ */
  var YT = 'https://www.youtube.com';
  var WEB = {clientName: 'WEB', clientVersion: '2.20260708.00.00', hl: 'en', gl: 'US'};
  // Clients that return plain (unencrypted) audio URLs without a PO token, best first.
  // Kept in step with yt-dlp's INNERTUBE_CLIENTS (yt_dlp/extractor/youtube/_base.py).
  var CLIENTS = [
    {id: 101, c: {clientName: 'VISIONOS', clientVersion: '1.02', deviceMake: 'Apple', deviceModel: 'RealityDevice17,1', osName: 'visionOS', osVersion: '26.5.23O471',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'}},
    {id: 5, c: {clientName: 'IOS', clientVersion: '21.26.4', deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.3.2.22D82',
      userAgent: 'com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)'}},
    {id: 28, c: {clientName: 'ANDROID_VR', clientVersion: '1.65.10', deviceMake: 'Oculus', deviceModel: 'Quest 3', androidSdkVersion: 32, osName: 'Android', osVersion: '12L',
      userAgent: 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip'}}
  ];
  var visitor = null, goodClient = 0;

  async function ytVisitor() {
    if (visitor) return visitor;
    try {
      var t = await getText(YT + '/sw.js_data', {'User-Agent': CLIENTS[0].c.userAgent}, 10);
      var j = JSON.parse(t.replace(/^\)\]\}'/, ''));
      var v = j[0][2][0][0][13];
      if (typeof v === 'string' && v.length > 10) return visitor = v;
    } catch (e) { log('visitor: ' + e.message); }
    return null;
  }

  function collect(o, key, out) {
    if (!o || typeof o !== 'object') return out;
    if (Array.isArray(o)) { for (var i = 0; i < o.length; i++) collect(o[i], key, out); return out; }
    for (var k in o) { if (k === key) out.push(o[k]); else collect(o[k], key, out); }
    return out;
  }
  var txt = function (x) { return x ? (x.simpleText || (x.runs || []).map(function (r) { return r.text; }).join('')) : ''; };
  function ytItem(id, title, artist, dur) {
    return {key: 'y' + id, yt: id, title: title, artist: artist || '', art: 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg',
      artBig: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg', dur: dur || 0, full: true};
  }

  async function searchYouTube(q) {
    try {
      var j = await postJson(YT + '/youtubei/v1/search?prettyPrint=false',
        {context: {client: WEB}, query: q, params: 'EgIQAQ=='},
        {'X-YouTube-Client-Name': '1', 'X-YouTube-Client-Version': WEB.clientVersion, Origin: YT,
         'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.5 Safari/605.1.15,gzip(gfe)'});
      if (j.responseContext && j.responseContext.visitorData && !visitor) visitor = j.responseContext.visitorData;
      var seen = {}, out = [];
      collect(j, 'videoRenderer', []).forEach(function (v) {
        if (!v.videoId || seen[v.videoId] || !v.lengthText) return;   // no length = live stream
        seen[v.videoId] = 1;
        out.push(ytItem(v.videoId, txt(v.title), txt(v.ownerText || v.longBylineText), parseTime(txt(v.lengthText))));
      });
      if (out.length) return out;
      log('yt search: no videoRenderer items');
    } catch (e) { log('yt search: ' + e.message); }
    return searchPiped(q);
  }

  var PIPED = ['https://api.piped.private.coffee', 'https://pipedapi.ducks.party', 'https://pipedapi.kavin.rocks', 'https://api.piped.yt',
    'https://pipedapi.owo.si', 'https://pipedapi.drgns.space', 'https://pipedapi.reallyaweso.me', 'https://pipedapi.leptons.xyz'];
  async function searchPiped(q) {
    var j = await firstOk(PIPED.map(async function (h) {
      var r = await getJson(h + '/search?filter=videos&q=' + encodeURIComponent(q), {}, 10);
      if (!Array.isArray(r.items)) throw new Error('bad'); return r;
    }));
    return j.items.filter(function (x) { return x.type === 'stream' && x.url && x.duration > 0; }).map(function (x) {
      var id = (x.url.match(/v=([\w-]{6,})/) || [])[1];
      return id && ytItem(id, x.title, x.uploaderName, x.duration);
    }).filter(Boolean);
  }

  // YouTube's own "mix" for a song: about 25 similar songs, used to keep music playing after a search.
  async function radioYouTube(id) {
    var j = await postJson(YT + '/youtubei/v1/next?prettyPrint=false',
      {context: {client: WEB}, videoId: id, playlistId: 'RD' + id},
      {'X-YouTube-Client-Name': '1', 'X-YouTube-Client-Version': WEB.clientVersion, Origin: YT,
       'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.5 Safari/605.1.15,gzip(gfe)'});
    var seen = {};
    return collect(j, 'playlistPanelVideoRenderer', []).filter(function (v) {
      var d = v.videoId && parseTime(txt(v.lengthText));
      if (!d || d > 1200 || seen[v.videoId]) return false;      // no hour-long mixes in the middle of songs
      return seen[v.videoId] = true;
    }).map(function (v) { return ytItem(v.videoId, txt(v.title), txt(v.shortBylineText || v.longBylineText), parseTime(txt(v.lengthText))); });
  }

  // Split a googlevideo URL into 1.5 MB pieces: the app fetches several at once and can show progress,
  // and YouTube slows down one big request but not ranged ones.
  function ytParts(url, len) {
    if (!len) return [url];
    var parts = [], step = 1536 * 1024;
    var a = Math.min(len, 400e3);           // a small first piece, so a slow connection can start playing it
    parts.push(url + '&range=0-' + (a - 1));
    for (; a < len; a += step) parts.push(url + '&range=' + a + '-' + (Math.min(len, a + step) - 1));
    return parts;
  }

  async function ytFromClient(cl, id) {
    var v = await ytVisitor();
    var client = Object.assign({hl: 'en', gl: 'US'}, cl.c);
    if (v) client.visitorData = v;
    var h = {'User-Agent': cl.c.userAgent, 'X-YouTube-Client-Name': String(cl.id), 'X-YouTube-Client-Version': cl.c.clientVersion, Origin: YT};
    if (v) h['X-Goog-Visitor-Id'] = v;
    var j = await postJson(YT + '/youtubei/v1/player?prettyPrint=false', {
      context: {client: client}, videoId: id,
      playbackContext: {contentPlaybackContext: {html5Preference: 'HTML5_PREF_WANTS'}},
      contentCheckOk: true, racyCheckOk: true
    }, h);
    var ps = j.playabilityStatus || {};
    if (ps.status !== 'OK') throw new Error(cl.c.clientName + ': ' + (ps.status || '?') + ' ' + (ps.reason || ''));
    var fs = ((j.streamingData || {}).adaptiveFormats || []).filter(function (f) { return f.url && /^audio\/mp4/.test(f.mimeType || ''); });
    // The original language and the untouched volume first (some videos also list dubs and a levelled-out copy), then quality.
    var odd = function (f) { return (f.audioTrack && !f.audioTrack.audioIsDefault ? 2 : 0) + (f.isDrc ? 1 : 0); };
    fs.sort(function (a, b) { return odd(a) - odd(b) || (b.bitrate || 0) - (a.bitrate || 0); });
    var f = fs[0];
    if (!f) throw new Error(cl.c.clientName + ': no plain mp4 audio');
    // Check YouTube actually serves it (it answers 403 when it wants a token from this client).
    var test = await http({url: f.url + '&range=0-1023', headers: {'User-Agent': cl.c.userAgent}, timeout: 10});
    if (test.status !== 200 && test.status !== 206) throw new Error(cl.c.clientName + ': audio HTTP ' + test.status);
    // Size for the ranged pieces: from the format list, or from the test answer ("bytes 0-1023/5203271").
    var len = +f.contentLength || +((test.range || '').split('/')[1]) || 0;
    if (!len) throw new Error(cl.c.clientName + ': unknown audio size');
    return {parts: ytParts(f.url, len), headers: {'User-Agent': cl.c.userAgent}, ext: 'mp4',
      dur: (+f.approxDurationMs || +(j.videoDetails || {}).lengthSeconds * 1000 || 0) / 1000, via: cl.c.clientName};
  }

  async function resolveYouTube(id, skip) {
    var errs = [];
    var order = CLIENTS.map(function (c, i) { return i; }).filter(function (i) { return (skip || []).indexOf(CLIENTS[i].c.clientName) < 0; });
    order.sort(function (a, b) { return (a === goodClient ? -1 : 0) - (b === goodClient ? -1 : 0); });
    // Two rounds: YouTube now and then refuses one request out of a burst.
    for (var round = 0; round < 2; round++) {
      for (var k = 0; k < order.length; k++) {
        try { var r = await ytFromClient(CLIENTS[order[k]], id); if (!skip || !skip.length) goodClient = order[k]; return r; }
        catch (e) { errs.push(e.message); log('yt ' + id + ': ' + e.message); }
      }
    }
    try {
      var p = await firstOk(PIPED.map(async function (h) {
        var j = await getJson(h + '/streams/' + encodeURIComponent(id), {}, 10);
        var a = (j.audioStreams || []).filter(function (s) { return /mp4/.test(s.mimeType || '') && s.url; })
          .sort(function (x, y) { return (y.bitrate || 0) - (x.bitrate || 0); })[0];
        if (!a) throw new Error('no audio'); return {parts: [a.url], ext: 'mp4', dur: j.duration || 0, via: 'piped'};
      }));
      return p;
    } catch (e) { errs.push('piped: ' + e.message); }
    throw new Error('YouTube audio unavailable (' + errs.join('; ') + ')');
  }

  /* ----------------------------- SoundCloud ---------------------------- */
  var SC = 'https://api-v2.soundcloud.com';
  var SC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15';
  var scId = null, scIdP = null;

  function scClientId(refresh) {
    if (refresh) { scId = null; scIdP = null; }
    if (scId) return Promise.resolve(scId);
    if (scIdP) return scIdP;
    scIdP = (async function () {
      var pages = ['https://soundcloud.com/', 'https://soundcloud.com/discover'], why = [];
      for (var p = 0; p < pages.length; p++) {
        var page = '', tried = 0;
        try { page = await getText(pages[p], {'User-Agent': SC_UA}, 15); } catch (e) { why.push(e.message); continue; }
        // The page itself says it; only if it doesn't, look through its scripts (several MB).
        var c = page.match(/"hydratable":"apiClient","data":\{[^}]*"id":"([0-9a-zA-Z]{32})"/);
        if (c) return scId = c[1];
        var srcs = [], re = /<script[^>]+src="([^"]+)"/g, m;
        while ((m = re.exec(page))) if (/sndcdn\.com/.test(m[1])) srcs.push(m[1]);
        srcs.reverse();
        for (var i = 0; i < srcs.length; i++) {
          try {
            var js = await getText(srcs[i], {'User-Agent': SC_UA}, 15); tried++;
            c = js.match(/client_id\s*:\s*"([0-9a-zA-Z]{32})"/) || js.match(/client_id=([0-9a-zA-Z]{32})/);
            if (c) return scId = c[1];
          } catch (e) {}
        }
        why.push(page.length + ' characters, ' + tried + ' of ' + srcs.length + ' scripts, "' + ((page.match(/<title>([^<]*)/) || [])[1] || page.slice(0, 60)) + '"');
      }
      throw new Error('SoundCloud client id not found (' + why.join('; ') + ')');
    })();
    scIdP.catch(function () { scIdP = null; });
    return scIdP;
  }
  async function scGet(url) {
    for (var attempt = 0; attempt < 2; attempt++) {
      var id = await scClientId(attempt > 0);
      var r = await http({url: url + (url.indexOf('?') < 0 ? '?' : '&') + 'client_id=' + id, headers: {'User-Agent': SC_UA, Origin: 'https://soundcloud.com'}, timeout: 15});
      if (r.status === 401 || r.status === 403) continue;
      if (r.status < 200 || r.status >= 300) throw new Error('SoundCloud HTTP ' + r.status);
      return JSON.parse(r.body);
    }
    throw new Error('SoundCloud refused the request');
  }
  // Transcodings we can download: not DRM-encrypted, not SoundCloud's adaptive "abr" playlists.
  var scPlain = function (t) {
    return ((t.media || {}).transcodings || []).filter(function (x) {
      var f = x.format || {};
      return x.url && !/^(ctr|cbc)-|encrypted/.test(f.protocol || '') && !/^abr/.test(x.preset || '') && !/mpegurl/i.test(f.mime_type || '');
    });
  };
  var scSnipped = function (t) { return t.policy === 'SNIP' || ((t.media || {}).transcodings || []).every(function (x) { return x.snipped; }) && ((t.media || {}).transcodings || []).length > 0; };
  function scItem(t) {
    var art = t.artwork_url || (t.user || {}).avatar_url || '';
    var preview = scSnipped(t);
    return {key: 'sc' + t.id, sc: t.id, title: t.title || '', artist: (t.user || {}).username || '',
      art: art.replace('-large.', '-t300x300.'), artBig: art.replace('-large.', '-t500x500.'),
      dur: preview ? 30 : Math.round((t.full_duration || t.duration || 0) / 1000), full: !preview};
  }
  async function searchSoundCloud(q) { return scList(await scGet(SC + '/search/tracks?' + qs({q: q, limit: 40, offset: 0, linked_partitioning: 1}))); }
  async function radioSoundCloud(id) {
    return scList(await scGet(SC + '/tracks/' + id + '/related?' + qs({limit: 25, offset: 0, linked_partitioning: 1})))
      .filter(function (t) { return t.full && t.dur < 1200; });
  }
  function scList(j) {
    return (j.collection || []).filter(function (t) { return t.kind === 'track' && t.policy !== 'BLOCK' && t.streamable !== false; })
      .filter(function (t) { return !(t.media && t.media.transcodings) || scPlain(t).length > 0; })   // label releases that are DRM-only can't go through an EQ
      .map(scItem).sort(function (a, b) { return (b.full ? 1 : 0) - (a.full ? 1 : 0); });
  }
  async function hlsParts(url) {
    var m3u = await getText(url, {'User-Agent': SC_UA}, 15), parts = [];
    if (/#EXT-X-KEY:METHOD=(?!NONE)/.test(m3u)) throw new Error('encrypted stream');
    var map = m3u.match(/#EXT-X-MAP:URI="([^"]+)"/);
    if (map) parts.push(joinUrl(url, map[1]));
    m3u.split(/\r?\n/).forEach(function (l) { l = l.trim(); if (l && l.charAt(0) !== '#') parts.push(joinUrl(url, l)); });
    if (!parts.length) throw new Error('empty playlist');
    return parts;
  }
  async function resolveSoundCloud(id) {
    var t = await scGet(SC + '/tracks/' + id);
    var tc = scPlain(t);
    // Best sound first. A long mix comes in pieces when it can, so it starts before all of it is here.
    var long = (t.full_duration || t.duration || 0) > 6e5;
    var rank = function (x) {
      var p = (x.format || {}).protocol, mime = (x.format || {}).mime_type || '', one = p === 'progressive';
      var r = /mp4|aac/.test(mime) ? (/96k|64k/.test(x.preset || '') ? 4 : 0) : /mpeg/.test(mime) ? 2 : 9;
      if (r < 9 && one === long) r++;
      return r + (x.snipped ? 20 : 0);
    };
    tc = tc.filter(function (x) { return rank(x) % 20 < 9; }).sort(function (a, b) { return rank(a) - rank(b); });
    var errs = [];
    for (var i = 0; i < tc.length; i++) {
      var x = tc[i];
      try {
        var u = x.url + (t.track_authorization ? (x.url.indexOf('?') < 0 ? '?' : '&') + 'track_authorization=' + encodeURIComponent(t.track_authorization) : '');
        var s = await scGet(u);
        if (!s.url) throw new Error('no url');
        var mp3 = /mpeg/.test(x.format.mime_type);
        var parts = x.format.protocol === 'progressive' ? [s.url] : await hlsParts(s.url);
        return {parts: parts, headers: {'User-Agent': SC_UA}, ext: mp3 ? 'mp3' : 'mp4', dur: (t.full_duration || t.duration || 0) / 1000, via: 'sc-' + x.preset};
      } catch (e) { errs.push(e.message); }
    }
    throw new Error('SoundCloud audio unavailable' + (errs.length ? ' (' + errs.join('; ') + ')' : ''));
  }

  /* ------------------------- importing playlists ------------------------ */
  // A shared link becomes {id, name, items: [{sid, title, artist, dur, t}], cut}. t is the song itself when it
  // can be played as it is (SoundCloud); the others are only a name, and match() looks for them on YouTube.
  function bad(msg) { return new Error('IMPORT ' + msg); }     // the page shows what follows "IMPORT "
  async function importLink(text) {
    var m = String(text || '').match(/(?:https?:\/\/)?(?:[\w-]+\.)*(?:soundcloud\.com|spotify\.com|spotify\.link|spoti\.fi)\/[^\s"'<>]+/i)
      || String(text || '').match(/spotify:(playlist|album|track):\w+/);
    if (!m) throw bad('That isn’t a SoundCloud or Spotify link.');
    var url = m[0];
    if (/^spotify:/.test(url)) url = 'https://open.spotify.com/' + url.split(':').slice(1).join('/');
    if (!/^https?:/i.test(url)) url = 'https://' + url;
    if (/\/\/(on\.soundcloud\.com|spotify\.link|spoti\.fi|spotify\.app\.link)\//i.test(url) || /soundcloud\.app\.goo\.gl/i.test(url)) {   // short links from the share button
      var r = await http({url: url, headers: {'User-Agent': SC_UA}, timeout: 15});
      if (/open\.spotify\.com\/|\/\/(www\.|m\.)?soundcloud\.com\/./i.test(r.url || '')) url = r.url;
      else {
        var inner = String(r.body || '').match(/https:\/\/(?:open\.spotify\.com\/(?:[\w-]+\/)?(?:playlist|album|track)\/\w+|(?:www\.)?soundcloud\.com\/[^\s"'<>\\]+)/);
        if (!inner) throw bad('That short link didn’t open. Copy the link again from the playlist’s share button.');
        url = inner[0];
      }
    }
    return /spotify/i.test(url.split('/')[2]) ? importSpotify(url) : importSoundCloud(url);
  }

  async function importSpotify(url) {
    var m = url.match(/\/(playlist|album|track)\/(\w+)/);
    if (!m) throw bad('Open the playlist in Spotify, tap Share, then Copy link.');
    var page = await http({url: 'https://open.spotify.com/embed/' + m[1] + '/' + m[2], headers: {'User-Agent': SC_UA}, timeout: 20});
    if (page.status !== 200) throw new Error('Spotify HTTP ' + page.status);
    var j = (page.body.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/) || [])[1], e = null;
    try { e = JSON.parse(j).props.pageProps.state.data.entity; } catch (x) {}
    if (!e) throw bad('Spotify doesn’t show that playlist to others. Make it public in Spotify, then try again.');
    var list = m[1] === 'track' ? [{uri: e.uri, title: e.title || e.name, subtitle: (e.artists || []).map(function (x) { return x.name; }).join(', ') || e.subtitle, duration: e.duration}] : e.trackList || [];
    var items = list.filter(function (t) { return t.title && !/^spotify:(episode|show)/.test(t.uri || ''); }).map(function (t) {
      return {sid: String(t.uri || t.title).split(':').pop(), title: t.title, artist: String(t.subtitle || '').replace(/\u00a0/g, ' '), dur: Math.round((+t.duration || 0) / 1000)};
    });
    return {id: 'sp:' + m[1] + ':' + m[2], name: m[1] === 'track' ? 'From Spotify' : e.name || e.title || 'Spotify playlist', items: items, cut: m[1] === 'playlist' && list.length >= 100};
  }

  async function importSoundCloud(url) {
    var path = url.replace(/^https?:\/\/[^\/]+/, '').split(/[?#]/)[0].replace(/\/+$/, '');
    var user = path.match(/^\/([^\/]+)(?:\/(?:likes|tracks|sets|popular-tracks))?$/), likes = /\/likes$/.test(path);
    var o;
    try { o = await scGet(SC + '/resolve?' + qs({url: user ? 'https://soundcloud.com/' + user[1] : url.replace(/#.*$/, '').replace(/^https?:\/\/m\./, 'https://')})); }
    catch (e) { if (/HTTP 404/.test(e.message)) throw bad('SoundCloud can’t find that. If the playlist is private, make it public or use its private share link.'); throw e; }
    var list = [], id = 'sc:' + o.kind + ':' + o.id, name = o.title;
    if (o.kind === 'track') { list = [o]; name = 'From SoundCloud'; }
    else if (o.kind === 'user') {           // a profile: the songs they liked, or if there are none their own
      name = (o.username || user[1]) + '’s likes'; id += ':likes';
      list = (await scPages(SC + '/users/' + o.id + '/track_likes?limit=200')).map(function (x) { return x.track; });
      if (!list.length && !likes) { name = o.username; id = 'sc:user:' + o.id; list = await scPages(SC + '/users/' + o.id + '/tracks?limit=200'); }
    } else if (o.tracks) list = await scFill(o);
    var items = list.filter(function (t) { return t && t.id && t.title; }).map(function (t) {
      var ok = t.kind === 'track' && t.policy !== 'BLOCK' && t.streamable !== false && !scSnipped(t) && (!(t.media && t.media.transcodings) || scPlain(t).length > 0);
      var it = scItem(t), by = (t.publisher_metadata || {}).artist;
      return {sid: String(t.id), title: it.title, artist: ok ? it.artist : by || it.artist, dur: Math.round((t.full_duration || t.duration || 0) / 1000), t: ok ? it : undefined};
    });
    return {id: id, name: name || 'SoundCloud playlist', items: items, cut: false};
  }
  async function scPages(url) {
    var out = [];
    for (var i = 0; url && i < 10; i++) { var j = await scGet(url); out = out.concat(j.collection || []); url = j.next_href; }
    return out;
  }
  // SoundCloud lists only the first few songs of a playlist in full, the others as numbers.
  async function scFill(pl) {
    var have = {}, need = [];
    pl.tracks.forEach(function (t) { if (t.title) have[t.id] = t; else need.push(t.id); });
    for (var i = 0; i < need.length; i += 50) {
      var a = {ids: need.slice(i, i + 50).join(',')};
      if (pl.secret_token) { a.playlistId = pl.id; a.playlistSecretToken = pl.secret_token; }
      (await scGet(SC + '/tracks?' + qs(a))).forEach(function (t) { have[t.id] = t; });
    }
    return pl.tracks.map(function (t) { return have[t.id]; });
  }

  // The YouTube video that is this song: the right words and length, and not a live, cover or sped-up version of it.
  var plain = function (s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'’`]/g, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); };
  var words = function (s) { return plain(s).split(' ').filter(Boolean); };
  var share = function (want, have) { return want.length ? want.filter(function (w) { return have.indexOf(w) >= 0; }).length / want.length : 0; };
  var OTHER = /\b(live|cover|karaoke|instrumental|remix|slowed|reverb|sped|nightcore|8d|reaction|tutorial|lesson|loop|1 hour|acapella|mashup|parody|bass boosted|teaser|trailer|snippet|unplugged|acoustic|demo|extended|rehearsal|concert)\b/g;
  function score(a, r) {
    var core = a.title.replace(/[\(\[][^\)\]]*(feat|ft|with|remaster|version|edit|mono|stereo|bonus|from)\b[^\)\]]*[\)\]]/gi, '').replace(/\s+-\s+.*\b(remaster(ed)?|version|edit|mono|stereo|single|from)\b.*$/i, '').replace(/\s+(feat|ft)\.? .*$/i, '');
    var have = words(r.title + ' ' + r.artist), title = share(words(core).length ? words(core) : words(a.title), words(r.title));
    var first = words(String(a.artist).split(/,| & | x /)[0]), who = share(first, have);
    if (!first.length) who = 1;
    else if (who < 1 && have.join('').indexOf(first.join('')) >= 0) who = 1;      // "BobMarleyVEVO"
    var n = title * 50 + who * 30, off = a.dur && r.dur ? Math.abs(a.dur - r.dur) : 8;
    n += off <= 2 ? 20 : off <= 5 ? 16 : off <= 12 ? 8 : off <= 30 ? 0 : -Math.min(60, off / 2);
    var orig = plain(a.title + ' ' + a.artist), t = plain(r.title), seen = {};
    (t.match(OTHER) || []).forEach(function (w) { if (!seen[w] && (' ' + orig + ' ').indexOf(' ' + w + ' ') < 0) { seen[w] = 1; n -= 30; } });
    (orig.match(OTHER) || []).forEach(function (w) { if ((' ' + t + ' ').indexOf(' ' + w + ' ') < 0) n -= 10; });
    if (/ - Topic$/.test(r.artist)) n += 6; else if (/\bofficial audio\b/i.test(r.title)) n += 5; else if (/vevo$/i.test(r.artist)) n += 3;
    return title < .5 || who < .5 && off > 5 ? 0 : n;
  }
  async function match(a) {
    var best = null, qsTried = [String(a.artist).split(',').slice(0, 2).join(' ') + ' ' + a.title, a.title + ' ' + String(a.artist).split(',')[0] + ' audio'];
    for (var i = 0; i < qsTried.length && !(best && best.n >= 85); i++) {
      (await searchYouTube(qsTried[i])).slice(0, 12).forEach(function (r, k) { var n = score(a, r) - k * .7; if (!best || n > best.n) best = {n: n, r: r}; });
    }
    return best && best.n >= 55 ? Object.assign({}, best.r, {title: a.title, artist: a.artist || best.r.artist}) : null;
  }

  /* ------------------------------- entry ------------------------------- */
  async function search(a) {
    if (a.src === 'link') return importLink(a.q);
    if (a.src === 'match') { var hit = await match(a); return hit ? [hit] : []; }
    if (a.src === 'yt') return searchYouTube(a.q);
    if (a.src === 'sc') return searchSoundCloud(a.q);
    throw new Error('unknown source ' + a.src);
  }
  // Songs similar to a track, to play after it.
  async function radio(a) {
    if (a.yt) return radioYouTube(a.yt);
    if (a.sc) return radioSoundCloud(a.sc);
    return [];
  }
  // Where a track's audio is: {parts: [urls, downloaded in order and joined], headers, ext, dur}
  async function resolve(t) {
    if (t.fresh) { visitor = null; goodClient = 0; }  // all clients refused: come back as a new visitor
    if (t.yt) return resolveYouTube(t.yt, t.skip);    // skip: clients whose audio the app couldn't download
    if (t.sc) return resolveSoundCloud(t.sc);
    if (t.url) return {parts: [t.url], headers: {}, ext: '', dur: t.dur || 0, via: 'direct'};
    throw new Error('nothing to play');
  }
  var API = {search: search, radio: radio, resolve: resolve, warm: function () { return scClientId().then(function () { return true; }, function () { return false; }); }};

  return {
    version: VERSION,
    api: API,
    call: function (name, argJson) {
      var f = API[name];
      if (!f) return Promise.reject(new Error('unknown call ' + name));
      return Promise.resolve().then(function () { return f(JSON.parse(argJson || '{}')); }).then(function (r) { return JSON.stringify(r); });
    }
  };
})();
if (typeof module !== 'undefined') module.exports = EQR;
