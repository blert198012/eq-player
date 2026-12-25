/* voice2-worker.js: "Voice only" on the graphics chip (WebGPU).
 * There are two networks, built the same way, both from Ultimate Vocal Remover (UVR), MIT licence, see voice-LICENSE.txt:
 *   voice3.bin   Kim Vocal 2 by KimberleyJSN. The cleanest voice, and the least of it left in the beat. Three times the work.
 *   voice2.bin   MDX-Net 9662 by Anjok07 and aufr33.
 * They get the spectrum of a piece of the song and give back the spectrum of the voice. pack.py made the files.
 *
 * Messages, the same as voice-worker.js understands:
 *   {t:'load', bin, big, check}  -> {t:'load', done, of} while it downloads, then {t:'ready', ms, half} or {t:'fail', why}
 *   {t:'run', id, L, R, a, b}    -> {t:'done', id, L, R, ms} or {t:'fail', id, why}     R missing = mono. a to b: the samples that
 *                                   are wanted, what's around them is only listened to. Outside of a to b the answer is silent.
 */
(function () {
  'use strict';
  const HOP = 1024, T = 256, LOOK = T, EDGE = 16;      // one look at the song is LOOK steps in time. EDGE: at least so many on each side are only listened to
  // bins: how much of the spectrum it hears. ch: channels on each level, every level down is half as long and half as high.
  // up: how much louder its voice has to be. most: how long it may take, against the length of the song. size: of its file.
  const NETS = {
    small: {nf: 6144, q: 3, bits: 11, bins: 2048, ch: [32, 64, 96, 128, 160, 192], up: 1, most: .7, size: 14828040},
    big: {nf: 7680, q: 15, bits: 9, bins: 3072, ch: [48, 96, 144, 192, 240, 288], up: 1.009, most: .45, size: 33348872}
  };
  let NET, NF, Q, M, BINS, CH, WIN, COS, SIN, REV, ar, ai, zr, zi;

  /* ---------- the spectrum: a fast Fourier transform of 6144 = 3 x 2048 or 7680 = 15 x 512 points, left and right at once ---------- */
  function use(net) {
    NET = net; NF = net.nf; Q = net.q; BINS = net.bins; CH = net.ch; M = NF / Q; REV = new Uint16Array(M); const f = () => new Float64Array(NF);
    WIN = f(); COS = f(); SIN = f(); ar = f(); ai = f(); zr = f(); zi = f();
    for (let i = 0; i < NF; i++) { WIN[i] = .5 - .5 * Math.cos(2 * Math.PI * i / NF); COS[i] = Math.cos(2 * Math.PI * i / NF); SIN[i] = -Math.sin(2 * Math.PI * i / NF); }
    for (let i = 0; i < M; i++) { let r = 0; for (let b = 0; b < net.bits; b++) if (i >> b & 1) r |= 1 << net.bits - 1 - b; REV[i] = r; }
  }
  use(NETS.small);
  // zr, zi in, zr, zi out
  function fft() {
    for (let q = 0; q < Q; q++) {
      const o = q * M;
      for (let i = 0; i < M; i++) { const j = REV[i] * Q + q; ar[o + i] = zr[j]; ai[o + i] = zi[j]; }
      for (let h = 1, s = NF / 2; h < M; h *= 2, s /= 2) for (let k = 0; k < h; k++) {
        const c = COS[k * s], d = SIN[k * s];
        for (let i = o + k; i < o + M; i += 2 * h) { const j = i + h, x = ar[j] * c - ai[j] * d, y = ar[j] * d + ai[j] * c; ar[j] = ar[i] - x; ai[j] = ai[i] - y; ar[i] += x; ai[i] += y; }
      }
    }
    if (Q !== 3) {
      const wr = new Float64Array(Q), wi = new Float64Array(Q);
      for (let k = 0; k < M; k++) {
        for (let q = 0; q < Q; q++) { const c = COS[q * k], d = SIN[q * k], x = ar[q * M + k], y = ai[q * M + k]; wr[q] = x * c - y * d; wi[q] = x * d + y * c; }
        for (let r = 0; r < Q; r++) { let x = 0, y = 0; for (let q = 0; q < Q; q++) { const c = COS[q * r % Q * M], d = SIN[q * r % Q * M]; x += wr[q] * c - wi[q] * d; y += wr[q] * d + wi[q] * c; } zr[r * M + k] = x; zi[r * M + k] = y; }
      }
      return;
    }
    const S3 = Math.sqrt(3) / 2;
    for (let k = 0; k < M; k++) {
      const c1 = COS[k], d1 = SIN[k], c2 = COS[2 * k], d2 = SIN[2 * k], a = k + M, b = k + 2 * M;
      const br = ar[a] * c1 - ai[a] * d1, bi = ar[a] * d1 + ai[a] * c1, cr = ar[b] * c2 - ai[b] * d2, ci = ar[b] * d2 + ai[b] * c2;
      const sr = br + cr, si = bi + ci, tr = (br - cr) * S3, ti = (bi - ci) * S3, mr = ar[k] - sr / 2, mi = ai[k] - si / 2;
      zr[k] = ar[k] + sr; zi[k] = ai[k] + si; zr[a] = mr + ti; zi[a] = mi - tr; zr[b] = mr - ti; zi[b] = mi + tr;
    }
  }
  // Step t of the song (its middle is at sample t * HOP) -> o[p...]: left and right, real and imaginary, for each of the bins
  function look(L, R, t, o, p) {
    const from = t * HOP - NF / 2, n = L.length;
    for (let i = 0; i < NF; i++) { const j = from + i, w = j >= 0 && j < n ? WIN[i] : 0; zr[i] = w && L[j] * w; zi[i] = w && R[j] * w; }
    fft();
    for (let k = 0; k < BINS; k++, p += 4) { const j = k ? NF - k : 0; o[p] = (zr[k] + zr[j]) / 2; o[p + 1] = (zi[k] - zi[j]) / 2; o[p + 2] = (zi[k] + zi[j]) / 2; o[p + 3] = (zr[j] - zr[k]) / 2; }
  }
  // And back: adds the sound of step t to yL, yR (they start at sample from), and how much the windows add up to in sum
  function hear(o, p, t, yL, yR, sum, from) {
    zr.fill(0); zi.fill(0);
    for (let k = 0; k < BINS; k++, p += 4) {
      const lr = o[p], li = k ? o[p + 1] : 0, rr = o[p + 2], ri = k ? o[p + 3] : 0;       // left + i * right, conjugated: then the transform runs backwards
      zr[k] = lr - ri; zi[k] = -(li + rr); if (k) { zr[NF - k] = lr + ri; zi[NF - k] = li - rr; }
    }
    fft();
    const at = t * HOP - NF / 2 - from, n = yL.length;
    for (let i = Math.max(0, -at), e = Math.min(NF, n - at); i < e; i++) { const w = WIN[i]; yL[at + i] += zr[i] * w / NF; yR[at + i] -= zi[i] * w / NF; sum[at + i] += w * w; }
  }

  /* ---------- the network ---------- */
  // All its numbers lie in buffers of four channels at a time: [channel / 4][time][height].
  function shaders(half) {
    const H = half ? 'f16' : 'f32', head = (half ? 'enable f16;\n' : '') + `alias V = vec4<${H}>; alias W = mat4x4<${H}>; alias S = vec4<f32>;\n`;
    const bind = l => l.map(([n, rw, t], i) => `@group(0) @binding(${i}) var<storage, ${rw ? 'read_write' : 'read'}> ${n}: array<${t}>;\n`).join('');
    const main = '@compute @workgroup_size(8, 4, 1) fn main(@builtin(global_invocation_id) g: vec3u) {\n';
    return {
      // 3 x 3, four places next to each other at a time: they share most of what they read
      conv3: (c, t, f) => head + bind([['x', 0, 'V'], ['w', 0, 'W'], ['b', 0, 'V'], ['o', 1, 'V']]) + main + `
        let x0 = g.x * 4u; let y = i32(g.y); let co = g.z; if (x0 >= ${f}u || g.y >= ${t}u) { return; }
        var a = array<S, 4>(S(b[co]), S(b[co]), S(b[co]), S(b[co]));
        for (var ci = 0u; ci < ${c / 4}u; ci++) { let wi = (co * ${c / 4}u + ci) * 9u;
          for (var k = 0; k < 3; k++) { let yy = y + k - 1; if (yy < 0 || yy >= ${t}) { continue; }
            let r = (ci * ${t}u + u32(yy)) * ${f}u + x0; var p0 = V(); var p5 = V(); if (x0 > 0u) { p0 = x[r - 1u]; } if (x0 + 4u < ${f}u) { p5 = x[r + 4u]; }
            let p1 = x[r]; let p2 = x[r + 1u]; let p3 = x[r + 2u]; let p4 = x[r + 3u]; let j = wi + u32(k) * 3u; let k0 = w[j]; let k1 = w[j + 1u]; let k2 = w[j + 2u];
            a[0] += S(k0 * p0) + S(k1 * p1) + S(k2 * p2); a[1] += S(k0 * p1) + S(k1 * p2) + S(k2 * p3); a[2] += S(k0 * p2) + S(k1 * p3) + S(k2 * p4); a[3] += S(k0 * p3) + S(k1 * p4) + S(k2 * p5);
          } }
        let q = (co * ${t}u + g.y) * ${f}u + x0; for (var i = 0u; i < 4u; i++) { o[q + i] = V(max(a[i], S())); } }`,
      // every height of the picture to every other one (n of them become m), and what was there before is added (r)
      line: (c, t, n, m, add) => head + bind([['x', 0, 'V'], ['w', 0, 'W'], ['k', 0, 'V'], ['b', 0, 'V'], ['o', 1, 'V'], ...(add ? [['r', 0, 'V']] : [])]) + main + `
        if (g.x >= ${m / 4}u || g.y >= ${t}u) { return; } let p = (g.z * ${t}u + g.y) * ${n}u; let wi = g.x * ${n / 4}u; var a = mat4x4<f32>();
        for (var i = 0u; i < ${n / 4}u; i++) { let j = p + i * 4u; let y = W(x[j], x[j + 1u], x[j + 2u], x[j + 3u]) * w[wi + i]; a[0] += S(y[0]); a[1] += S(y[1]); a[2] += S(y[2]); a[3] += S(y[3]); }
        let q = (g.z * ${t}u + g.y) * ${m}u + g.x * 4u; for (var i = 0u; i < 4u; i++) { o[q + i] = V(max(a[i] * S(k[g.z]) + S(b[g.z]), S())${add ? ' + S(r[q + i])' : ''}); } }`,
      // two by two become one. t, f: the size it comes out with
      down: (c, d, t, f) => head + bind([['x', 0, 'V'], ['w', 0, 'W'], ['b', 0, 'V'], ['o', 1, 'V']]) + main + `
        if (g.x >= ${f}u || g.y >= ${t}u) { return; } var a = S(b[g.z]);
        for (var ci = 0u; ci < ${c / 4}u; ci++) { let r = (ci * ${t * 2}u + g.y * 2u) * ${f * 2}u + g.x * 2u; let j = (g.z * ${c / 4}u + ci) * 4u; a += S(w[j] * x[r]) + S(w[j + 1u] * x[r + 1u]) + S(w[j + 2u] * x[r + ${f * 2}u]) + S(w[j + 3u] * x[r + ${f * 2 + 1}u]); }
        o[(g.z * ${t}u + g.y) * ${f}u + g.x] = V(max(a, S())); }`,
      // one becomes two by two, times what was there on the way down (s)
      up: (c, d, t, f) => head + bind([['x', 0, 'V'], ['w', 0, 'W'], ['b', 0, 'V'], ['o', 1, 'V'], ['s', 0, 'V']]) + main + `
        if (g.x >= ${f}u || g.y >= ${t}u) { return; } var a = S(b[g.z]); let q = (g.y & 1u) * 2u + (g.x & 1u);
        for (var ci = 0u; ci < ${c / 4}u; ci++) { a += S(w[(g.z * ${c / 4}u + ci) * 4u + q] * x[(ci * ${t / 2}u + g.y / 2u) * ${f / 2}u + g.x / 2u]); }
        let p = (g.z * ${t}u + g.y) * ${f}u + g.x; o[p] = V(max(a, S()) * S(s[p])); }`,
      // point by point: the spectrum in, and out at the end
      first: (d, t, f) => head + bind([['x', 0, 'S'], ['w', 0, 'W'], ['b', 0, 'V'], ['o', 1, 'V']]) + main + `
        let p = g.y * ${f}u + g.x; o[(g.z * ${t}u) * ${f}u + p] = V(max(mat4x4<f32>(S(w[g.z][0]), S(w[g.z][1]), S(w[g.z][2]), S(w[g.z][3])) * x[p] + S(b[g.z]), S())); }`,
      last: (c, t, f) => head + bind([['x', 0, 'V'], ['w', 0, 'W'], ['b', 0, 'V'], ['o', 1, 'S']]) + main + `
        let p = g.y * ${f}u + g.x; var a = S(b[0]); for (var ci = 0u; ci < ${c / 4}u; ci++) { a += S(w[ci] * x[ci * ${t * f}u + p]); } o[p] = a; }`,
    };
  }
  const wide = h => { const e = h >> 10 & 31, m = h & 1023, s = h & 32768 ? -1 : 1; return s * (e ? e === 31 ? (m ? NaN : Infinity) : 2 ** (e - 15) * (1 + m / 1024) : 2 ** -14 * m / 1024); };      // a half float

  // Is there a chip, with enough room? That's asked before the file is fetched.
  async function room(wantHalf, T = LOOK) {
    if (!self.navigator || !navigator.gpu) throw new Error('no graphics chip for pages');
    const card = await navigator.gpu.requestAdapter({powerPreference: 'high-performance'}); if (!card) throw new Error('no graphics chip');
    const half = card.features.has('shader-f16') && wantHalf !== false, most = CH[0] * T * BINS * (half ? 2 : 4);
    if (card.limits.maxStorageBufferBindingSize < most || card.limits.maxBufferSize < most) throw new Error('too little room on the graphics chip');
    return {card, half, most};
  }
  async function network(bin, wantHalf, T = LOOK) {
    const {card, half, most} = await room(wantHalf, T);
    const d = await card.requestDevice({requiredFeatures: half ? ['shader-f16'] : [], requiredLimits: most > 134217728 ? {maxStorageBufferBindingSize: most, maxBufferSize: Math.max(most, 268435456)} : {}}), net = {d, half, T, dead: ''};
    d.lost.then(i => { net.dead = 'graphics chip lost: ' + (i.message || i.reason); }); d.addEventListener('uncapturederror', e => { net.dead ||= String(e.error.message).slice(0, 200); });
    const U = GPUBufferUsage, make = (n, use = U.STORAGE | U.COPY_SRC) => d.createBuffer({size: n, usage: use}), B = half ? 8 : 16, sh = shaders(half);
    let at = 0; const nums = new Uint16Array(bin);
    const take = n => {
      const b = d.createBuffer({size: n * (half ? 2 : 4), usage: U.STORAGE, mappedAtCreation: true}), l = nums.subarray(at, at += n); if (l.length !== n) throw new Error('the file is too short');
      if (half) new Uint16Array(b.getMappedRange()).set(l); else { const o = new Float32Array(b.getMappedRange()); for (let i = 0; i < n; i++) o[i] = wide(l[i]); }
      b.unmap(); return b;
    };
    d.pushErrorScope('out-of-memory'); d.pushErrorScope('validation');
    // What it works in: two sheets as big as the top level, a small one between the two lines, and what each level keeps for the way up.
    const top = CH[0] / 4 * T * BINS * B, sheets = [make(top), make(top)], mid = make(top / 8), kept = CH.slice(0, 5).map((c, i) => make(c / 4 * (T >> i) * (BINS >> i) * B));
    net.inp = make(T * BINS * 16, U.STORAGE | U.COPY_DST); net.out = make(T * BINS * 16, U.STORAGE | U.COPY_SRC); net.back = make(T * BINS * 16, U.COPY_DST | U.MAP_READ);
    const jobs = [], pipes = new Map(); let now = 0;      // now: the sheet the picture is on
    const pipe = code => { if (!pipes.has(code)) pipes.set(code, d.createComputePipelineAsync({layout: 'auto', compute: {module: d.createShaderModule({code}), entryPoint: 'main'}})); return pipes.get(code); };
    const job = (code, bufs, x, y, z, work) => jobs.push({p: pipe(code), bufs, n: [Math.ceil(x / 8), Math.ceil(y / 4), z], work});
    const conv = (c, d2, k) => [take(c * d2 * k), take(d2)];
    const floor = (i, add) => {                            // what's done on every level: three times 3 x 3, then the two lines
      const c = CH[i], t = T >> i, f = BINS >> i;
      for (let n = 0; n < 3; n++) { const [w, b] = conv(c, c, 9); job(sh.conv3(c, t, f), [sheets[now], w, b, sheets[1 - now]], f / 4, t, c / 4, c * c * 9 * t * f); now = 1 - now; }
      const line = (n, m, from, to, r) => { const w = take(n * m), k = take(c), b = take(c); job(sh.line(c, t, n, m, !!r), [from, w, k, b, to, ...(r ? [r] : [])], m / 4, t, c / 4, c * t * n * m); };
      line(f, f / 8, sheets[now], mid); const to = add || sheets[1 - now]; line(f / 8, f, mid, to, sheets[now]); if (!add) now = 1 - now;
    };
    { const [w, b] = conv(4, CH[0], 1); job(sh.first(CH[0], T, BINS), [net.inp, w, b, sheets[0]], BINS, T, CH[0] / 4, CH[0] * 4 * T * BINS); }
    for (let i = 0; i < 5; i++) { floor(i, kept[i]); const t = T >> i + 1, f = BINS >> i + 1, [w, b] = conv(CH[i], CH[i + 1], 4); now = 0; job(sh.down(CH[i], CH[i + 1], t, f), [kept[i], w, b, sheets[0]], f, t, CH[i + 1] / 4, CH[i] * CH[i + 1] * 4 * t * f); }
    floor(5);
    for (let i = 4; i >= 0; i--) { const t = T >> i, f = BINS >> i, [w, b] = conv(CH[i + 1], CH[i], 4); job(sh.up(CH[i + 1], CH[i], t, f), [sheets[now], w, b, sheets[1 - now], kept[i]], f, t, CH[i] / 4, CH[i + 1] * CH[i] * t * f); now = 1 - now; floor(i); }
    { const [w, b] = conv(CH[0], 4, 1); job(sh.last(CH[0], T, BINS), [sheets[now], w, b, net.out], BINS, T, 1, CH[0] * 4 * T * BINS); }
    if (at !== nums.length) throw new Error('the file is too long');
    for (const j of jobs) { j.p = await j.p; j.g = d.createBindGroup({layout: j.p.getBindGroupLayout(0), entries: j.bufs.map((buffer, binding) => ({binding, resource: {buffer}}))}); }
    const bad = await d.popErrorScope(), full = await d.popErrorScope(); if (bad || full) throw new Error((bad || full).message.slice(0, 300));
    // In small portions, one after the other: the screen is drawn by the same chip.
    net.run = async (spec, most = Infinity) => {        // most: milliseconds it may take
      const t = performance.now();
      if (net.dead) throw new Error(net.dead); d.queue.writeBuffer(net.inp, 0, spec);
      for (let i = 0; i < jobs.length;) {
        const e = d.createCommandEncoder(), c = e.beginComputePass(); let sum = 0;
        while (i < jobs.length && (!sum || sum + jobs[i].work < 3e9)) { const j = jobs[i++]; sum += j.work; c.setPipeline(j.p); c.setBindGroup(0, j.g); c.dispatchWorkgroups(...j.n); }
        c.end(); if (i === jobs.length) e.copyBufferToBuffer(net.out, 0, net.back, 0, T * BINS * 16); d.queue.submit([e.finish()]); if (i < jobs.length) await d.queue.onSubmittedWorkDone(); if (net.dead) throw new Error(net.dead); if (performance.now() - t > most) throw new Error('too slow');
      }
      await net.back.mapAsync(GPUMapMode.READ); const o = new Float32Array(net.back.getMappedRange()).slice(); net.back.unmap(); if (net.dead) throw new Error(net.dead); return o;
    };
    net.jobs = jobs; return net;
  }

  // Does this chip count right? A made-up spectrum, and every 4088th number of what the original network says to it. Gives how long that took.
  // The big one's are what its file says when it's counted exactly: that is 33 dB off the original here, where the spectrum is made up and
  // nearly silent at the top, and 52 dB with music.
  NETS.big.known = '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';
  NETS.small.known = 'SDZxrSkvMq2oryinhDh+KDo5ADMDOXE3YzqLOy49Gzg8OZM2VTobqGE5JCQXPFWtPjnErY853a1uOD6uizWerdc48ZxjORErJzVrJowyCiNIN3Cl+C2FLPA3BKhEtN8s/jTsnCG68aeCMmyxHLdvlS0xdqxMNSWoxDd2rt44HzT7OEs4uznGN4w5KTX5OPGcpDO5rpitUa6lObuu4TRlrQ85Ra22OBCsBDVxIf4zHKQlPBEoTbQ0nKU/xCvJq8ErXzglsYc16BmgMo2wfLYVr82rW7H6rXCnjS7lucK3ZSdlKSu0R7nJrTEvQqJfL12uwTzQrnU4ka98Oxuvfjocr/Q78q68N3CvNjwZp1k6WaVTOiyoPDfmrlU446XFOpiegzyHH0k1MaI6PP8lQ7E7OYI8DK7ArS4+OTqtt5+uB6X3M82yEbadrzes7aorMCivNTRXrpm7AiKnrl4YC7hxIeMpAKlYs3ms+TCUrl4vW6vOOYmq1jaMroo5g6o4OMau1Dj7rEcyNaqoNwSuvjjBrsk6rh/kNm6oRzmyLdM3zSufPLIsCrMgK3M8vCvas4guuDzCpSw0LqzUM/iwr7Mrrd4wTbF0trmwUKtwr++4VSutsGkkD7dhj3KzkauJsLmqlTM/qkiq3K0dNtmslDbxrKc54K2sNZCuqTaErRQ5mqzXOE+tBjmWrLU0eKk3N++qwDcyqbotB6sDOpSXvBySIoM8SimEM7KgTTk5LJKtPihRNIInjbIRoKIxqKrZq3qk1y02I4q1Tifvq9gePK63qWyv/aiktfWrdzPerR0ndq0HOgGtCzTjrDc4I60KNDivjDYQryA2r60HOS2uczu+q/g5bq3hNb6pcDaZrKgtsqmPObCrzrQ8rP04k6rttYCpoDPjJsYv1SL7K7Ao8q7yKdAjoSG5s0mwEDUPLfu5ICMBpMWpJbZ0qBmlJKtyGUGu0i8prbqwu67bNmauADJWrQs1Y64XKoCtcDKgrgYwYq7WNdGuujTJru03Hq4COD6vITYLr3KwOqwOLy2ts6++rHE3m6smNeipKzugrHctCaw8Njmo87QjHziw1CwrtHCjpCoppZqtLaxUrBGvCKTSrPirU6+QrFKuEq4orl6v26yQMJKutzVdrCw4gK9vNLirejGFsNow/qxqMKCwQi/Qr5glQrA7JZiqdiJzsKYqnKxRM++u1zfzrB47oKyIN9+p9zeNpqo4nquqpRet27ESrO+yT630rkqs0arAruGuea0cr/CuEqmTrQOv5KxGkoGujzcbrUmmlqy2NpGtWzL3rCo3YKzsOKSrCzncpg03S66yMCGpL6kdsLqpzS5wnRSkmjFwpWgxF6tkLycwiSGupT2h8jE=';
  async function check(net) {
    const x = new Float32Array(T * BINS * 4), k = new Uint16Array(Uint8Array.from(atob(NET.known), c => c.charCodeAt(0)).buffer); let d = 0, e = 0;
    for (let i = 0; i < x.length; i++) x[i] = Math.sin(i * .37 + i % 97 * .9) * 25 * Math.exp(-((i >> 2) % BINS) / 160) * (1 + Math.sin(Math.floor(i / BINS / 4) * .21));
    await net.run(x, 9000); const t = performance.now(), o = await net.run(x, 9000), ms = performance.now() - t;      // the first one is slower
    for (let i = 0; i < k.length; i++) { const v = wide(k[i]); d += (o[i * 4088] - v) ** 2; e += v * v; }
    if (!(d < e * .001)) throw new Error('counts wrong: ' + (10 * Math.log10(d / e)).toFixed(1) + ' dB'); if (ms > (T - 2 * EDGE) * HOP / 44.1 * NET.most) throw new Error('too slow: ' + Math.round(ms) + ' ms'); return ms;
  }

  /* ---------- a piece of the song ---------- */
  const clean = x => { for (let i = 0; i < x.length; i++) if (!(Math.abs(x[i]) < 16)) x[i] = 0; return x; };
  async function voice(net, L, R, a = 0, b = L.length) {
    const n = L.length, two = !!R, T = net.T || LOOK; L = clean(L); R = R ? clean(R) : L; a = Math.max(0, a); b = Math.min(n, b);
    const f0 = Math.max(0, Math.floor((a - NF / 2) / HOP)), f1 = Math.min(Math.floor((n + NF / 2 - 1) / HOP), Math.ceil((b + NF / 2) / HOP)) + 1;      // the steps that are heard between a and b
    const looks = Math.ceil((f1 - f0) / (T - 2 * EDGE)), each = Math.ceil((f1 - f0) / looks), side = Math.floor((T - each) / 2);
    const len = b - a, yL = new Float64Array(len), yR = new Float64Array(len), sum = new Float64Array(len), last = Math.floor((n + NF / 2 - 1) / HOP);
    for (let k = 0; k < looks; k++) {
      const spec = new Float32Array(T * BINS * 4), t0 = f0 + k * each - side;
      for (let t = 0; t < T; t++) if (t0 + t >= 0 && t0 + t <= last) look(L, R, t0 + t, spec, t * BINS * 4);
      const o = await net.run(spec); let any = 0; for (let i = 0; i < spec.length; i += 64) if (Math.abs(spec[i]) > 1e-3) { any = 1; break; }
      if (any && !o.some(x => x !== 0)) throw new Error('nothing came back');       // the bias alone gives something, so this is a chip that didn't work
      for (let t = side; t < side + each && t0 + t < f1; t++) hear(o, t * BINS * 4, t0 + t, yL, yR, sum, a);
    }
    const oL = new Float32Array(n), oR = two ? new Float32Array(n) : oL;
    for (let i = 0; i < len; i++) { const s = NET.up / Math.max(sum[i], 1e-6), l = yL[i] * s, r = yR[i] * s; if (!(Math.abs(l) < 64) || !(Math.abs(r) < 64)) throw new Error('not a number'); oL[a + i] = two ? l : (l + r) / 2; if (two) oR[a + i] = r; }
    return [oL, oR];
  }
  // The file, with how far it is
  async function fetchBin(url, tell) {
    const no = e => { throw Object.assign(new Error('the file: ' + e), {net: true}); }, r = await fetch(url).catch(no); if (!r.ok) no(r.status); const of = +r.headers.get('content-length') || NET.size, rd = r.body?.getReader(); if (!rd) return r.arrayBuffer();
    const l = []; let done = 0, said = 0; for (;;) { const x = await rd.read().catch(no); if (x.done) break; l.push(x.value); done += x.value.length; if (Date.now() - said > 200) { said = Date.now(); tell({t: 'load', done: Math.min(done, of), of}); } }
    const o = new Uint8Array(done); let p = 0; for (const x of l) { o.set(x, p); p += x.length; } return o.buffer;
  }

  let net = null, line = Promise.resolve();
  self.VOICE2 = {network, voice, check, use, NETS};
  if (typeof WorkerGlobalScope === 'undefined' || !(self instanceof WorkerGlobalScope)) return;
  self.onmessage = ({data: m}) => {
    if (m.t === 'load') line = (async () => {
      const t = performance.now();
      try { use(m.big ? NETS.big : NETS.small); await room(m.half); net = await network(await fetchBin(m.bin, x => postMessage(x)), m.half); const look = m.check && await check(net); postMessage({t: 'ready', ms: performance.now() - t, half: net.half, look}); } catch (e) { postMessage({t: 'fail', why: String(e?.message || e), net: !!e?.net}); }
    })();
    if (m.t === 'run') line = line.then(async () => {
      const t = performance.now();
      try { if (!net) throw new Error('not loaded'); const [L, R] = await voice(net, m.L, m.R, m.a, m.b); postMessage({t: 'done', id: m.id, L, R: m.R ? R : undefined, ms: performance.now() - t}, m.R ? [L.buffer, R.buffer] : [L.buffer]); }
      catch (e) { postMessage({t: 'fail', id: m.id, why: String(e?.message || e)}); }
    });
  };
})();
