/* eqp-api: 2 */
/* eqp-ver: 14 */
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
  var VERSION = 8;
  var log = function (s) { try { nativeLog(String(s)); } catch (e) {} };

  function http(o) {
    return new Promise(function (res, rej) {
      nativeHttp(JSON.stringify(o), function (r) { res(r); }, function (e) { rej(new Error(String(e))); });
    });
  }
  async function getText(url, headers, timeout) {
    var r = await http({url: url, headers: headers || {}, timeout: timeout || 15});
    if (r.status < 200 || r.status >= 300) throw new Error('HTTP ' + r.status + ' ' + url.split('/')[2]);      // not the whole address: it can hold a key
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
  var GONE = /: (UNPLAYABLE|ERROR|LOGIN_REQUIRED .*(age|private))/;     // this video won't play, whoever asks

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
        var t = ytItem(v.videoId, txt(v.title), txt(v.ownerText || v.longBylineText), parseTime(txt(v.lengthText))), n = txt(v.shortViewCountText);
        if (/^[\d.,]+[KMB]? views$/.test(n)) t.plays = n;
        if (/ - Topic$|VEVO$/.test(t.artist) || collect(v.ownerBadges, 'style', []).indexOf('BADGE_STYLE_TYPE_VERIFIED_ARTIST') >= 0) t.known = true;      // the artist's own channel
        out.push(t);
      });
      // "Showing results for ...": what was meant, when it was typed wrong
      var fix = txt((collect(j, 'showingResultsForRenderer', [])[0] || {}).correctedQuery);
      if (fix && out.length) out[0].fix = fix;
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

  // t: the song itself, if another upload of it will do when this one can't be played.
  async function resolveYouTube(id, skip, t) {
    var errs = [], song = t, sc = null;
    var order = CLIENTS.map(function (c, i) { return i; }).filter(function (i) { return (skip || []).indexOf(CLIENTS[i].c.clientName) < 0; });
    order.sort(function (a, b) { return (a === goodClient ? -1 : 0) - (b === goodClient ? -1 : 0); });
    // Two rounds: YouTube now and then refuses one request out of a burst.
    for (var round = 0; round < 2; round++) {
      for (var k = 0; k < order.length; k++) {
        try { var r = await ytFromClient(CLIENTS[order[k]], id); if (!skip || !skip.length) goodClient = order[k]; return r; }
        catch (e) { errs.push(e.message); log('yt ' + id + ': ' + e.message); }
      }
      // Taken down, or not available in this country: asking again won't help.
      if (t && errs.length && errs.every(function (e) { return GONE.test(e); })) { var alt = await elsewhere(t, id, skip); if (alt) return alt; t = null; }
      // Every request refused, for example because YouTube takes this phone for a robot: look on SoundCloud in the meantime.
      if (song && !sc && errs.length) { sc = onSoundCloud(song); sc.catch(function () {}); }
    }
    try {
      var p = await firstOk((song ? [sc || onSoundCloud(song)] : []).concat(PIPED.map(async function (h) {
        var j = await getJson(h + '/streams/' + encodeURIComponent(id), {}, 10);
        var a = (j.audioStreams || []).filter(function (s) { return /mp4/.test(s.mimeType || '') && s.url; })
          .sort(function (x, y) { return (y.bitrate || 0) - (x.bitrate || 0); })[0];
        if (!a) throw new Error('no audio'); return {parts: [a.url], ext: 'mp4', dur: j.duration || 0, via: 'piped'};
      })));
      return p;
    } catch (e) { errs.push('elsewhere: ' + e.message); }
    throw new Error('YouTube audio unavailable (' + errs.join('; ') + ')');
  }

  // The same song in another upload on YouTube. The likeliest few are tried, because the first can be blocked too.
  var others = {};
  async function elsewhere(t, not, skip) {
    if (!t.title || !t.artist) return null;
    var k = t.yt ? 'y' + t.yt : 'sc' + t.sc, ids = others[k];
    if (!ids) { try { ids = (await matches(t, not)).slice(0, 4).map(function (m) { return m.r.yt; }); } catch (e) { return null; } }
    for (var i = 0; i < ids.length; i++) {
      for (var c = 0; c < CLIENTS.length; c++) {
        if ((skip || []).indexOf(CLIENTS[c].c.clientName) >= 0) continue;
        try { var r = await ytFromClient(CLIENTS[c], ids[i]); others[k] = [ids[i]]; log('"' + t.title + '" plays from ' + ids[i] + ' instead'); return r; }
        catch (e) { log('yt ' + ids[i] + ' instead of ' + k + ': ' + e.message); if (GONE.test(e.message)) break; }
      }
    }
    return null;
  }

  // The same song on SoundCloud, for when YouTube won't hand out its sound. Many uploads there are somebody's edit, or sped
  // up under the plain name, so a word too many or a different length rules one out: better no song than the wrong one.
  var SAYS_LITTLE = /^(official|music|video|audio|lyrics?|visuali[sz]er|mv|hd|hq|4k|explicit|remaster(ed)?|radio|edit|version|single|album|original|full|song|topic|vevo|free|download|dl|(19|20)\d\d)$/;
  var noGuests = function (s) { return String(s || '').replace(/\b(feat|ft|featuring|prod)\b(?:(?!\s[-\u2013\u2014]\s)[^\(\)\[\]])*/gi, ' ').replace(/[\(\[]\s*with\b[^\)\]]*[\)\]]/gi, ' '); };      // "(DJ X remix ft. Y)" keeps its remix
  var telling = function (s) { return words(noGuests(s)).filter(function (w) { return !SAYS_LITTLE.test(w); }); };
  function sameSong(t, r) {
    if (!r.full || !t.dur) return false;
    var by = telling(String(t.artist || '').replace(/VEVO$/i, '').split(/,| & | x /)[0]), title = telling(t.title);
    var there = words(r.title + ' ' + r.artist), known = words(t.title + ' ' + t.artist), joined = there.join('');
    if (!title.length) return false;
    if (/\bedit\b/.test(plain(r.title).replace(/\bradio edit\b/g, '')) && !/\bedit\b/.test(plain(t.title))) return false;
    // "Artist - Song" names the artist itself, and the uploader can be anyone.
    if (!/\s[-\u2013\u2014]\s/.test(t.title) && !(by.length && (by.every(function (w) { return there.indexOf(w) >= 0; }) || joined.indexOf(by.join('')) >= 0))) return false;
    return title.every(function (w) { return there.indexOf(w) >= 0; })
      && telling(r.title).every(function (w) { return known.indexOf(w) >= 0; });
  }
  var SAYS_OTHER = /\b(my|our|own) (\w+ )?(edit|remix|version|cover|flip|mash ?up|bootleg|rendition|rework)\b|\b(covered|edited|remixed|reworked|cover|edit|remix|mash ?up) by (me|myself|us)\b|\b(performs?|performed|performing|performance|recorded|playing|live) (live )?(at|on|from|in|x factor)\b|\bsub ?woofers?\b|\bre ?bass(ed)?\b/;
  async function onSoundCloud(t) {
    var k = 'on-sc' + (t.yt || t.title), ids = others[k];
    if (!ids) {
      var q = (/\s[-\u2013\u2014]\s/.test(t.title) ? [] : telling(String(t.artist || '').replace(/VEVO$/i, ''))).concat(telling(t.title)).join(' ');
      if (!q) throw new Error('no name to look for');
      // A music video is often longer than the song. So the length of the artist's other uploads of it counts too, and one
      // that two uploads agree on.
      var channel = function (a) { return plain(String(a || '').replace(/ - Topic$|\s*VEVO$/i, '')); }, m = t.title.match(/^(.+?)\s[-\u2013\u2014]\s/);
      var own = function (r) { return [channel(t.artist), plain(m && m[1])].indexOf(channel(r.artist)) >= 0; };
      var found = await Promise.all([searchSoundCloud(q), searchYouTube(q).catch(function () { return []; })]);
      var same = found[1].filter(function (r) { return sameSong(t, r); });
      var lengths = [t.dur].concat(same.filter(function (r) {
        return own(r) || same.some(function (o) { return o !== r && Math.abs(o.dur - r.dur) <= 1; });
      }).map(function (r) { return r.dur; }));
      var off = function (r) { return Math.min.apply(null, lengths.map(function (d) { return Math.abs(d - r.dur); })); };
      // Only the artist's own: many others have the right name and length and still sound different.
      ids = found[0].filter(function (r) { return own(r) && sameSong(t, r) && off(r) <= 3; })
        .map(function (r, i) { return {id: r.sc, n: off(r) * 10 + i}; })
        .sort(function (a, b) { return a.n - b.n; }).slice(0, 3).map(function (r) { return r.id; });
      others[k] = ids;
    }
    for (var i = 0; i < ids.length; i++) {
      try { var r = await resolveSoundCloud(ids[i]); log('"' + t.title + '" plays from SoundCloud (' + ids[i] + ') instead'); return r; }
      catch (e) { log('sc ' + ids[i] + ' instead of ' + k + ': ' + e.message); }
    }
    throw new Error('not on SoundCloud');
  }

  // For the web page, which can't get YouTube's audio: the song itself if SoundCloud gives it out, or else
  //   {tries: uploads that may be the same song, ref: address of the official 30 second preview or '', dur, title, artist}
  // Names and lengths prove nothing there, so the page compares the sound of the uploads with the preview before it plays one.
  var CHANGED = /\b(remix|rmx|remake|re ?work|refix|bootleg|mashup|flip|slowed|slow|sped|speed|reverb|nightcore|cover|covers|instrumental|karaoke|acapella|8 ?d|3 ?d|type beat|bass ?boost(ed)?|re ?bass(ed)?|sub ?woofers?|live|freestyle|parody|parodia|acoustic|piano|guitar|hardstyle|chipmunk|snippet|tribute|reaction|tutorial|mix|mixed|medley|vs|vapor ?wave|daycore|chopped|screwed|c (and )?s|re ?touch(ed)?|play ?along|backing track|re ?arrange(d|ment)?|re ?drum(med)?|reverbed|re ?imagined|version by|remodel|reprod|extended|club|afro ?house|house|techno|drill|jersey|amapiano|dnb|drum and bass|lofi|lo fi|phonk|but (it|its|if|the|you|youre|with|every|everyone|he|she|they|i|im|a|in|is|slowed|better|only|just|when|sung)|except|ai|a i|meme|breakbeat|orchestral|violin|sax|drums?|bass)\b/;
  function inFull(t) { return scLocked(t) && !scSnipped(t) && t.policy !== 'BLOCK' && t.embeddable_by === 'all' && ((t.media || {}).transcodings || []).length > 0; }
  function scLocked(t) { return scSnipped(t) || t.policy === 'BLOCK' || !scPlain(t).length; }
  // Said in a name when it's the song at another speed, with the words that go along. own: words of the song's own name ("Fast Car").
  var PACED = /\b((super|ultra|hyper|extra|over|slightly|slighty|perfectly|little|bit|kinda|a) )*(slowed|slow|slower|sped|speed|speedup|spedup|nightcore|faster|fast)( (down|up|version|ver|edit|music))*\b/g;
  var paceless = function (s, own) { return plain(s).replace(PACED, function (m) { return own && m.split(' ').some(function (w) { return own.indexOf(w) >= 0; }) ? m : ' '; }).trim(); };
  var pace = function (s, own) { var n = (plain(s).match(PACED) || []).filter(function (m) { return !own || !m.split(' ').some(function (w) { return own.indexOf(w) >= 0; }); }).join(' '); return /slow/.test(n) ? 's' : n ? 'f' : ''; };
  // The same for the song that's asked for: there it has to be in brackets, or "slowed" and "sped up" at the end.
  var BRACKET = /\s*[\(\[]([^\)\]]*)[\)\]]/g, PACE_END = /\s+((super|ultra|hyper|extra) +)?(slowed( *\+ *reverb)?|sped[ -]?up|nightcore)\s*$/i;
  var unpaced = function (s) { return String(s).replace(BRACKET, function (all, x) { return pace(x) && !telling(paceless(x)).filter(function (w) { return !/^(reverb|bass|boosted|and)$/.test(w); }).length ? '' : all; }).replace(PACE_END, '').trim(); };
  // Spotify's own preview of exactly this song, from its public player page: {url, dur}
  async function spotifyClip(id) {
    var page = await http({url: 'https://open.spotify.com/embed/track/' + id, headers: {'User-Agent': SC_UA}, timeout: 6});
    var e = JSON.parse((page.body.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/) || [])[1]).props.pageProps.state.data.entity;
    return {url: /^https:\/\/p\.scdn\.co\/mp3-preview\/\w+/.test((e.audioPreview || {}).url) ? e.audioPreview.url : '', dur: (+e.duration || 0) / 1000};
  }
  async function forPage(t) {
    var self = null, bare = String(t.title || '').replace(/[\(\[]?\s*@[\w.]{3,}\s*[\)\]]?/g, ' ').trim(); if (!t.sc) t = Object.assign({}, t, {title: spelled(bare || t.title)});
    if (t.sc) {
      self = await scGet(SC + '/tracks/' + t.sc);
      if (!scLocked(self)) return resolveSoundCloud(t.sc, null, self, t.mp3);
      t = {title: self.title, artist: (self.publisher_metadata || {}).artist || (self.user || {}).username || '', dur: self.full_duration / 1000};
    }
    var clip = /^[A-Za-z0-9]{22}$/.test(t.sid || '') ? spotifyClip(t.sid).catch(function (e) { log('spotify: ' + e.message); return null; }) : null;
    var channel = function (a) { return plain(String(a || '').replace(/ - Topic$|\s*VEVO$/i, '')); };
    // Spotify writes "Song - Slowed" and "Song - 2011 Remaster": what's behind the dash is the version, not the song.
    var tail = String(t.title).match(/^(.+?)\s[-\u2013\u2014]\s([^-\u2013\u2014]+)$/), SAME = /^((the|\d{4}|digital(ly)?|remaster(ed)?|single|album|radio|original|mono|stereo|version|edit|mix|explicit|bonus|track|deluxe|edition|main)\s*)+$/i;
    // Word by word: one big pattern for the whole tail can be made to run for minutes with a title written for that.
    var WORD = /^(?:(super|ultra|hyper|extra|over)?(slightly|slowed|slower|slow|sped|speed|spedup)|super|ultra|hyper|extra|over|up|down|nightcore|reverb|and|version|edit|remix|instrumental|acoustic|live|extended|x\d*|\d+(\.\d+)?x?)$/i;
    var isKind = function (x) { var w = x.length < 80 ? x.split(/[\s+&]+/).filter(Boolean) : []; return w.length > 0 && w.every(function (y) { return WORD.test(y); }); };
    if (tail && !self) { if (SAME.test(tail[2].trim())) t = Object.assign({}, t, {title: tail[1]}); else if (isKind(tail[2].trim())) t = Object.assign({}, t, {title: tail[1] + ' (' + tail[2].trim() + ')'}); }
    var split = String(t.title).match(/^(.+?)\s[-\u2013\u2014]\s(.+)$/), acts = String(t.artist || '').replace(/ - Topic$|\s*VEVO$/i, ''), title = t.title;
    if (split && !self) { acts = split[1]; title = split[2]; }           // "Artist - Song", put up by anyone
    acts = acts.split(/\s*(?:,|&| x | feat\.? | ft\.? )\s*/i).filter(Boolean); var by = acts[0] || '';
    title = noGuests(title).replace(/\s*[\(\[][^\)\]]*\b(official|lyrics?|audio|video|visuali[sz]er|explicit|hd|hq|4k)\b[^\)\]]*[\)\]]/gi, '').trim() || t.title;
    // base: the song's name without "slowed" and the like. speed: what the song asked for is, '' for the normal one.
    var base = telling(unpaced(title)).length ? unpaced(title) : title, speed = base === title ? '' : pace(title.slice(0, 200), telling(base));
    var need = telling(base), whos = acts.map(telling).filter(function (w) { return w.length; }), asked = plain(title); if (!need.length) throw new Error('not on SoundCloud');
    var look = function (q, from) { return scGet(SC + '/search/tracks?' + qs({q: q, limit: 50, offset: from || 0, linked_partitioning: 1})).then(function (j) { return j.collection || []; }); }, none = function () { return []; };
    // The title alone too: the artist from YouTube can be a channel name ("EminemMusic") or spelled differently on SoundCloud.
    // Labels lock their own. Copies are often named after what was done to them, or are the song over and over.
    var extras = [title].concat(self || t.whole ? [] : speed ? [by + ' ' + base, base, acts[1] && acts[1] + ' ' + title] : [by + ' ' + title + ' slowed', by + ' ' + title + ' sped up', by + ' ' + title + ' fast', by + ' ' + title + ' 1 hour loop', acts[1] && acts[1] + ' ' + title]).filter(Boolean);
    // t.wide: a second, wider look for a song the first one didn't find with the EQ (t.had: the uploads that were compared already).
    // SoundCloud gives remixes and covers first, so the plain song can be on the second page, or only come up written another way.
    var wide = t.wide && !self && !t.whole, had = wide && t.had || []; if (wide) extras = [title, by + ' ' + title + ' audio', by + ' ' + title + ' lyrics', title + ' ' + by + ' full song', by + ' ' + title + ' official', title + ' ' + by + ' mp3', by + ' ' + title + ' clean'];
    var mine = self || t.whole || wide ? Promise.resolve(null) : ownUpload(t, [channelName(t.artist)].concat(acts), function () { return firsts; }).catch(function (e) { log('own: ' + e.message); return null; });
    var firsts = Promise.all([look(by + ' ' + title)].concat(extras.map(function (q) { return look(q).catch(none); }), wide ? [look(by + ' ' + title, 50).catch(none), look(by + ' ' + title, 100).catch(none)] : []));
    var got = await firsts, seen = {};
    var asIs = got[0].concat.apply(got[0], got.slice(1)).filter(function (r) { return r.kind === 'track' && !seen[r.id] && (seen[r.id] = 1); });
    var secs = function (r) { return (r.full_duration || r.duration || 0) / 1000; };
    var has = function (l, w) { return l.every(function (x) { return w.indexOf(x) >= 0; }); };
    // The song's name is in it. byIt: one of the artists too, in the title or as whoever put it up.
    var fits = function (r) { return has(need, words(r.title + ' ' + (r.user || {}).username + ' ' + ((r.publisher_metadata || {}).artist || ''))); };
    var byIt = function (r) {
      var w = words(r.title + ' ' + (r.user || {}).username + ' ' + ((r.publisher_metadata || {}).artist || '')), joined = w.join('');
      return !whos.length || whos.some(function (who) { return has(who, w) || who.join('').length > 3 && joined.indexOf(who.join('')) >= 0; });
    };
    // Words that say it's another version, unless the song itself is called that. (Another speed isn't one: the page can undo that.)
    // A plain name can hide it too: "My edit on ...", "Live at ..." is then in the text under it.
    var says = function (r) { var u = channel((r.user || {}).username); return !acts.some(function (x) { return channel(x) === u; }) ? SAYS_OTHER.test(plain(String(r.description || '').slice(0, 300))) && !/\b(live|cover|edit|remix)\b/.test(asked) : false; };
    // "Sports Car (Tate McRae x Nelly Furtado x Timbaland)" is a mashup: more names tied together than the song has.
    var ties = function (s) { return (String(s || '').match(/\sx\s|\s\/\/\s|\bvs\b/gi) || []).length; }, most = Math.max(1, acts.length - 1, ties(t.title) + ties(t.artist));
    var isAct = function (a) { a = channel(a); return !!a && acts.some(function (x) { return channel(x) === a; }); };
    // "Jigga ft Big Sean - Dance": somebody else's version with the artist as the guest. "(big boy edition)", an uploader called "Prod. ...".
    var guest = function (r) {
      var n = plain(r.title), g = n.match(/^(.{2,40}?) (?:ft|feat|featuring) (.+)$/), in1 = function (s, w) { return telling(w).length > 0 && has(telling(w), words(s)); }, act = function (s) { return acts.some(function (a) { return in1(s, a); }); };
      return ties(r.title) > most || /\bmini ?mix\b|\bmash ?up\b/.test(n + ' ' + plain(String(r.description || '').slice(0, 300))) && !/\bmash ?up\b/.test(asked) || !!g && !act(g[1]) && act(g[2]) && !has(need, words(g[1])) || /\bedition\b/.test(n) && !/\b(deluxe|special|anniversary|expanded|standard|collectors?|collector s|complete|digital|nightcore|slowed|sped up) edition\b/.test(n) && !/\bedition\b/.test(asked) || /^prod\b/.test(plain((r.user || {}).username)) && !isAct((r.user || {}).username);
    };
    var changed = function (r) { if (says(r) || guest(r)) return true; var m, n = paceless(r.title, need), re = new RegExp(CHANGED.source, 'g'); while (m = re.exec(n)) if ((' ' + asked + ' ').indexOf(' ' + m[0] + ' ') < 0) return true; return /\bedit\b/.test(n.replace(/\bradio edit\b/g, '')) && !/\bedit\b/.test(asked); };
    // What's in its name besides the song and the artists.
    var known = need.concat.apply(need, whos), extra = function (r) { return telling(paceless(r.title, need)).filter(function (x) { return known.indexOf(x) < 0 && x !== 'and' && x !== 'x'; }).length; };
    var all = asIs.filter(function (r) { return fits(r) && !changed(r); });
    // The release itself: by the artist or the label, with nothing else in its name.
    var named = function (r) { var a = (r.publisher_metadata || {}).artist; return isAct(a) || isAct(String(a || '').split(/,|&/)[0]) || isAct((r.user || {}).username); };
    // Most label songs are there in full, but locked: only SoundCloud's own player can play them. The page uses that when nothing else has the song.
    var full = self && inFull(self) ? self : all.filter(function (r) { return inFull(r) && pace(r.title, need) === speed && (!extra(r) ? named(r) || (r.user || {}).verified && byIt(r) : named(r) && t.dur && Math.abs(secs(r) - t.dur) < 3.5); })      // "(From the Motion Picture ...)": the artist's own, and as long
      .sort(function (x, y) { var d = function (r) { return Math.abs(secs(r) - (t.dur || 0)); }; return (d(x) > 4) - (d(y) > 4) || (y.playback_count || 0) - (x.playback_count || 0); })[0];
    var whole = full ? {sc: full.id, dur: Math.round(secs(full))} : null; if (t.whole) return whole;
    var own = await mine;
    // A fan put it up on YouTube, and the title names somebody who is among the uploaders on SoundCloud: then it's their song.
    if (!own && !self) { var inTitle = asIs.map(function (r) { return (r.user || {}).username || ''; }).filter(function (n, i, l) { var k = tightly(n); return k.length > 4 && k !== tightly(title) && l.indexOf(n) === i && tightly(t.title).indexOf(k) >= 0; }); if (inTitle.length) own = await ownUpload(t, inTitle, function () { return firsts; }).catch(function (e) { log('own: ' + e.message); return null; }); }
    var theirs = async function () { if (own) try { var o = await resolveSoundCloud(own.id, null, own, t.mp3); o.from = own.id; return o; } catch (e) { log('own ' + own.id + ': ' + e.message); } own = null; return null; }, o;
    if (own && (own.user || {}).verified && (o = await theirs())) return o;
    clip = await clip; var real = clip && clip.dur || 0;
    var release = self || all.filter(function (r) { return !extra(r) && pace(r.title, need) === speed && (!real || Math.abs(secs(r) - real) < real * .03) && (scLocked(r) ? named(r) || (r.user || {}).verified && byIt(r) : named(r) && (r.user || {}).verified); })
      // The one as long as the song (a radio edit or a remix with a guest can have the same name), then one with a preview.
      .sort(function (x, y) { var d = function (r) { return Math.abs(secs(r) - (t.dur || 0)); }, far = function (r) { return t.dur && d(r) > 4 ? 1 : 0; }, shut = function (r) { return scLocked(r) && !scSnipped(r) ? 1 : 0; }; return far(x) - far(y) || shut(x) - shut(y) || d(x) - d(y); })[0];
    // Anybody can take a famous name. So where there's an official release, their upload has to sound like it, as all others do.
    var fans = function (r) { return (r.user || {}).followers_count || 0; };
    if (own && !clip && (!release || release.user.id === own.user.id || !release.user.verified && fans(release) <= fans(own)) && (o = await theirs())) return o;
    if (release && !scLocked(release)) { var r = await resolveSoundCloud(release.id, null, release, t.mp3); r.from = release.id; return r; }
    var dur = real || (release ? secs(release) : 0), ref = '';
    if (release && scSnipped(release)) {
      var x = scPlain(release).sort(function (a, b) { return ((b.format || {}).protocol === 'progressive' ? 1 : 0) - ((a.format || {}).protocol === 'progressive' ? 1 : 0); })[0];
      if (x && (x.format || {}).protocol === 'progressive') try { ref = (await scGet(x.url + (x.url.indexOf('?') < 0 ? '?' : '&') + qs({track_authorization: release.track_authorization || ''}))).url || ''; } catch (e) { log('preview: ' + e.message); }
    }
    // The page compares each of these with the official preview, so a wrong one costs time, not the song. Best chances first:
    // as long as the song really is, then the same version at another length, then long ones that may hold the song.
    var open = all.filter(function (r) { return !scLocked(r) && r !== release && secs(r) > 30 && secs(r) < 3700 && had.indexOf(r.id) < 0; }), len = dur || t.dur || 0;
    var off = function (r) { return len ? Math.abs(secs(r) - len) / len : 1; }, heard = function (r) { return (r.playback_count || 0) / (1 + extra(r)); };
    var near = function (r) { return off(r) <= .02; };
    var points = function (r) { return (near(r) ? 0 : 4) + (byIt(r) ? 0 : 2) + (pace(r.title, need) === speed ? 0 : 1); };
    var ranked = open.filter(function (r) { return near(r) ? byIt(r) || !extra(r) : byIt(r) && pace(r.title, need) === speed && secs(r) >= (dur ? dur * .93 : 60); })
      .sort(function (x, y) { return points(x) - points(y) || heard(y) - heard(x); });
    if (own) ranked = [own].concat(ranked.filter(function (r) { return r.id !== own.id; }));
    var picks = ranked.slice(0, 10).concat(ranked.slice(10).filter(function (r) { return dur && secs(r) > dur * 1.5; }).slice(0, 4));
    // The same song at another speed, and nothing else done to it: the page plays it back at the right one if it's the same recording.
    var paced = !dur ? [] : open.filter(function (r) { var k = dur / secs(r); return k > .6 && k < 1.67 && off(r) > .015 && (byIt(r) || !extra(r)) && (speed || pace(r.title, need)) && picks.slice(0, 4).indexOf(r) < 0; })
      .sort(function (x, y) { return byIt(y) - byIt(x) || extra(x) - extra(y) || (y.playback_count || 0) - (x.playback_count || 0); }).slice(0, 8);
    // As a last resort also those with some reverb on top ("slowed + reverb"). The page takes one only when it hardly hears a difference.
    if (paced.length < 8 && dur && !speed) { var dry = function (r) { return Object.assign({}, r, {title: String(r.title).replace(/reverb(ed)?/gi, ' ')}); };
      paced = paced.concat(asIs.filter(function (r) { var k = dur / secs(r); return /reverb/i.test(r.title) && !/reverb/i.test(title) && fits(r) && byIt(r) && !changed(dry(r)) && !scLocked(r) && had.indexOf(r.id) < 0 && k > .6 && k < 1.67 && extra(dry(r)) < 2 && paced.indexOf(r) < 0 && picks.indexOf(r) < 0; })
        .sort(function (x, y) { return (y.playback_count || 0) - (x.playback_count || 0); }).slice(0, 3).map(function (r) { return Object.assign({}, r, {wet: true}); })); }
    var usable = async function (l) { return (await Promise.all(l.map(function (r) {
      return resolveSoundCloud(r.id, null, r, t.mp3).then(function (o) { return o.secs ? Object.assign({sc: r.id, dur: o.dur, parts: o.parts, secs: o.secs, by: (r.user || {}).id, named: whos.length > 0 && byIt(r), more: extra(r)}, r.wet ? {wet: true} : {}, /96k|64k/.test(o.via || '') ? {low: true} : {}) : null; }, function (e) { log('sc ' + r.id + ': ' + e.message); return null; });
    }))).filter(Boolean); };
    // Of uploads that are as likely, those with the better sound file first (160 instead of 96 kbit/s).
    var clear = function (l, kind) { return l.map(function (x, i) { return [kind(x), x.low ? 1 : 0, i, x]; }).sort(function (a, b) { return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]; }).map(function (x) { return x[3]; }); };
    var two = await Promise.all([usable(picks), usable(paced)]), tries = clear(two[0], function (x) { return own && x.sc === own.id ? 0 : len && Math.abs(x.dur - len) / len <= .02 ? 1 : 2; }); two[1] = clear(two[1], function (x) { return x.wet ? 1 : 0; });
    return {tries: tries, slow: two[1], same: ref ? [] : await sameNames(asIs.filter(function (r) { return !guest(r); }), acts, title, dur || t.dur || 0, tries, t.mp3), ref: ref, clip: clip && clip.url || '', dur: Math.round(dur * 10) / 10, title: title, artist: by, acts: acts, whole: whole};
  }

  // Whoever put the song on YouTube often has it on SoundCloud too, under the same name. So their page there is looked through:
  // it's the song when the words that matter are the same and it's as long. Words that are in many of their titles ("type beat",
  // a producer's tag) don't say which song it is, and neither do guests, but a number does (pt 2), and so does the kind of version.
  var channelName = function (a) { return String(a || '').replace(/ - Topic$|\s*VEVO$/i, '').trim(); };
  var ALIKE = /\b(slowed|slower|slow|sped|speed ?up|nightcore|reverb(ed)?|instrumental|acapella|live|cover|8 ?d|acoustic|clean|loop(ed)?|hours?|snippet|preview|teaser|extended|remix|mashup|part|pt|no tags?)\b/g;
  var NEUTRAL = /^(remix|rmx|mix|mixx|mash|mashup|edit|flip|bootleg|type|beat|jersey|club|jerseyclub|x|and)$/;
  // Is it a remix? "Gimme More - Jersey Club" is one without saying so, a plain name isn't.
  var remixed = function (s) { s = plain(s).replace(/\bradio edit\b/g, ' '); return /\b(remix|rmx|flip|bootleg|mash ?up|edit)\b/.test(s) ? 2 : /\b(jersey ?club|hoodtrap|mylancore|krushclub|techno|hardstyle|tekk?|drill|dnb|\w+mixx?|\w+rmx)\b/.test(s) ? 1 : 0; };
  var tightly = function (s) { return plain(s).replace(/ /g, ''); };
  // The accounts with just this name, the best known one first, and what they put up. Kept for a while: a search and a
  // playlist ask for the same people again and again.
  var known = new Map();
  function accounts(name) {
    var k = tightly(name), had = known.get(k); if (had && Date.now() - had.on < 6e5) return had.p;
    var p = (async function () {
      var j = await scGet(SC + '/search/users?' + qs({q: name, limit: 12, offset: 0, linked_partitioning: 1}));
      var l = (j.collection || []).filter(function (u) { return u.track_count > 0 && (tightly(u.username) === k || tightly(u.permalink) === k); }).sort(function (a, b) { return (b.followers_count || 0) - (a.followers_count || 0); }).slice(0, 3);
      return Promise.all(l.map(function (u) { return scGet(SC + '/users/' + u.id + '/tracks?limit=200&linked_partitioning=1').then(function (j) { return j.collection || []; }).catch(function () { return []; }).then(function (l) { return {u: u, l: l}; }); }));
    })();
    p.catch(function () { known.delete(k); }); known.set(k, {p: p, on: Date.now()}); if (known.size > 80) known.delete(known.keys().next().value);
    return p;
  }
  async function ownUpload(t, whos, found) {
    whos = whos.filter(function (x, i, l) { return tightly(x).length > 1 && l.map(tightly).indexOf(tightly(x)) === i; }).slice(0, 3); if (!whos.length || !t.dur) return null;
    var people = [].concat.apply([], await Promise.all(whos.map(function (w) { return accounts(w).catch(function () { return []; }); }))).filter(function (x, i, l) { return l.findIndex(function (y) { return y.u.id === x.u.id; }) === i; }).slice(0, 4);
    var more = people.length ? [].concat.apply([], await found().catch(function () { return []; })) : [], best = null;
    people.forEach(function (x) {
      var l = x.l.concat(more.filter(function (r, i) { return (r.user || {}).id === x.u.id && !x.l.some(function (y) { return y.id === r.id; }) && more.findIndex(function (y) { return y.id === r.id; }) === i; }));
      var hit = theirSong(t, x.u, l); if (hit && (!best || hit.points < best.points)) best = hit;
    });
    return best && best.r;
  }
  // For the search: which of these songs from YouTube are on SoundCloud, put up by the same person (or by the one that a fan
  // names in the title)? Gives [[YouTube id, song]].
  async function twinsOf(l) {
    var names = l.map(function (t) { return channelName(t.artist); }).filter(function (x, i, a) { return tightly(x).length > 2 && a.map(tightly).indexOf(tightly(x)) === i; }).slice(0, 6);
    var there = await Promise.all(names.map(function (n) { return accounts(n).then(function (p) { return p[0] || null; }, function () { return null; }); })), out = [];
    l.forEach(function (t) {
      var best = null, by = tightly(channelName(t.artist)), title = tightly(t.title);
      there.forEach(function (x, i) {
        var n = tightly(names[i]); if (!x || n !== by && !(n.length > 4 && title.indexOf(n) >= 0)) return;
        var hit = theirSong(t, x.u, x.l); if (hit && hit.off <= (x.u.verified ? 5 : 3) && (!best || hit.points < best.points)) best = hit;
      });
      if (best) out.push([t.yt, scItem(best.r)]);
    });
    return out;
  }
  // The song t among what somebody (u) has put up (l): {r, off: seconds apart, points: fewer is better}, or null.
  function theirSong(t, u, l) {
      var best = null, all4 = [u.username, channelName(t.artist)], who = all4.map(tightly);
      // "(rio) prodbyCyn", "ATLXS & DJ FKU": the people's own names in a title don't say which song it is.
      var gone = function (title) { var x = tightly(title); return [].concat.apply([], all4.filter(function (n) { return tightly(n).length > 4 && x.indexOf(tightly(n)) >= 0; }).map(words)); };
      var kind = function (s) { return (plain(s).match(ALIKE) || []).map(function (x) { return x.replace(/^part$/, 'pt').replace(/^(slower|slow)$/, 'slowed').replace(/^speed ?up$/, 'sped').replace('reverbed', 'reverb').replace('looped', 'loop'); }).filter(function (x) { return x !== 'remix' && x !== 'mashup' && x !== 'extended'; }).filter(function (x, i, a) { return a.indexOf(x) === i; }).sort().join(); };
      var count = {}, all = l.map(function (r) { var w = telling(r.title); w.filter(function (x, i) { return w.indexOf(x) === i; }).forEach(function (x) { count[x] = (count[x] || 0) + 1; }); return {r: r}; });
      var usual = function (w) { return count[w] > 2 && count[w] > l.length * .12; }, tell = function (w) { return w.filter(function (x) { return !usual(x); }); }, nums = function (w) { return w.filter(function (x) { return /^\d{1,2}$/.test(x); }).sort().join(); };
      var within = function (a, b) { return a.every(function (w) { return b.indexOf(w) >= 0; }); }, equal = function (a, b) { return a.length > 0 && b.length > 0 && (within(a, b) && within(b, a) || a.join('') === b.join('')); };       // "jerseyclub" is "jersey club"
      // A title in its parts: all of it, the song's own name (nothing in brackets, no guests), that without "Artist - ", and what's in brackets.
      var parts = function (title) {
        var s = String(title).replace(/(\b(?:pt|part))\.?\s*(\d)/gi, '$1 $2'), out = s.replace(/[\(\[][^\)\]]*[\)\]]/g, ' '), side = (s.match(/[\(\[][^\)\]]*[\)\]]/g) || []).join(' ').replace(/[\(\)\[\]]/g, ' ');
        var off = gone(title), w = function (x, all) { var y = telling(x).filter(function (v) { return who.indexOf(v) < 0 && off.indexOf(v) < 0 && !NEUTRAL.test(v); }), z = tell(y); if (!y.length && all) y = telling(x); return z.length || !all ? z : y; }, cut = out.split(/\s[-\u2013\u2014]\s/);
        return {all: w(s, 1), names: [w(out, 1)].concat(cut.length > 1 ? [w(cut.slice(1).join(' '), 1)] : []).filter(function (x) { return x.length; }), side: w(side), sure: w(s).length > 0};
      };
      var A = parts(t.title), k = kind(t.title); if (!A.all.length) return null;
      all.forEach(function (x) {
        var d = Math.abs((x.r.full_duration || x.r.duration || 0) / 1000 - t.dur + .5); if (x.r.kind !== 'track' || scLocked(x.r) || d > 5 || kind(x.r.title) !== k || Math.abs(remixed(x.r.title) - remixed(t.title)) > 1) return;
        var B = parts(x.r.title), same = equal(A.all, B.all); if (nums(A.all) !== nums(B.all)) return;
        // Not quite the same name: something else in brackets (but not two different remixes), or a few words more with two that
        // say which song it is in both. Then the length has to be right as well.
        var few = A.all.length < B.all.length ? A.all : B.all, lot = few === A.all ? B.all : A.all, near = A.sure && B.sure && few.length > 1 && within(few, lot) && lot.length <= few.length + 3;
        var alike = !same && d <= 1.6 && near || !same && d <= (A.names[0] && A.names[0].length > 1 ? 3 : 1.6) && A.names.some(function (a) { return B.names.some(function (b) { return equal(a, b); }); }) && (!A.side.length || !B.side.length || A.side.some(function (w) { return B.all.indexOf(w) >= 0; }) || B.side.some(function (w) { return A.all.indexOf(w) >= 0; }));
        if (!same && !alike) return;
        var points = (same ? 0 : 10) + d - (plain(x.r.title) === plain(t.title) ? 3 : 0); if (!best || points < best.points) best = {points: points, off: d, r: x.r};
      });
      return best;
  }

  // Uploads for a song that may have no official preview: [{sc, dur, by: account, name, near, parts, secs}]. near: named just
  // like the song that was asked for, with the same words for its version (slowed, remix...), and just as long. The others
  // are the same song by name at any speed. The page compares their sound, and that decides (vote in host.js).
  var SPEED = /^(slowed|slow|slower|sped|speed|speedup|spedup|up|faster|reverb|reverbed|nightcore|extended|super|ultra|over|extra|\d{1,3}x|x\d|0|down)$/;
  var STYLE = /^(brazilian|brazil|phonk|funk|phonkbr|automotivo|gym|drift)$/;
  var SAYS_NOTHING = /^(unreleased|leak|leaked|new|cdq|og|ost|soundtrack|mp3|m4a|wav|prod|by|the|and|with|to|a|best|perfect|perfectly|perfection|tik ?tok|visuals?|reupload|remastered|w|in|desc|loud|quality|high|hz|432|x|vs)$/;
  async function sameNames(all, acts, title, dur, have, mp3) {
    var list = function (s) { return telling(String(s || '').normalize('NFKC')).filter(function (w) { return !SAYS_NOTHING.test(w); }); }, slow = function (w) { return !SPEED.test(w); };
    var kind = function (s) { var p = ' ' + plain(String(s || '').normalize('NFKC')) + ' '; return (/ (slow|slowed|slower) /.test(p) ? 's' : '') + (/ (sped|speed|speedup|spedup|faster|nightcore) /.test(p) ? 'f' : '') + (/ (reverb|reverbed) /.test(p) ? 'r' : ''); };
    // Fans add the style ("[Brazilian Phonk]"). It says nothing about which song it is, as long as two other words do.
    var need = list(title), song = need.filter(slow), core = song.filter(function (w) { return !STYLE.test(w); }); if (core.length > 1) song = core;
    var whos = acts.map(list).filter(function (w) { return w.length; }), what = kind(title), known = need.concat.apply(need, whos); if (!song.length || !dur) return [];
    var l = all.filter(function (r) {
      if (r.kind !== 'track' || scLocked(r)) return false;
      var user = (r.user || {}).username, its = list(r.title), there = its.concat(list(user), list((r.publisher_metadata || {}).artist)), joined = there.join('');
      // On YouTube the "artist" is often just a fan's channel. So a name of two words will do if the upload is just as long: the
      // sound decides (vote), and it takes two people with the same recording. "Whoever - Song" is fine then too.
      var long = Math.abs((r.full_duration || r.duration || 0) / 1000 - dur + .5) <= 1.6 && song.length > 1, cut = String(r.title).split(/\s[-\u2013\u2014]\s/), back = CHANGED.test(plain(cut[0])) ? '' : cut.slice(1).join(' - ');
      var plainly = function (l) { return l.every(function (w) { return SPEED.test(w) || known.indexOf(w) >= 0 || core.length > 1 && STYLE.test(w); }); };
      return song.every(function (w) { return there.indexOf(w) >= 0; }) && (plainly(its) || long && back && song.every(function (w) { return list(back).indexOf(w) >= 0; }) && plainly(list(back)))
        && (long || !whos.length || whos.some(function (who) { return who.every(function (w) { return there.indexOf(w) >= 0; }) || joined.indexOf(who.join('')) >= 0; }) || song.length > 2);
    }).map(function (r) { var d = (r.full_duration || r.duration || 0) / 1000; return {r: r, dur: d, near: Math.abs(d - dur + .5) <= 1.6 && kind(r.title) === what, heard: r.playback_count || 0}; })
      .sort(function (a, b) { return b.heard - a.heard; });
    var near = l.filter(function (x) { return x.near; }).slice(0, 4); if (!near.length) return [];
    var rest = l.filter(function (x) { return !x.near && x.dur > dur * .5 && x.dur < dur * 2; }).slice(0, 4);
    return (await Promise.all(near.concat(rest).map(function (x) {
      var o = have.filter(function (h) { return h.sc === x.r.id; })[0];
      return (o ? Promise.resolve(o) : resolveSoundCloud(x.r.id, null, x.r, mp3)).then(function (o) { return o.secs ? {sc: x.r.id, dur: o.dur, by: (x.r.user || {}).id, name: (x.r.user || {}).username || '', near: x.near, parts: o.parts, secs: o.secs} : null; }, function () { return null; });
    }))).filter(Boolean);
  }

  /* ----------------------------- SoundCloud ---------------------------- */
  var SC = 'https://api-v2.soundcloud.com';
  var SC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15';
  var scId = null, scIdP = null, scAt = 0, scLast = null;                 // scLast: the last one that was found. SoundCloud's page comes empty at times, and it still works then

  var scNo = null;         // SoundCloud's page came without one: not everybody's next question needs to read it all again
  function scClientId(refresh) {
    if (scNo && Date.now() - scNo.at < 2e4) return Promise.reject(scNo.e);
    if (refresh) { scId = null; scIdP = null; }
    if (scId) return Promise.resolve(scId);
    if (scIdP) return scIdP;
    scIdP = (async function () {
      var pages = ['https://soundcloud.com/', 'https://soundcloud.com/discover'], why = [], read = 0;
      for (var p = 0; p < pages.length; p++) {
        var page = '', tried = 0;
        try { page = await getText(pages[p], {'User-Agent': SC_UA}, 15); } catch (e) { why.push(e.message); continue; }
        if (page.length > 1000) read++;
        // The page itself says it; only if it doesn't, look through its scripts (several MB).
        var c = page.match(/"hydratable":"apiClient","data":\{[^}]*"id":"([0-9a-zA-Z]{32})"/);
        if (c) { scAt = Date.now(); return scId = scLast = c[1]; }
        var srcs = [], re = /<script[^>]+src="([^"]+)"/g, m;
        while ((m = re.exec(page))) if (/sndcdn\.com/.test(m[1])) srcs.push(m[1]);
        srcs.reverse();
        for (var i = 0; i < srcs.length; i++) {
          try {
            var js = await getText(srcs[i], {'User-Agent': SC_UA}, 15); tried++;
            c = js.match(/client_id\s*:\s*"([0-9a-zA-Z]{32})"/) || js.match(/client_id=([0-9a-zA-Z]{32})/);
            if (c) { scAt = Date.now(); return scId = scLast = c[1]; }
          } catch (e) {}
        }
        why.push(page.length + ' characters, ' + tried + ' of ' + srcs.length + ' scripts, "' + ((page.match(/<title>([^<]*)/) || [])[1] || page.slice(0, 60)) + '"');
      }
      if (scLast) { scAt = Date.now(); return scId = scLast; }
      var e = new Error('SoundCloud client id not found (' + why.join('; ') + ')'); if (read) scNo = {at: Date.now(), e: e};
      throw e;
    })();
    scIdP.catch(function () { scIdP = null; });
    return scIdP;
  }
  var scRe = 0;
  async function scGet(url) {
    for (var attempt = 0; attempt < 2; attempt++) {
      var id = await scClientId(attempt > 0 && scId === id);         // several requests refused at once: one new id is enough
      var r = await http({url: url + (url.indexOf('?') < 0 ? '?' : '&') + 'client_id=' + id, headers: {'User-Agent': SC_UA, Origin: 'https://soundcloud.com'}, timeout: 15});
      if (r.status === 401 || r.status === 403) { var now = Date.now(); if (scId === id && (r.status === 403 ? now - scAt < 6e4 : now - scRe < 1e4)) break; if (r.status === 401 && attempt === 0) scRe = now; continue; }      // 403 with an id this new: it's the song that's refused. 401: one new id in 10 seconds is enough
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
      dur: preview ? 30 : Math.round((t.full_duration || t.duration || 0) / 1000), full: !preview,
      heard: t.playback_count || 0, known: !!(t.user || {}).verified};
  }
  async function searchSoundCloud(q, page) { return scList(await scGet(SC + '/search/tracks?' + qs({q: spelled(q), limit: 40, offset: 40 * (page || 0), linked_partitioning: 1}))); }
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
    parts.secs = map ? (m3u.match(/#EXTINF:[\d.]+/g) || []).map(function (x) { return +x.slice(8); }) : null;    // how long each piece is, for the web page
    if (!map) parts.len = (m3u.match(/#EXTINF:[\d.]+/g) || []).map(function (x) { return +x.slice(8); });
    return parts;
  }
  // cut: an upload that's only there as MP3 is given in pieces too, with '' in the place where MP4 has its head.
  async function resolveSoundCloud(id, want, t, cut) {
    t = t && t.media && t.track_authorization ? t : await scGet(SC + '/tracks/' + id);
    var tc = scPlain(t);
    // Label releases: SoundCloud gives other apps only a preview, or nothing. The whole song may be on YouTube.
    if (want && want.full !== false && (scSnipped(t) || !tc.length)) { var alt = await elsewhere(want, '', want.skip); if (alt) return alt; }
    // Best sound first. A long mix comes in pieces when it can, so it starts before all of it is here.
    var long = (t.full_duration || t.duration || 0) > 6e5;
    var rank = function (x) {
      var p = (x.format || {}).protocol, mime = (x.format || {}).mime_type || '', one = p === 'progressive';
      var r = /mp4|aac/.test(mime) ? (/96k|64k/.test(x.preset || '') ? 4 : 0) : /mpeg/.test(mime) ? 2 : 9;
      if (r < 9 && one === (long || !!cut && r === 2)) r++;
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
        if (cut && mp3 && parts.len && parts.len.length === parts.length) { parts.secs = parts.len; parts.unshift(''); }
        return {parts: parts, secs: parts.secs || undefined, headers: {'User-Agent': SC_UA}, ext: mp3 ? 'mp3' : 'mp4', dur: (t.full_duration || t.duration || 0) / 1000, via: 'sc-' + x.preset};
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
      if (/^https:\/\/(open\.spotify\.com|(www\.|m\.)?soundcloud\.com)\/./i.test(r.url || '')) url = r.url;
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
    pl.tracks.forEach(function (t) { if (t.title) have[t.id] = t; else if (need.length < 1000) need.push(t.id); });      // SoundCloud's own limit is 500 songs in a playlist
    var asks = [];
    for (var i = 0; i < need.length; i += 50) {
      var a = {ids: need.slice(i, i + 50).join(',')};
      if (pl.secret_token) { a.playlistId = pl.id; a.playlistSecretToken = pl.secret_token; }
      asks.push(SC + '/tracks?' + qs(a));
    }
    for (i = 0; i < asks.length; i += 6) (await Promise.all(asks.slice(i, i + 6).map(scGet))).forEach(function (l) { l.forEach(function (t) { have[t.id] = t; }); });
    return pl.tracks.map(function (t) { return have[t.id]; });
  }

  // The YouTube video that is this song: the right words and length, and not a live, cover or sped-up version of it.
  /*spell*/
  // One song, spelled differently: YouTube often has "Sh*t", "F**k" or "B!tch" where SoundCloud has the word itself, and names
  // are written like "Dumb3r" or "A$AP". This gives the plain word, so both are the same. A star that hides an unknown word: left out.
  var HIDDEN = 'shit fuck bitch nigga ass hoe pussy dick fucking fuckin fucked fucker bullshit bitches niggas hoes shitty shittin motherfucker motherfuckin motherfucking motherfuckers whore whores damn cunt cock cum tits slut sluts sex sexy porn asshole asses dicks fucks shits kill killer killing killed kills suicide suicidal murder dead death die gun guns drug drugs weed coke crack cocaine heroin meth molly xanax percocet perc percs blunt rape hell bastard faggot retard retarded'.split(' ');
  // "BAND4BAND", "Love4Ever", "One4Me": there the 4 is a word, not an A. ("Bec4me" isn't one of them.)
  function isFor(a, b) { a = a.toLowerCase(); b = b.toLowerCase(); return a === b || a.length > 1 && /[aeiouy]/.test(a) && a !== 'bec' && /^(me|u|you|ya|us|him|her|it|ever|eva|life|love|real|that|this|your|my|money|nothing|free|bed|christmas|hire|sale)$/.test(b); }
  function spelled(s) {
    s = String(s || ''); if (!/[*$!@#%\u0024]|\d/.test(s) && !/[a-z]x[a-z]|sht|fck|btch|fuk/i.test(s)) return s;
    return s.replace(/[\p{L}\d*$!@#%]+/gu, function (w) {
      var core = w; if (/^[@#]/.test(w) || /^\p{L}([*]\p{L})+$/u.test(w)) return w;             // a handle, a tag, M*A*S*H
      core = core.replace(/^\*+|!+$/g, ''); if (/^\p{L}{4,}\*+$/u.test(core)) core = core.replace(/\*+$/, '');      // "*slowed*": only decoration
      var hid = /\p{L}[*#%]+|\p{L}[!@$]+\p{L}/u.test(core), low = core.toLowerCase();
      if (hid) {
        var re = function (one) { return new RegExp('^' + low.replace(/[*#%]+|[$]|!|@/g, function (x) { return x === '$' ? 's' : x === '!' ? 'i' : x === '@' ? 'a' : one ? '[a-z]{' + x.length + '}' : '[a-z]{1,8}'; }) + '$'); };
        var a = re(true), b = re(false), hit = HIDDEN.filter(function (x) { return a.test(x); })[0] || HIDDEN.filter(function (x) { return b.test(x); })[0];
        if (hit) return hit; if (/[*]/.test(core)) return ' ';
      }
      low = {bxtch: 'bitch', btch: 'bitch', biatch: 'bitch', sht: 'shit', shxt: 'shit', fck: 'fuck', fxck: 'fuck', fuk: 'fuck', phuck: 'fuck', fckin: 'fuckin', fxckin: 'fuckin', fcking: 'fucking', nxgga: 'nigga', dxck: 'dick', pxssy: 'pussy'}[low]; if (low) return low;
      return core.replace(/\$+(?=\p{L})|(\p{L})\$+/gu, function (x, l) { return (l || '') + x.replace(/[^$]/g, '').replace(/\$/g, 's'); }).replace(/(\p{L})!(?=\p{L})/gu, '$1i').replace(/(\p{L})@(?=\p{L})/gu, '$1a')
        .replace(/(\p{L})([013457])(?=\p{L})/gu, function (x, l, d, at, all) { return d === '4' && isFor(all.slice(0, at + 1), all.slice(at + 2)) ? x : l + {0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't'}[d]; });
    });
  }
  /*spell end*/
  var plain = function (s) { return spelled(String(s || '').normalize('NFKD')).toLowerCase().replace(/[\u0300-\u036f'’`]/g, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); };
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
  async function matches(a, not) {
    var best = {}, top = 0, qsTried = [String(a.artist).split(',').slice(0, 2).join(' ') + ' ' + a.title, a.title + ' ' + String(a.artist).split(',')[0] + ' audio'];
    for (var i = 0; i < qsTried.length && top < 85; i++) {
      (await searchYouTube(qsTried[i])).filter(function (r) { return r.yt !== not; }).slice(0, 12).forEach(function (r, k) { var n = score(a, r) - k * .7; top = Math.max(top, n); if (!best[r.yt] || n > best[r.yt].n) best[r.yt] = {n: n, r: r}; });
    }
    return Object.keys(best).map(function (k) { return best[k]; }).filter(function (m) { return m.n >= 55; }).sort(function (x, y) { return y.n - x.n; });
  }
  async function match(a) {
    var m = (await matches(a))[0];
    return m ? Object.assign({}, m.r, {title: a.title, artist: a.artist || m.r.artist}) : null;
  }

  /* --------------------- artists, albums and playlists -------------------- */
  // What the artist and playlist pages show, from YouTube Music and SoundCloud. A card stands for one of them:
  //   {kind: artist | album | playlist, id, name, art, type, by, info, pop}      pop: about how many people listen to it
  // An id starts with yt: or sc:. Behind it: an artist's or album's page, or a playlist's own id.
  var YTM = {clientName: 'WEB_REMIX', clientVersion: '1.20260708.03.00', hl: 'en', gl: 'US'};
  var KINDS = {MUSIC_PAGE_TYPE_ARTIST: 'artist', MUSIC_PAGE_TYPE_ALBUM: 'album', MUSIC_PAGE_TYPE_PLAYLIST: 'playlist'};
  var FILTERS = {artist: ['EgWKAQIgAWoMEA4QChADEAQQCRAF'], album: ['EgWKAQIYAWoMEA4QChADEAQQCRAF'],
    playlist: ['EgeKAQQoADgBagwQDhAKEAMQBBAJEAU=', 'EgeKAQQoAEABagwQDhAKEAMQBBAJEAU=']};      // YouTube Music's own, and everyone's
  function ytMusic(path, body) {
    return postJson(YT + '/youtubei/v1/' + path + '?prettyPrint=false', Object.assign({context: {client: YTM}}, body),
      {'X-YouTube-Client-Name': '67', 'X-YouTube-Client-Version': YTM.clientVersion, Origin: 'https://music.youtube.com', 'User-Agent': SC_UA});
  }
  var browseOf = function (x) { return ((x || {}).navigationEndpoint || {}).browseEndpoint || {}; };
  var kindOf = function (b) { return KINDS[((b.browseEndpointContextSupportedConfigs || {}).browseEndpointContextMusicConfig || {}).pageType]; };
  var thumb = function (o) { var t = collect(o, 'thumbnails', [])[0] || []; return (t[t.length - 1] || {}).url || ''; };
  var brief = function (n) {
    var b = n >= 999.5e6 ? [1e9, 'B'] : n >= 999.5e3 ? [1e6, 'M'] : n >= 1e3 ? [1e3, 'K'] : [1, ''], x = (n || 0) / b[0];
    return x.toFixed(b[0] >= 1e6 && x < 9.95 ? 1 : 0).replace(/\.0$/, '') + b[1];
  };
  var same = function (a, b) { a = plain(a).replace(/ /g, ''); return !!a && a === plain(b).replace(/ /g, ''); };

  // text: "Album • Drake • 2011", "Artist • 197M monthly audience", "eric wilkerson • 11K views", "2025"
  function card(kind, id, name, art, text) {
    var c = {kind: kind, id: id, name: name, art: art, type: {artist: 'Artist', album: 'Album', playlist: 'Playlist'}[kind], by: '', info: '', pop: 0};
    var p = String(text || '').split(' • ').map(function (s) { return s.trim(); }).filter(Boolean);
    if (/^(artist|album|single|ep|playlist|chart)$/i.test(p[0] || '')) { if (kind === 'album') c.type = p[0]; p.shift(); }
    p.forEach(function (s) {
      var n = s.match(/^([\d.,]+)\s*([KMB]?)\s+(views?|songs?|tracks?|subscribers?|monthly \w+)$/i);
      if (n) { c.info = s; if (!/song|track/i.test(n[3])) c.pop = parseFloat(n[1].replace(/,/g, '')) * ({K: 1e3, M: 1e6, B: 1e9}[n[2].toUpperCase()] || 1); }
      else if (/^(19|20)\d\d$/.test(s)) c.info = s;
      else if (!c.by) c.by = s;
    });
    if (kind === 'playlist' && c.by === 'YouTube Music') c.pop = 5e6;
    return c;
  }
  function ytId(b) { return 'yt:' + String(b.browseId).replace(/^VL/, ''); }
  function columns(r) { return (r.flexColumns || []).map(function (f) { return (f.musicResponsiveListItemFlexColumnRenderer || {}).text || {}; }); }
  function withList(c, r) { var l = c.kind === 'album' && collect(r, 'playlistId', []).filter(function (x) { return /^OLAK5uy_/.test(x); })[0]; if (l) c.list = l; return c; }    // an album's playlist id, which other servers know too
  function rowCard(r) { var b = browseOf(r), k = kindOf(b), c = columns(r); return k ? withList(card(k, ytId(b), txt(c[0]), thumb(r.thumbnail), txt(c[1])), r) : null; }
  function tileCard(r) { var b = browseOf(r), k = kindOf(b); return k ? withList(card(k, ytId(b), txt(r.title), thumb(r.thumbnailRenderer), txt(r.subtitle)), r) : null; }
  var onlyOnce = function () { var seen = {}; return function (c) { return c && !seen[c.id || c.key] && (seen[c.id || c.key] = true); }; };

  // A song in a list of YouTube Music. Its columns: title, artists, then plays and album in some lists.
  function rowSong(r, by) {
    var c = columns(r), w = (((((c[0] || {}).runs || [])[0] || {}).navigationEndpoint) || {}).watchEndpoint || {}, id = (r.playlistItemData || {}).videoId || w.videoId;
    if (!id) return null;
    var f = (((r.fixedColumns || [])[0] || {}).musicResponsiveListItemFixedColumnRenderer || {}).text;
    var t = ytItem(id, txt(c[0]), txt(c[1]).split(' • ')[0] || by || '', parseTime(txt(f)));
    c.slice(1).forEach(function (x) { var m = txt(x).match(/[\d.,]+[KMB]? (?:plays|views)$/); if (m) t.plays = m[0]; });
    var v = ((w.watchEndpointMusicSupportedConfigs || {}).watchEndpointMusicConfig || {}).musicVideoType;
    if (!v || /UGC/.test(v)) t.raw = true;            // somebody's upload: its title may still need tidying up
    return t;
  }
  function tileSong(r) {
    var w = ((r.navigationEndpoint || {}).watchEndpoint || {}).videoId; if (!w) return null;
    var p = txt(r.subtitle).split(' • '), t = ytItem(w, txt(r.title), p[0], 0);
    if (/views$/.test(p[1] || '')) t.plays = p[1];
    t.raw = true; return t;
  }
  // Some words of a song's lyrics: the songs that YouTube Music thinks of, from its whole search and from its songs only.
  // kind: song (from its catalogue) or video, top: its best answer. The page works out which one is meant (guessSong).
  async function lyricSongs(q) {
    var js = await Promise.all([ytMusic('search', {query: q}), ytMusic('search', {query: q, params: 'EgWKAQIIAWoMEA4QChADEAQQCRAF'}).catch(function () { return null; })]), out = [];
    var add = function (id, title, sub, extra, only) {
      var p = String(sub || '').split(' • ').map(function (s) { return s.trim(); }), k = /^(song|video|artist|album|single|ep|playlist|profile|episode|podcast)$/i.test(p[0]) ? p.shift().toLowerCase() : only ? 'song' : '';
      if (!id || !/^(song|video)$/.test(k)) return;
      var t = ytItem(id, title, p[0], parseTime(p.filter(function (s) { return /^\d+(:\d\d)+$/.test(s); })[0] || '')), n = (p.join(' ') + ' ' + extra).match(/[\d.,]+[KMB]? (?:plays|views)/);
      if (n) t.plays = n[0]; if (/views$/.test(p[1] || '')) k = 'video'; t.kind = k; if (k === 'video') t.raw = true; out.push(t); return t;
    };
    js.forEach(function (j, only) {
      if (!j) return;
      var c = collect(j, 'musicCardShelfRenderer', [])[0], w = c && ((((((c.title || {}).runs || [])[0] || {}).navigationEndpoint) || {}).watchEndpoint || {}).videoId, top = w && add(w, txt(c.title), txt(c.subtitle), '', false);
      if (top) top.top = true;
      collect(j, 'musicResponsiveListItemRenderer', []).slice(0, 14).forEach(function (r) {
        var c = columns(r), w = ((((((c[0] || {}).runs || [])[0] || {}).navigationEndpoint) || {}).watchEndpoint || {}).videoId || (r.playlistItemData || {}).videoId;
        add(w, txt(c[0]), txt(c[1]), txt(c[2]), !!only);
      });
    });
    return out;
  }

  async function ytFind(q, kind) {
    var js = await Promise.all((kind ? FILTERS[kind] : ['']).map(function (p) { return ytMusic('search', p ? {query: q, params: p} : {query: q}); })), out = [];
    js.forEach(function (j) {
      collect(j, 'musicCardShelfRenderer', []).forEach(function (s) {           // YouTube Music's top result
        var b = browseOf(((s.title || {}).runs || [])[0]), k = kindOf(b);
        if (k) out.push(Object.assign(card(k, ytId(b), txt(s.title), thumb(s.thumbnail), txt(s.subtitle)), {top: true}));
      });
      out = out.concat(collect(j, 'musicResponsiveListItemRenderer', []).map(rowCard));
    });
    return out.filter(onlyOnce());
  }
  function scUser(u) {
    return {kind: 'artist', id: 'sc:' + u.id, name: u.username || '', art: /default_avatar/.test(u.avatar_url || '') ? '' : u.avatar_url || '', type: 'Artist', by: 'SoundCloud',
      info: brief(u.followers_count) + ' followers', pop: u.followers_count || 0};
  }
  function scSet(p) {
    var album = p.set_type && p.set_type !== 'compilation' || p.is_album;
    return {kind: album ? 'album' : 'playlist', id: 'sc:' + p.id, name: p.title || '', art: p.artwork_url || ((p.tracks || []).filter(function (t) { return t.artwork_url; })[0] || {}).artwork_url || '',
      type: album ? ({single: 'Single', ep: 'EP'}[p.set_type] || 'Album') : 'Playlist', by: (p.user || {}).username || '',
      info: album ? String(p.release_date || p.display_date || '').slice(0, 4) : p.track_count + (p.track_count === 1 ? ' song' : ' songs'), pop: (p.likes_count || 0) * 20};
  }
  async function scFind(q, kind) {
    var n = kind ? 20 : 8, get = function (k, what, f) { return !kind || kind === k ? scGet(SC + '/search/' + what + '?' + qs({q: q, limit: n})).then(function (j) { return (j.collection || []).filter(function (x) { return x && x.track_count > 0; }).map(f); }) : []; };
    var r = await Promise.all([get('artist', 'users', scUser), get('playlist', 'playlists_without_albums', scSet), kind === 'album' ? get('album', 'albums', scSet) : []]);
    return r[0].concat(r[1], r[2]);
  }

  // An artist's page: {id, name, art, info, about, songs, all, rows: [{title, cards, more}]}.   all: the list with every song
  async function ytArtist(id, last) {
    var j = await ytMusic('browse', {browseId: id});
    var h = collect(j.header, 'musicImmersiveHeaderRenderer', [])[0] || collect(j.header, 'musicVisualHeaderRenderer', [])[0];
    if (!h) throw new Error('no artist page');
    var subs = txt(((h.subscriptionButton || {}).subscribeButtonRenderer || {}).subscriberCountText);
    var o = {id: 'yt:' + id, name: txt(h.title), art: thumb(h.foregroundThumbnail) || thumb(h.thumbnail), info: txt(h.monthlyListenerCount) || (subs ? subs.replace(/ subscribers?$/, '') + ' subscribers' : ''), about: txt(h.description), songs: [], all: '', rows: []};
    var clips = [], clipsAll = '';
    ((collect(j.contents, 'sectionListRenderer', [])[0] || {}).contents || []).forEach(function (s) {
      var a = s.musicShelfRenderer, b = s.musicCarouselShelfRenderer, m;
      if (a && !o.songs.length) {
        o.songs = collect(a, 'musicResponsiveListItemRenderer', []).map(function (r) { return rowSong(r, o.name); }).filter(onlyOnce());
        m = ((a.bottomEndpoint || {}).browseEndpoint || {}).browseId; if (/^VL/.test(m || '')) o.all = 'yt:' + m.slice(2);
      }
      if (!b) return;
      var bh = (b.header || {}).musicCarouselShelfBasicHeaderRenderer || {}, tiles = collect(b.contents, 'musicTwoRowItemRenderer', []), cards = tiles.map(tileCard).filter(onlyOnce());
      m = (((bh.moreContentButton || {}).buttonRenderer || {}).navigationEndpoint || {}).browseEndpoint || {};
      if (cards.length) o.rows.push({title: txt(bh.title), cards: cards, more: /^MPAD/.test(m.browseId || '') ? {id: m.browseId, params: m.params} : null});
      else if (!clips.length) { clips = tiles.map(tileSong).filter(onlyOnce()); if (/^VL/.test(m.browseId || '')) clipsAll = 'yt:' + m.browseId.slice(2); }
    });
    if (!o.songs.length) {
      // Not the main page of this artist (their video channel, say), or no songs in this country: the main page, or their videos.
      var main = last ? null : (await ytFind(o.name, 'artist').catch(function () { return []; })).filter(function (c) { return same(c.name, o.name) && c.id !== o.id; }).sort(function (x, y) { return y.pop - x.pop; })[0];
      if (main && main.pop > 1e4) { var other = await ytArtist(main.id.slice(3), true).catch(function () { return null; }); if (other && other.songs.length >= clips.length) return other; }
      var seen = function (t) { var m = String(t.plays || '').match(/([\d.,]+)([KMB]?)/); return m ? parseFloat(m[1].replace(/,/g, '')) * ({K: 1e3, M: 1e6, B: 1e9}[m[2]] || 1) : 0; };
      if (clips.length < 5) {          // few or none on the page: the ones YouTube finds
        var found = (await searchYouTube(o.name).catch(function (e) { if (!clips.length) throw e; return []; })).filter(function (t) { return same(t.artist.replace(/VEVO$/, ''), o.name) || (' ' + plain(t.title) + ' ').indexOf(' ' + plain(o.name) + ' ') >= 0; });
        var short = found.filter(function (t) { return t.dur < 1200; });
        clips = clips.concat((clips.length || short.length ? short : found).map(function (t) { t.raw = true; return t; })).filter(onlyOnce());
      }
      o.songs = clips.sort(function (x, y) { return seen(y) - seen(x); }); o.all = clipsAll;
    }
    o.songs = o.songs.filter(onceEach());
    // Playlists before singles: that's what people come for.
    var rank = function (r) { return /^albums/i.test(r.title) ? 0 : r.cards[0].kind === 'playlist' ? 1 : r.cards[0].kind === 'album' ? 2 : 3; };
    o.rows.sort(function (x, y) { return rank(x) - rank(y); });
    return o;
  }
  // The same song put up twice is listed once.
  function onceEach() {
    var had = [];
    return function (t) {
      var n = plain(t.title); if (n && had.some(function (h) { return h[0] === n && (!h[1] || !t.dur || Math.abs(h[1] - t.dur) < 3); })) return false;
      had.push([n, t.dur]); return true;
    };
  }
  // SoundCloud's own order, and also songs it gives other apps no more than a preview of: resolve() looks for those on YouTube.
  function scSongs(list) {
    return list.filter(function (t) { return t && t.id && t.title && t.kind === 'track'; }).map(function (t) {
      var it = scItem(t), by = (t.publisher_metadata || {}).artist;
      if (scSnipped(t) || t.policy === 'BLOCK' || !scPlain(t).length) { it.full = true; it.dur = Math.round((t.full_duration || t.duration || 0) / 1000); it.artist = by || it.artist; it.elsewhere = true; }
      if (t.playback_count) it.plays = brief(t.playback_count) + ' plays';
      it.raw = true; return it;
    });
  }
  async function scArtist(id) {
    var b = SC + '/users/' + id, get = function (p) { return scGet(b + p).then(function (j) { return j.collection || []; }).catch(function () { return []; }); };
    var r = await Promise.all([scGet(b), get('/toptracks?limit=50'), get('/albums?limit=20'), get('/playlists_without_albums?limit=20'), get('/relatedartists?limit=12')]), u = r[0], c = scUser(u);
    var songs = scSongs(r[1]);
    if (songs.length < 10) songs = songs.concat(scSongs(await get('/tracks?limit=50')));
    var rows = [['Albums', r[2].map(scSet)], ['Playlists', r[3].filter(function (p) { return p.track_count > 0; }).map(scSet)], ['Fans might also like', r[4].map(scUser)]];
    return {id: c.id, name: c.name, art: c.art, info: c.info, about: u.description || '', url: u.permalink_url, songs: songs.filter(onlyOnce()).filter(onceEach()), all: '',
      rows: rows.filter(function (x) { return x[1].length; }).map(function (x) { return {title: x[0], cards: x[1], more: null}; })};
  }
  // By name, for "Go to artist" on a song: {name, yt or sc: the song}
  async function artistOf(a) {
    var up = null, err = null, oops = function (e) { err = err || e; return []; };
    if (a.sc) {                       // a SoundCloud song by the person who uploaded it: their own page
      up = ((await scGet(SC + '/tracks/' + a.sc).catch(function () { return {}; })).user || {});
      if (up.id && (!a.name || same(up.username, a.name))) return scArtist(up.id);
    }
    var tries = [a.name].concat(String(a.name || '').split(/\s*(?:,|&|\/|\bfeat\.?|\bft\.?|\bx\b|\band\b|\bwith\b)\s+/i)).filter(function (n, i, l) { return n && n.trim() && l.indexOf(n) === i; }).slice(0, 2);
    for (var i = 0; i < tries.length; i++) {
      var hit = (await ytFind(tries[i], 'artist').catch(oops)).filter(function (c) { return same(c.name, tries[i]); }).sort(function (x, y) { return y.pop - x.pop; })[0];
      if (hit) return ytArtist(hit.id.slice(3));
    }
    if (a.yt) {                       // whoever uploaded the video
      try {
        var v = collect(await postJson(YT + '/youtubei/v1/next?prettyPrint=false', {context: {client: WEB}, videoId: a.yt}, {'X-YouTube-Client-Name': '1', 'X-YouTube-Client-Version': WEB.clientVersion, Origin: YT, 'User-Agent': SC_UA}), 'videoOwnerRenderer', [])[0];
        if (v = browseOf(v).browseId) return await ytArtist(v, true);
      } catch (e) { oops(e); }
    }
    if (up && up.id) return scArtist(up.id);
    throw err || new Error('no artist page');
  }

  // An album or playlist: {id, type, name, by, byId, art, info, about, total, songs, next}.  next: ask again with it for the rest
  async function ytList(id, next) {
    var j = await ytMusic('browse', next ? {continuation: next} : {browseId: /^MPREb_/.test(id) ? id : 'VL' + id});
    var h = collect(j, 'musicResponsiveHeaderRenderer', [])[0] || collect(j, 'musicDetailHeaderRenderer', [])[0] || {}, line = (h.straplineTextOne || {}).runs || [];
    var sub = txt(h.subtitle).split(' • '), second = txt(h.secondSubtitle), by = txt(h.straplineTextOne) || ((collect(h.facepile, 'text', [])[0] || {}).content) || '';
    var shelf = next ? j : collect(j, 'musicPlaylistShelfRenderer', [])[0] || collect(j, 'musicShelfRenderer', [])[0] || j;
    var more = collect(shelf, 'continuationCommand', []).map(function (c) { return c.token; }).filter(Boolean)[0] || '';
    var who = line.filter(function (r) { return kindOf(browseOf(r)) === 'artist'; })[0], album = /^MPREb_/.test(id);
    var songs = collect(shelf, 'musicResponsiveListItemRenderer', []).map(function (r) { return rowSong(r, album ? by : ''); }).filter(onlyOnce());
    if (!next && !songs.length && !txt(h.title)) throw new Error('empty list');
    return {id: 'yt:' + id, type: /^(album|single|ep)$/i.test(sub[0]) ? sub[0] : 'Playlist', name: txt(h.title), by: by, byId: who ? ytId(browseOf(who)) : '', art: thumb(h.thumbnail),
      info: album ? sub[1] || '' : (second.match(/[\d.,]+[KMB]? views/) || [''])[0], about: txt(collect(h.description, 'description', [])[0] || (album ? (collect(j, 'musicDescriptionShelfRenderer', [])[0] || {}).description : null)),
      total: +((second.match(/([\d,]+) (?:songs?|tracks?)/) || [])[1] || '0').replace(/,/g, ''), songs: songs, next: more};
  }
  // Where YouTube Music has nothing to show (it isn't in every country): the same list from an Invidious server.
  var INVIDIOUS = ['https://inv.nadeko.net', 'https://yt.chocolatemoo53.com', 'https://invidious.nerdvpn.de', 'https://invidious.tiekoetter.com'];
  async function listElsewhere(id, page) {
    var j = await firstOk(INVIDIOUS.map(async function (h) {
      var r = await getJson(h + '/api/v1/playlists/' + encodeURIComponent(id) + (page > 1 ? '?page=' + page : ''), {'User-Agent': SC_UA}, 12);
      if (!Array.isArray(r.videos) || !r.videos.length && !(page > 1)) throw new Error('no videos'); return r;
    }));
    var songs = j.videos.filter(function (v) { return v.videoId && v.lengthSeconds > 0; }).sort(function (x, y) { return x.index - y.index; }).map(function (v) { var t = ytItem(v.videoId, v.title, v.author, v.lengthSeconds); t.raw = true; return t; }).filter(onlyOnce());
    var album = /^OLAK5uy_/.test(id);
    return {id: 'yt:' + id, type: album ? 'Album' : 'Playlist', name: String(j.title || '').replace(/^Album - /, ''), by: album ? '' : j.author || '', byId: '', art: '', info: '', about: j.description || '', total: j.videoCount || songs.length, songs: songs,
      next: !album && songs.length && (page > 1 || j.videos.length < j.videoCount) ? 'inv:' + ((page || 1) + 1) : ''};
  }
  async function list(id, next, alt) {
    if (/^sc:/.test(id)) return scSetPage(id.slice(3));
    id = id.slice(3);
    if (/^inv:/.test(next || '')) return listElsewhere(id, +next.slice(4));
    var o = null, err;
    try { o = await ytList(id, next); } catch (e) { err = e; }
    if (next || o && o.songs.length) { if (err) throw err; return o; }
    if (/^MPREb_/.test(id)) id = alt || '';
    var o2 = id ? await listElsewhere(id).catch(function (e) { log('list ' + id + ': ' + e.message); return null; }) : null;
    if (!o2) { if (err) throw err; return o; }
    if (o && o.name) { o.songs = o2.songs; o.total = o.total || o2.total; o.next = o2.next; return o; }
    return o2;
  }
  async function scSetPage(id) {
    var p = await scGet(SC + '/playlists/' + id), c = scSet(p), songs = scSongs(await scFill(p)).filter(onlyOnce());
    return {id: c.id, type: c.type, name: c.name, by: c.by, byId: (p.user || {}).id ? 'sc:' + p.user.id : '', art: c.art || (songs[0] || {}).art || '', info: c.kind === 'album' ? c.info : p.likes_count ? brief(p.likes_count) + ' likes' : '',
      about: p.description || '', url: p.permalink_url, total: songs.length, songs: songs, next: ''};
  }

  /* ------------------------------- entry ------------------------------- */
  async function search(a) {
    if (a.src === 'find') return a.at === 'sc' ? scFind(a.q, a.kind) : ytFind(a.q, a.kind);
    if (a.src === 'artist') return !a.id ? artistOf(a) : /^sc:/.test(a.id) ? scArtist(a.id.slice(3)) : ytArtist(a.id.slice(3));
    if (a.src === 'list') return list(a.id, a.next, a.alt);
    if (a.src === 'cards') return collect(await ytMusic('browse', {browseId: a.id, params: a.params}), 'musicTwoRowItemRenderer', []).map(tileCard).filter(onlyOnce());
    if (a.src === 'link') return importLink(a.q);
    if (a.src === 'match') { var hit = await match(a); return hit ? [hit] : []; }
    if (a.src === 'whole') { var there = await forPage({sc: a.sc, title: a.title, artist: a.artist, dur: a.dur, whole: true}).catch(function (e) { if (/not on SoundCloud/.test(e.message)) return null; throw e; }); return there && there.sc ? [there] : []; }
    if (a.src === 'yt') return searchYouTube(a.q);
    if (a.src === 'sc') return searchSoundCloud(a.q, a.page);
    if (a.src === 'twins') return twinsOf(a.songs || []);
    if (a.src === 'lyr') return lyricSongs(a.q);
    // What SoundCloud's own search box suggests. It understands typos ("cynmxi": "cynmixx").
    if (a.src === 'sug') return ((await scGet(SC + '/search/queries?' + qs({q: a.q, limit: 10, offset: 0, linked_partitioning: 1}))).collection || []).map(function (x) { return String(x.query || x.output || ''); }).filter(Boolean);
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
    if (t.only) return forPage(t);     // for the web page (api/find.js), which can't get YouTube's audio
    if (t.fresh) { visitor = null; goodClient = 0; }  // all clients refused: come back as a new visitor
    if (t.yt && t.away) try { return await onSoundCloud(t); } catch (e) { log(e.message); }      // YouTube's audio servers refused every way of asking
    if (t.yt) return resolveYouTube(t.yt, t.skip, t);    // skip: clients whose audio the app couldn't download
    if (t.sc) return resolveSoundCloud(t.sc, t);
    if (/^https:\/\//.test(t.url)) return {parts: [t.url], headers: {}, ext: '', dur: t.dur || 0, via: 'direct'};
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
