/* voice-worker.js: Voice only engine (vocals network, STFT and ISTFT from voice.c).
 *
 * Browser: classic Worker. Messages in:
 *   {t:'load', wasm, bin}          -> {t:'load', done, of} while the bin downloads, then {t:'ready', ms} or {t:'fail', why}
 *   {t:'run', id, L, R}            -> {t:'done', id, L, R, ms} or {t:'fail', id, why}; R missing = mono
 *   {t:'drop', ids}                -> {t:'dropped', id} for each queued job that is removed
 * Node: require('./voice-worker.js') gives {load(wasmBytes, binBytes), run(L, R, flags)}.
 */
(function () {
  'use strict';

  var MAXN = 524288;
  var engine = null;            /* {x: wasm exports} */
  var queue = [];               /* jobs in order: {id, L, R} */
  var busy = false;
  var scheduled = false;        /* a pump is waiting in setTimeout */

  function nowMs() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  }

  /* Compile the module and copy the weight file into wasm memory. */
  function instantiate(wasmBytes, binBytes) {
    var imports = { env: { now: nowMs } };
    return WebAssembly.instantiate(wasmBytes, imports).then(function (res) {
      var x = res.instance.exports;
      var bin = new Uint8Array(binBytes);
      var p = x.vc_alloc(bin.length);
      if (!p) throw new Error('out of memory');
      new Uint8Array(x.memory.buffer, p, bin.length).set(bin);
      var rc = x.vc_init(p, bin.length);
      if (rc !== 0) throw new Error('vc_init ' + rc);
      return { x: x };
    });
  }

  /* Copy src into the float view at off, NaN and Infinity become 0, missing samples become 0. */
  function fillInput(src, mem, off, n) {
    var i, v;
    for (i = 0; i < n; i++) {
      v = i < src.length ? src[i] : 0;
      mem[off + i] = (v - v === 0) ? v : 0;   /* NaN - NaN and Inf - Inf are not 0 */
    }
  }

  /* Run one block. flags: 1 bypass (mask of ones), 2 mask only, 8 raw network mask. */
  function run(L, R, flags) {
    var x = engine.x, n = L.length, mem, inPtr, outPtr, t0, ms, rc;
    if (R == null) { R = L; flags = (flags | 0) | 4; }   /* mono */
    if (!(n >= 1 && n <= MAXN)) throw new Error('bad length ' + n);
    mem = new Float32Array(x.memory.buffer);
    inPtr = x.vc_in_ptr() >>> 2;
    fillInput(L, mem, inPtr, n);
    fillInput(R, mem, inPtr + MAXN, n);
    t0 = nowMs();
    rc = x.vc_run(n, flags | 0);
    ms = nowMs() - t0;
    if (rc !== 0) throw new Error('vc_run ' + rc);
    mem = new Float32Array(x.memory.buffer);
    outPtr = x.vc_out_ptr() >>> 2;
    return {
      L: mem.slice(outPtr, outPtr + n),
      R: mem.slice(outPtr + MAXN, outPtr + MAXN + n),
      ms: ms
    };
  }

  /* One job at a time. Each job starts from a timer, so drop messages that arrive
   * while jobs are queued are handled before the next job starts. */
  function kick() {
    if (busy || scheduled || !engine || queue.length === 0) return;
    scheduled = true;
    setTimeout(pump, 0);
  }

  function pump() {
    var job, r;
    scheduled = false;
    if (busy || !engine || queue.length === 0) return;
    busy = true;
    job = queue.shift();
    try {
      r = run(job.L, job.R, 0);
      self.postMessage({ t: 'done', id: job.id, L: r.L, R: r.R, ms: r.ms }, [r.L.buffer, r.R.buffer]);
    } catch (e) {
      self.postMessage({ t: 'fail', id: job.id, why: String((e && e.message) || e) });
    }
    busy = false;
    kick();
  }

  /* Fetch a file. onProgress(done, of) is called as chunks arrive. */
  function download(url, onProgress) {
    onProgress = onProgress || function () {};
    return fetch(url).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
      var total = Number(res.headers.get('content-length')) || 0;
      if (!res.body || !res.body.getReader) {
        return res.arrayBuffer().then(function (buf) { onProgress(buf.byteLength, buf.byteLength); return buf; });
      }
      var reader = res.body.getReader(), chunks = [], got = 0;
      function next() {
        return reader.read().then(function (r) {
          if (r.done) return;
          chunks.push(r.value);
          got += r.value.length;
          onProgress(got, total || got);
          return next();
        });
      }
      return next().then(function () {
        var out = new Uint8Array(got), o = 0, i;
        for (i = 0; i < chunks.length; i++) { out.set(chunks[i], o); o += chunks[i].length; }
        return out.buffer;
      });
    });
  }

  function onLoad(m) {
    var t0 = nowMs();
    Promise.all([
      download(m.wasm),
      download(m.bin, function (done, of) { self.postMessage({ t: 'load', done: done, of: of }); })
    ]).then(function (f) {
      return instantiate(f[0], f[1]);
    }).then(function (e) {
      engine = e;
      self.postMessage({ t: 'ready', ms: nowMs() - t0 });
      kick();
    }).catch(function (err) {
      self.postMessage({ t: 'fail', why: String((err && err.message) || err) });
    });
  }

  function onMessage(ev) {
    var m = ev.data || {};
    if (m.t === 'load') {
      onLoad(m);
    } else if (m.t === 'run') {
      queue.push({ id: m.id, L: m.L, R: m.R });
      kick();
    } else if (m.t === 'drop') {
      var drop = {}, i, kept = [];
      for (i = 0; i < (m.ids || []).length; i++) drop[m.ids[i]] = true;
      for (i = 0; i < queue.length; i++) {
        if (drop[queue[i].id]) self.postMessage({ t: 'dropped', id: queue[i].id });
        else kept.push(queue[i]);
      }
      queue = kept;
    }
  }

  var isWorker = typeof importScripts === 'function' && typeof self !== 'undefined';
  if (isWorker) {
    self.onmessage = onMessage;
  } else if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      MAXN: MAXN,
      load: function (wasmBytes, binBytes) {
        return instantiate(wasmBytes, binBytes).then(function (e) { engine = e; return e; });
      },
      run: function (L, R, flags) { return run(L, R, flags || 0); },
      /* test access: raw wasm exports and the engine state */
      exports: function () { return engine && engine.x; }
    };
  }
})();
