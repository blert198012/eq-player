// app.js: shell, routing, search, cars, diagrams, reference, calculators, backup.
import * as store from './store.js';

/* ---------- small helpers ---------- */

export function el(tag, props, ...kids) {
  const n = document.createElement(tag);
  let value;
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = String(v);
    else if (k === 'value') value = v;
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  if (value !== undefined) n.value = String(value);
  return n;
}

// Replaces a node's children. Arrays (and nested arrays) are flattened, so a list of nodes can be passed in.
function setKids(node, ...kids) {
  node.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
}

const $ = (s, r = document) => r.querySelector(s);
const view = $('#view');
const dlg = $('#dlg');
const S = (v) => (v == null ? '' : String(v));
const A = (v) => (Array.isArray(v) ? v : []);
const norm = (v) => S(v).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
// Short names people type for a make.
const ALIAS = { vw: 'volkswagen', merc: 'mercedes', mercedes: 'mercedes', fuse: 'fuse', fuses: 'fuse', relays: 'relay', codes: 'code', manuals: 'manual' };
const MAX_FILE = 15 * 1024 * 1024;
const FILE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'];
const YEAR_NOW = new Date().getFullYear();
const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/;
const CODE_RE = /^[PBCU][0-9A-F]{4}$/;

function today() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function uid() {
  return globalThis.crypto?.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
}
function safeHref(u) {
  try {
    const x = new URL(S(u), location.href);
    return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : null;
  } catch { return null; }
}
function extLink(u, text) {
  const href = safeHref(u);
  if (!href) return el('span', { text: text || S(u) });
  return el('a', { href, target: '_blank', rel: 'noopener noreferrer' },
    text || href, el('span', { class: 'hint', text: ' (opens website)' }));
}
function notice(msg, kind) {
  return el('p', { class: 'notice' + (kind ? ' ' + kind : ''), role: 'status', text: msg });
}
function missing(file, what) {
  return notice(`${what} needs data/${file}, which is missing or unreadable. The rest of the app still works.`, 'warn');
}
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 3200);
}
function fail(e) {
  console.error(e);
  toast(e?.message ? 'Could not save: ' + e.message : 'Could not save.');
}
function pageTitle(t) { document.title = t ? `${t} · Bex Motors` : 'Bex Motors'; }
function yearsText(y) {
  if (Array.isArray(y) && y.length === 2) return `${y[0]}–${y[1]}`;
  return S(y);
}
function yearIn(year, y) {
  if (!year) return true;
  if (Array.isArray(y) && y.length === 2) return year >= +y[0] && year <= +y[1];
  if (typeof y === 'number') return year === y;
  if (typeof y === 'string' && /^\d{4}\s*[-–]\s*\d{4}$/.test(y)) {
    const [a, b] = y.split(/\s*[-–]\s*/).map(Number);
    return year >= a && year <= b;
  }
  return true;
}

/* ---------- dialogs ---------- */

function closeDialog() { if (dlg.open) dlg.close(); }

// Form in a modal dialog. Resolves with the values, or null when cancelled.
function formDialog(title, fields, values = {}) {
  return new Promise((resolve) => {
    let done = false;
    const err = el('p', { class: 'error', role: 'alert' });
    const inputs = {};
    const rows = fields.map((f) => {
      const id = 'df-' + f.name;
      const v = values[f.name] ?? f.value ?? '';
      let input;
      if (f.type === 'textarea') {
        input = el('textarea', { id, name: f.name, rows: 3, maxlength: f.max || 2000, value: v });
      } else if (f.type === 'select') {
        input = el('select', { id, name: f.name }, f.options.map((o) => el('option', { value: o.value, text: o.label })));
        input.value = String(v);
      } else {
        input = el('input', {
          id, name: f.name, type: f.type || 'text', maxlength: f.type === 'number' ? undefined : f.max, inputmode: f.inputmode,
          min: f.min, max: f.type === 'number' ? f.max : undefined, step: f.step,
          autocomplete: 'off', required: f.required, list: f.list, value: v,
        });
      }
      inputs[f.name] = input;
      return el('div', { class: 'field' }, el('label', { for: id, text: f.label + (f.required ? ' *' : '') }), input,
        f.hint ? el('p', { class: 'hint', text: f.hint }) : null);
    });
    const form = el('form', { class: 'stack', novalidate: true },
      el('h2', { text: title }), rows, err,
      el('div', { class: 'row-buttons' },
        el('button', { type: 'button', class: 'btn', onclick: () => { finish(null); closeDialog(); } }, 'Cancel'),
        el('button', { type: 'submit', class: 'btn primary' }, 'Save')));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const out = {};
      for (const f of fields) {
        let raw = inputs[f.name].value.trim();
        if (f.required && !raw) { err.textContent = `${f.label} is required.`; inputs[f.name].focus(); return; }
        if (f.parse) {
          const r = f.parse(raw);
          if (r.error) { err.textContent = r.error; inputs[f.name].focus(); return; }
          raw = r.value;
        }
        out[f.name] = raw;
      }
      finish(out);
      closeDialog();
    });
    function finish(v) { if (!done) { done = true; resolve(v); } }
    setKids(dlg, form);
    dlg.addEventListener('close', () => finish(null), { once: true });
    dlg.showModal();
    inputs[fields[0].name]?.focus();
  });
}

function confirmBox(message, okLabel = 'Delete', danger = true) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    setKids(dlg, el('div', { class: 'stack' },
      el('h2', { text: 'Are you sure?' }),
      el('p', { text: message }),
      el('div', { class: 'row-buttons' },
        el('button', { class: 'btn', onclick: () => { finish(false); closeDialog(); } }, 'Cancel'),
        el('button', { class: danger ? 'btn danger' : 'btn primary', onclick: () => { finish(true); closeDialog(); } }, okLabel))));
    dlg.addEventListener('close', () => finish(false), { once: true });
    dlg.showModal();
  });
}

/* ---------- data files (lazy, cached only when they load) ---------- */

function loadData(file) {
  return fetch(`./data/${file}`, { cache: 'no-cache' })
    .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then((data) => ({ ok: true, data }), () => ({ ok: false, data: null }));
}

const memo = new Map();
async function cached(key, build) {
  if (memo.has(key)) return memo.get(key);
  const v = await build();
  if (v.ok) memo.set(key, v);
  return v;
}

const idx = {
  codes: () => cached('codes', async () => {
    const r = await loadData('codes.json');
    if (!r.ok || !Array.isArray(r.data)) return { ok: false };
    const list = r.data.filter((x) => x && x.c).map((rec) => ({
      rec, c: S(rec.c), cl: norm(rec.c), hay: norm(S(rec.c) + ' ' + S(rec.t)),
    }));
    const by = new Map(list.map((x) => [x.c.toUpperCase(), x.rec]));
    return { ok: true, list, by };
  }),
  // codes/XX.json holds details for every code that starts with XX (loaded when a code is opened)
  codeDetail: (C) => {
    const pre = C.slice(0, 2).toUpperCase();
    return cached('codes/' + pre, async () => {
      const r = await loadData(`codes/${pre}.json`);
      if (!r.ok || !r.data || typeof r.data !== 'object') return { ok: false, file: `codes/${pre}.json` };
      return { ok: true, map: new Map(Object.entries(r.data).map(([k, v]) => [k.toUpperCase(), v])) };
    });
  },
  codesMake: () => cached('codes-make', async () => {
    const r = await loadData('codes-make.json');
    if (!r.ok || !Array.isArray(r.data)) return { ok: false };
    const list = r.data.filter((x) => x && x.c).map((rec) => ({
      rec, c: S(rec.c), hay: [S(rec.c), S(rec.m), S(rec.d)].join('\n').toLowerCase(),
    }));
    const byCode = new Map();
    for (const x of list) {
      const k = x.c.toUpperCase();
      if (!byCode.has(k)) byCode.set(k, []);
      byCode.get(k).push(x.rec);
    }
    return { ok: true, list, byCode };
  }),
  steps: () => cached('steps', async () => {
    const r = await loadData('code-steps.json');
    if (!r.ok || !r.data || typeof r.data !== 'object') return { ok: false };
    const map = new Map(Object.entries(r.data).map(([k, v]) => [k.toUpperCase(), A(v).map(S)]));
    return { ok: true, map };
  }),
  engines: () => cached('engines', async () => {
    const r = await loadData('engines.json');
    if (!r.ok || !Array.isArray(r.data)) return { ok: false };
    const list = r.data.filter((x) => x && x.code).map((rec) => ({
      rec, hay: [S(rec.code), ...A(rec.m).map(S), S(rec.fuel), S(rec.cars), S(rec.years)].join('\n').toLowerCase(),
    }));
    return { ok: true, list };
  }),
  makes: () => cached('makes', async () => {
    const r = await loadData('makes.json');
    if (!r.ok || !Array.isArray(r.data)) return { ok: false };
    const list = r.data.filter((x) => x && x.m);
    const modelsByMake = new Map(list.map((x) => [norm(x.m), A(x.models)]));
    const items = [];
    for (const mk of list) {
      items.push({ m: S(mk.m), mo: null, hay: norm(mk.m) });
      for (const mo of A(mk.models)) {
        if (!mo || !mo.n) continue;
        items.push({ m: S(mk.m), mo: S(mo.n), hay: norm(mk.m + ' ' + mo.n) });
      }
    }
    return { ok: true, list, items, modelsByMake };
  }),
  ref: () => cached('ref', async () => {
    const r = await loadData('ref.json');
    if (!r.ok || !Array.isArray(r.data)) return { ok: false };
    const list = r.data.filter((x) => x && x.id).map((rec) => ({
      rec,
      hay: [S(rec.t), S(rec.g), S(rec.intro), ...A(rec.cols).map(S), ...A(rec.rows).flat().map(S), S(rec.note)].join('\n').toLowerCase(),
    }));
    return { ok: true, list };
  }),
  pids: () => cached('pids', async () => {
    const r = await loadData('pids.json');
    if (!r.ok || !Array.isArray(r.data)) return { ok: false };
    return { ok: true, list: r.data.filter((x) => x && x.id) };
  }),
  vin: () => cached('vin', async () => {
    const r = await loadData('vin.json');
    if (!r.ok || !r.data || typeof r.data !== 'object') return { ok: false };
    return { ok: true, wmi: r.data.wmi || {}, years: r.data.years || {} };
  }),
  links: () => cached('links', async () => {
    const r = await loadData('links.json');
    if (!r.ok || !Array.isArray(r.data)) return { ok: false };
    const list = r.data.filter((x) => x && x.u);
    const items = list.map((rec) => ({ rec, hay: norm([rec.m, rec.mo, rec.t, rec.cat].join(' ')) }));
    return { ok: true, list, items };
  }),
  credits: () => cached('credits', async () => {
    const r = await loadData('credits.json');
    if (!r.ok || !Array.isArray(r.data)) return { ok: false };
    return { ok: true, list: r.data };
  }),
};

// Decodes what a VIN honestly tells us. Manufacturer from the WMI (3 characters, then 2).
// The year is only ever a suggestion for the user to accept, never filled in silently.
function decodeVin(vin, v) {
  const out = { make: null, country: null, yearSuggest: null, yearHint: null };
  const w = v.wmi[vin.slice(0, 3)] || v.wmi[vin.slice(0, 2)];
  if (w) { out.make = S(w.m) || null; out.country = S(w.co) || null; }
  const yr = v.years[vin[9]];
  if (Array.isArray(yr) && yr.length === 1) out.yearSuggest = Number(yr[0]);
  else if (Array.isArray(yr) && yr.length === 2) {
    const [a, b] = yr.map(Number);
    if (a === b) out.yearSuggest = a;
    else out.yearHint = `Year code ${vin[9]} covers ${a}–${b}. Type the year.`;
  }
  return out;
}

/* ---------- user records ---------- */

async function carTitle(car) {
  return [car.make, car.model].filter(Boolean).join(' ') || 'Unnamed car';
}

async function carsById() {
  const cars = await store.getAll('cars');
  return new Map(cars.map((c) => [c.id, c]));
}

async function allUserRecords() {
  const [cars, jobs, fuses, diagrams] = await Promise.all(
    ['cars', 'jobs', 'fuses', 'diagrams'].map((n) => store.getAll(n)));
  return { cars, jobs, fuses, diagrams };
}

/* ---------- object URLs (revoked on every page change) ---------- */

let urls = [];
function objUrl(blob) {
  const u = URL.createObjectURL(blob);
  urls.push(u);
  return u;
}
function revokeUrls() {
  for (const u of urls) URL.revokeObjectURL(u);
  urls = [];
}

/* ---------- search ---------- */

const PAGE = 50;
const FEW = 6; // per group when several groups match, so none is buried

function groupItems(items, limit) {
  return items.slice(0, limit);
}

async function runSearch(q) {
  const qn = q.trim();
  const groups = [];
  const vin = qn.replace(/\s+/g, '').toUpperCase();
  const user = await allUserRecords();
  const carMap = new Map(user.cars.map((c) => [c.id, c]));
  const carName = (id) => { const c = carMap.get(id); return c ? [c.make, c.model].filter(Boolean).join(' ') : 'Deleted car'; };

  if (VIN_RE.test(vin)) {
    const vd = await idx.vin();
    const dec = vd.ok ? decodeVin(vin, vd) : null;
    const own = user.cars.filter((c) => S(c.vin).toUpperCase() === vin);
    groups.push({
      id: 'vin', title: 'VIN', items: [], vin: { vin, dec, ok: vd.ok, own },
    });
    return groups;
  }

  const typed = norm(qn).split(/\s+/).filter(Boolean);
  // "clio 2012 fuse": the year narrows links and engines instead of having to appear in the text.
  const year = typed.length > 1 ? typed.find((t) => /^(19[5-9]|20[0-4])\d$/.test(t)) : null;
  const terms = typed.map((t) => ALIAS[t] || t);
  const carTerms = terms.filter((t) => t !== year);
  const matchCar = (hay) => carTerms.every((t) => hay.includes(t));
  const match = (hay) => terms.every((t) => hay.includes(t));
  const first = terms[0] || '';

  // My records first
  const mine = [];
  for (const c of user.cars) {
    if (match(norm([c.make, c.model, c.year, c.engine, c.reg, c.vin, c.mileage, c.notes].join(' ')))) {
      mine.push({ title: [c.make, c.model].filter(Boolean).join(' ') || 'Car', sub: [c.year, c.reg, c.engine].filter(Boolean).join(' · '), href: `#/car/${c.id}` });
    }
  }
  for (const j of user.jobs) {
    if (match(norm([j.fault, j.code, j.fixed].join(' ')))) {
      mine.push({ title: j.fault || j.code || 'Job', sub: `Job · ${carName(j.carId)} · ${S(j.date)}`, href: `#/car/${j.carId}?tab=jobs` });
    }
  }
  for (const f of user.fuses) {
    if (match(norm([f.number, f.amps, f.feeds, f.source].join(' ')))) {
      mine.push({ title: `Fuse ${S(f.number)}${f.amps ? ' · ' + f.amps + ' A' : ''}`, sub: `${S(f.feeds)} · ${carName(f.carId)}`, href: `#/car/${f.carId}?tab=fuses` });
    }
  }
  for (const d of user.diagrams) {
    if (match(norm([d.label, d.name].join(' ')))) {
      mine.push({ title: S(d.label) || 'Diagram', sub: `Diagram · ${carName(d.carId)}`, href: `#/car/${d.carId}?tab=diagrams` });
    }
  }
  if (mine.length) groups.push({ id: 'mine', title: 'My cars and records', items: mine });

  // Fault codes (generic, then make-specific)
  const codes = await idx.codes();
  const codeItems = [];
  if (codes.ok) {
    const hits = codes.list.filter((x) => match(x.hay));
    hits.sort((a, b) => (b.cl.startsWith(first) ? 1 : 0) - (a.cl.startsWith(first) ? 1 : 0));
    for (const x of hits) codeItems.push({ title: x.c, sub: S(x.rec.t), href: `#/code/${encodeURIComponent(x.c)}` });
    groups.push({ id: 'codes', title: 'Fault codes', items: codeItems });
  } else {
    groups.push({ id: 'codes', title: 'Fault codes', items: [], missing: missing('codes.json', 'Fault codes') });
  }
  const cm = await idx.codesMake();
  if (cm.ok) {
    const items = cm.list.filter((x) => match(x.hay)).map((x) => ({
      title: `${x.c} · ${S(x.rec.m)}`, sub: S(x.rec.d), href: `#/code/${encodeURIComponent(x.c)}`,
    }));
    if (items.length) groups.push({ id: 'codes-make', title: 'Make-specific codes', items });
  }

  const eng = await idx.engines();
  if (eng.ok) {
    const items = eng.list.filter((x) => (year ? matchCar(x.hay) && x.rec.years && yearIn(year, x.rec.years) : match(x.hay))).map((x) => ({
      title: S(x.rec.code), sub: [A(x.rec.m).join(', '), x.rec.fuel, x.rec.cc ? x.rec.cc + ' cc' : '', x.rec.kw ? x.rec.kw + ' kW' : ''].filter(Boolean).join(' · '),
      href: `#/more/engines?q=${encodeURIComponent(x.rec.code)}`,
    }));
    groups.push({ id: 'engines', title: 'Engines', items });
  } else {
    groups.push({ id: 'engines', title: 'Engines', items: [], missing: missing('engines.json', 'Engines') });
  }

  const mk = await idx.makes();
  if (mk.ok) {
    const items = mk.items.filter((x) => matchCar(x.hay)).map((x) => x.mo
      ? { title: `${x.m} ${x.mo}`, sub: 'Model · add a car with this', href: `#/car/new?make=${encodeURIComponent(x.m)}&model=${encodeURIComponent(x.mo)}` }
      : { title: x.m, sub: 'Make · links and engines', href: `#/more/links?make=${encodeURIComponent(x.m)}` });
    groups.push({ id: 'makes', title: 'Makes and models', items });
  } else {
    groups.push({ id: 'makes', title: 'Makes and models', items: [], missing: missing('makes.json', 'Makes and models') });
  }

  const lk = await idx.links();
  if (lk.ok) {
    const items = lk.items.filter((x) => matchCar(x.hay) && (!year || yearIn(year, x.rec.y))).map((x) => ({
      title: S(x.rec.t) || S(x.rec.u), sub: `${cap(S(x.rec.cat).replace('-', ' '))} · opens website`, href: x.rec.u, ext: true, cat: x.rec.cat,
    }));
    groups.push({ id: 'links', title: 'Fuses, wiring and manuals on the web', items });
  } else {
    groups.push({ id: 'links', title: 'Web links', items: [], missing: missing('links.json', 'Web links') });
  }

  const ref = await idx.ref();
  if (ref.ok) {
    const items = ref.list.filter((x) => match(x.hay)).map((x) => ({
      title: S(x.rec.t), sub: S(x.rec.g), href: `#/ref/${encodeURIComponent(x.rec.id)}`,
    }));
    groups.push({ id: 'ref', title: 'Reference: terminals, connectors, fuses, wire', items });
  } else {
    groups.push({ id: 'ref', title: 'Reference', items: [], missing: missing('ref.json', 'Reference tables') });
  }
  // An exact engine code goes to the top; otherwise the most used groups come first.
  const exact = eng.ok && eng.list.some((x) => norm(x.rec.code) === norm(qn));
  const codeLike = /^[pbcu]\d/.test(first);
  const order = ['mine', exact ? 'engines' : '', codeLike ? '' : 'ref', 'codes', 'codes-make', 'ref', 'links', 'makes', 'engines'];
  return groups.filter((g) => g.items.length || g.missing).sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

async function viewSearch(params) {
  const q0 = params.get('q') || '';
  const shown = {};
  let token = 0;
  const results = el('div', { class: 'stack', 'aria-live': 'polite' });
  const input = el('input', {
    id: 'q', type: 'search', placeholder: 'Code, car, engine or VIN',
    'aria-label': 'Search', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', value: q0,
    class: 'big',
  });

  function renderHome() {
    setKids(results, 
      el('p', { class: 'muted', text: 'Try P0301, golf fuse, clio 2012, CAGA, 87a, or a full VIN.' }),
      el('div', { class: 'quick' },
        el('a', { class: 'btn', href: '#/cars' }, 'My cars'),
        el('a', { class: 'btn', href: '#/circuits' }, 'Circuits'),
        el('a', { class: 'btn', href: '#/ref' }, 'Reference')));
  }

  async function run() {
    const q = input.value;
    history.replaceState(null, '', q.trim() ? '#/search?q=' + encodeURIComponent(q) : '#/search');
    if (!q.trim()) { renderHome(); return; }
    const my = ++token;
    setKids(results, el('p', { class: 'muted', text: 'Searching…' }));
    let groups;
    try { groups = await runSearch(q); } catch (e) { console.error(e); groups = []; }
    if (my !== token) return;
    setKids(results, ...groups.map((g) => renderGroup(g, groups.length > 1)));
    if (!groups.length || groups.every((g) => !g.items.length && !g.vin && !g.missing)) {
      results.append(notice('Nothing found. Try fewer words, or just the make or model.'));
    }
  }

  function renderGroup(g, many) {
    if (g.vin) return renderVin(g.vin);
    const limit = shown[g.id] || (many ? FEW : PAGE);
    const list = el('ul', { class: 'list' }, groupItems(g.items, limit).map((it) =>
      el('li', null, el('a', it.ext
        ? { href: safeHref(it.href), class: 'row', target: '_blank', rel: 'noopener noreferrer' }
        : { href: it.href, class: 'row' },
        el('span', { class: 'row-title', text: it.title }),
        it.sub ? el('span', { class: 'row-sub', text: it.sub }) : null))));
    const more = g.items.length > limit
      ? el('button', { class: 'btn', onclick: () => { shown[g.id] = limit + PAGE; run(); } },
        `Show more (${g.items.length - limit} left)`)
      : null;
    return el('section', { class: 'group', 'aria-label': g.title },
      el('h2', null, `${g.title} `, el('span', { class: 'count', text: `(${g.items.length})` })),
      g.missing || null,
      g.id === 'links' && g.items.some((it) => it.cat === 'fuses') ? el('p', { class: 'hint', text: 'Check against the fuse box lid or handbook.' }) : null,
      g.items.length ? list : null,
      more);
  }

  function renderVin(v) {
    const d = v.dec;
    const box = el('section', { class: 'card stack group', 'aria-label': 'VIN' }, el('h2', { text: 'VIN ' + v.vin }));
    if (!v.ok) box.append(missing('vin.json', 'VIN decoding'));
    else if (d) {
      box.append(el('dl', { class: 'kv' },
        el('dt', { text: 'Manufacturer' }), el('dd', { text: d.make || 'Not in the list' }),
        el('dt', { text: 'Country' }), el('dd', { text: d.country || 'Not in the list' }),
        el('dt', { text: 'Model year' }), el('dd', { text: d.yearSuggest ? `Suggested ${d.yearSuggest}. Check it against the car.` : (d.yearHint || 'Not decodable') })));
    }
    if (v.own.length) {
      box.append(el('p', { text: 'This VIN is already on your car:' }),
        el('ul', { class: 'list' }, v.own.map((c) => el('li', null, el('a', { class: 'row', href: `#/car/${c.id}` },
          el('span', { class: 'row-title', text: [c.make, c.model].filter(Boolean).join(' ') }))))));
    }
    box.append(el('a', { class: 'btn primary', href: `#/car/new?vin=${encodeURIComponent(v.vin)}` }, 'Add a car with this VIN'));
    return box;
  }

  input.addEventListener('input', run);
  const wrap = el('section', { class: 'stack' },
    el('h1', { class: 'sr-only', text: 'Search' }),
    el('label', { for: 'q', class: 'sr-only', text: 'Search' }), input, results);
  wrap._after = () => { if (q0.trim()) run(); else renderHome(); };
  return wrap;
}

/* ---------- fault code page ---------- */

function cap(t) { const x = S(t); return x ? x[0].toUpperCase() + x.slice(1) : x; }

function causeText(k) {
  if (Array.isArray(k)) return [S(k[0]), k[1] ? S(k[1]) : ''];
  return [S(k), ''];
}

async function viewCode(code) {
  const C = code.trim().toUpperCase();
  const [codes, det, cm, steps] = await Promise.all([idx.codes(), idx.codeDetail(C), idx.codesMake(), idx.steps()]);
  const entry = codes.ok ? codes.by.get(C) : null;
  const d = det.ok ? det.map.get(C) : null;
  const box = el('section', { class: 'stack' }, el('h1', { text: C }));
  if (entry?.t) box.append(el('p', { class: 'lead', text: S(entry.t) }));
  if (!codes.ok) box.append(missing('codes.json', 'The generic code list'));
  if (!det.ok) box.append(missing(det.file, 'Code details'));
  else if (!d && !entry) box.append(notice(`${C} is not in the generic list. Make-specific entries are below, if any.`));
  else if (!d) box.append(notice('Details for this code are not in the data yet.'));
  if (d?.shop) box.append(notice('Source says this is not a DIY job.', 'warn'));
  if (d?.diff) box.append(el('p', { text: 'Difficulty: ' + S(d.diff) }));

  if (d && A(d.k).length) box.append(el('section', { class: 'card stack' },
    el('h2', { text: 'Possible causes (suggestions, not a diagnosis)' }),
    el('ul', null, A(d.k).map((k) => {
      const [t, lk] = causeText(k);
      return el('li', null, t, lk ? el('span', { class: 'hint', text: ' (' + lk + ' likelihood)' }) : null);
    }))));
  if (d && A(d.s).length) box.append(el('section', { class: 'card stack' }, el('h2', { text: 'Symptoms' }),
    el('ul', null, A(d.s).map((x) => el('li', { text: S(x) })))));

  const stepsBox = el('section', { class: 'card stack' }, el('h2', { text: 'Steps' }));
  if (!steps.ok) stepsBox.append(missing('code-steps.json', 'Diagnostic steps'));
  else if (steps.map.get(C)?.length) stepsBox.append(el('ol', null, steps.map.get(C).map((s) => el('li', { text: s }))));
  else stepsBox.append(el('p', { class: 'muted', text: 'No steps for this code yet.' }));
  box.append(stepsBox);

  if (d && S(d.d)) box.append(el('section', { class: 'card stack' }, el('h2', { text: 'Full description' }),
    el('p', { class: 'long', text: S(d.d) })));

  const makes = cm.ok ? (cm.byCode.get(C) || []) : [];
  if (makes.length) {
    box.append(el('section', { class: 'card stack' }, el('h2', { text: 'Same code for other makes' }),
      el('ul', { class: 'list' }, makes.map((m) => el('li', { class: 'static' },
        el('span', { class: 'row-title', text: S(m.m) }), el('span', { class: 'row-sub', text: S(m.d) }))))));
  }

  const fallback = entry?.t || makes[0]?.d || '';
  box.append(el('button', { class: 'btn primary big', type: 'button', onclick: () => saveCodeToCar(C, fallback) }, 'Save to car'));
  return box;
}

async function saveCodeToCar(C, desc) {
  const cars = await store.getAll('cars');
  if (!cars.length) { toast('Add a car first.'); location.hash = '#/car/new'; return; }
  const values = await formDialog('Save ' + C + ' to a car', [
    { name: 'car', label: 'Car', type: 'select', required: true, options: cars.map((c) => ({ value: c.id, label: [c.make, c.model, c.reg].filter(Boolean).join(' ') || 'Car' })) },
    { name: 'fault', label: 'Fault', required: true, max: 200, hint: 'Edit if the car has something different.' },
  ], { car: cars[0].id, fault: desc });
  if (!values) return;
  const job = { id: uid(), carId: values.car, date: today(), fault: values.fault, code: C, fixed: '' };
  await store.put('jobs', job).catch(fail);
  toast('Saved to car. Add what fixed it on the Jobs tab.');
  location.hash = `#/car/${values.car}?tab=jobs`;
}

/* ---------- cars ---------- */

async function viewCars() {
  const cars = (await store.getAll('cars')).sort((a, b) => (carSort(a) < carSort(b) ? -1 : 1));
  const head = el('div', { class: 'page-head' }, el('h1', { text: 'My cars' }),
    el('a', { class: 'btn primary', href: '#/car/new' }, 'Add car'));
  if (!cars.length) {
    return el('section', { class: 'stack' }, head,
      notice('No cars yet. Add one by VIN or pick the make and model.'));
  }
  return el('section', { class: 'stack' }, head,
    el('ul', { class: 'list' }, cars.map((c) => el('li', null, el('a', { class: 'row', href: `#/car/${c.id}` },
      el('span', { class: 'row-title', text: [c.make, c.model].filter(Boolean).join(' ') || 'Car' }),
      el('span', { class: 'row-sub', text: [c.year, c.reg, c.engine].filter(Boolean).join(' · ') || 'No details yet' }))))));
}
function carSort(c) { return norm([c.make, c.model].join(' ')); }

async function viewCarForm(id, params) {
  const existing = id ? await store.get('cars', id) : null;
  if (id && !existing) return notFound();
  const init = existing ? { ...existing } : {
    make: params.get('make') || '', model: params.get('model') || '',
    vin: (params.get('vin') || '').toUpperCase().replace(/\s+/g, ''),
  };
  const [mk, vd, eng] = await Promise.all([idx.makes(), idx.vin(), idx.engines()]);
  const hint = el('p', { class: 'hint', role: 'status' });
  const err = el('p', { class: 'error', role: 'alert' });
  const make = el('input', { id: 'c-make', list: 'dl-make', autocomplete: 'off', value: init.make });
  const model = el('input', { id: 'c-model', list: 'dl-model', autocomplete: 'off', value: init.model });
  const year = el('input', { id: 'c-year', type: 'number', inputmode: 'numeric', min: 1900, max: YEAR_NOW + 2, value: init.year || '' });
  const engine = el('input', { id: 'c-engine', list: 'dl-engine', autocomplete: 'off', value: init.engine, maxlength: 80 });
  const reg = el('input', { id: 'c-reg', autocomplete: 'off', value: init.reg, maxlength: 20, autocapitalize: 'characters' });
  const vin = el('input', { id: 'c-vin', autocomplete: 'off', value: init.vin, maxlength: 17, autocapitalize: 'characters', spellcheck: 'false' });
  const mileage = el('input', { id: 'c-mileage', type: 'number', inputmode: 'numeric', min: 0, value: init.mileage ?? '' });
  const notes = el('textarea', { id: 'c-notes', rows: 4, maxlength: 5000, value: init.notes });

  const dlMake = el('datalist', { id: 'dl-make' }, mk.ok ? mk.list.map((m) => el('option', { value: m.m })) : null);
  const dlModel = el('datalist', { id: 'dl-model' });
  const dlEngine = el('datalist', { id: 'dl-engine' });
  function fillLists() {
    const models = mk.ok ? (mk.modelsByMake.get(norm(make.value.trim())) || []) : [];
    setKids(dlModel, ...models.map((m) => el('option', { value: S(m.n) })));
    const engs = eng.ok ? [...new Set(eng.list.filter((x) => A(x.rec.m).some((n) => norm(n) === norm(make.value.trim()))).map((x) => S(x.rec.code)))].slice(0, 200) : [];
    setKids(dlEngine, ...engs.map((c) => el('option', { value: c })));
  }
  const yearChip = el('p', { class: 'stack small-gap', id: 'c-year-sug' });
  function applyVin(force) {
    setKids(yearChip, );
    const v = vin.value.trim().toUpperCase();
    if (!v) { hint.textContent = ''; return; }
    if (!VIN_RE.test(v)) { hint.textContent = v.length === 17 ? 'A VIN has 17 letters or numbers, without I, O or Q.' : ''; return; }
    if (!vd.ok) { hint.textContent = 'VIN decoding needs data/vin.json, which is missing. Type the details.'; return; }
    const d = decodeVin(v, vd);
    if (d.make && (force || !make.value.trim())) make.value = d.make;
    fillLists();
    hint.textContent = [d.make ? `Decoded: ${d.make}${d.country ? ' (' + d.country + ')' : ''}.` : 'Manufacturer not in the list.', d.yearHint].filter(Boolean).join(' ');
    if (d.yearSuggest) {
      yearChip.append(el('button', { class: 'btn small', type: 'button', onclick: () => { year.value = String(d.yearSuggest); setKids(yearChip, ); } },
        `Use ${d.yearSuggest} as the year`));
      yearChip.append(el('span', { class: 'hint', text: 'Suggested from the VIN. Check it against the car.' }));
    }
  }
  make.addEventListener('input', fillLists);
  vin.addEventListener('input', () => { if (vin.value.trim().length === 17) applyVin(false); });
  fillLists();
  if (vin.value) applyVin(false);

  const form = el('form', { class: 'stack form', novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = '';
    const v = {
      make: make.value.trim(), model: model.value.trim(), year: year.value.trim(), engine: engine.value.trim(),
      reg: reg.value.trim().toUpperCase(), vin: vin.value.trim().toUpperCase(), mileage: mileage.value.trim(), notes: notes.value.trim(),
    };
    if (!v.make && !v.model) { err.textContent = 'Enter a make or a model.'; make.focus(); return; }
    if (v.year && !(/^\d{4}$/.test(v.year) && +v.year >= 1900 && +v.year <= YEAR_NOW + 2)) { err.textContent = `Year must be between 1900 and ${YEAR_NOW + 2}.`; year.focus(); return; }
    if (v.vin && !VIN_RE.test(v.vin)) { err.textContent = 'VIN must be 17 letters or numbers, without I, O or Q.'; vin.focus(); return; }
    if (v.mileage && !(/^\d+$/.test(v.mileage))) { err.textContent = 'Mileage must be a whole number.'; mileage.focus(); return; }
    const rec = {
      ...(existing || {}), id: existing?.id || uid(), make: v.make, model: v.model,
      year: v.year ? +v.year : undefined, engine: v.engine, reg: v.reg, vin: v.vin,
      mileage: v.mileage ? +v.mileage : undefined, notes: v.notes,
      created: existing?.created || Date.now(), updated: Date.now(),
    };
    for (const k of Object.keys(rec)) if (rec[k] === '' || rec[k] === undefined) delete rec[k];
    await store.put('cars', rec).catch(fail);
    location.hash = `#/car/${rec.id}`;
  } },
    el('h1', { text: existing ? 'Edit car' : 'Add car' }),
    !existing ? el('p', { class: 'muted', text: 'Add by VIN, or pick the make and model.' }) : null,
    field('VIN', vin, 'Type 17 characters. Make and year fill in when they can be read.'),
    hint,
    field('Make', make, null, true),
    field('Model', model, null, true),
    field('Year', year),
    yearChip,
    field('Engine', engine, 'Engine code, if you know it.'),
    field('Registration', reg),
    field('Mileage', mileage),
    field('Notes', notes),
    err,
    el('div', { class: 'row-buttons' },
      el('a', { class: 'btn', href: existing ? `#/car/${existing.id}` : '#/cars' }, 'Cancel'),
      el('button', { type: 'submit', class: 'btn primary' }, 'Save car')),
    dlMake, dlModel, dlEngine);
  return form;
}

function field(label, input, hintText, required) {
  return el('div', { class: 'field' }, el('label', { for: input.id, text: label + (required ? ' *' : '') }), input,
    hintText ? el('p', { class: 'hint', text: hintText }) : null);
}

function notFound() {
  return el('section', { class: 'stack' }, el('h1', { text: 'Not found' }),
    notice('This page or record does not exist. It may have been deleted.', 'warn'),
    el('a', { class: 'btn', href: '#/cars' }, 'Back to my cars'));
}

async function viewCar(id, params) {
  const car = await store.get('cars', id);
  if (!car) return notFound();
  const tab = ['jobs', 'fuses', 'diagrams', 'notes'].includes(params.get('tab')) ? params.get('tab') : 'jobs';
  const name = [car.make, car.model].filter(Boolean).join(' ') || 'Car';
  pageTitle(name);

  const head = el('section', { class: 'card stack' },
    el('div', { class: 'page-head' }, el('h1', { text: name }),
      el('span', { class: 'row-buttons' },
        el('a', { class: 'btn', href: `#/car/${car.id}/edit` }, 'Edit'),
        el('button', { class: 'btn danger', type: 'button', onclick: () => deleteCarFlow(car) }, 'Delete'))),
    el('dl', { class: 'kv' },
      car.year ? [el('dt', { text: 'Year' }), el('dd', { text: String(car.year) })] : null,
      car.engine ? [el('dt', { text: 'Engine' }), el('dd', { text: car.engine })] : null,
      car.reg ? [el('dt', { text: 'Registration' }), el('dd', { text: car.reg })] : null,
      car.vin ? [el('dt', { text: 'VIN' }), el('dd', { class: 'mono', text: car.vin })] : null,
      car.mileage != null ? [el('dt', { text: 'Mileage' }), el('dd', { text: String(car.mileage) })] : null));

  const links = await linksFor(car);
  const tabs = el('nav', { class: 'tabs', 'aria-label': 'Car sections' }, [
    ['jobs', 'Jobs'], ['fuses', 'Fuses'], ['diagrams', 'Diagrams'], ['notes', 'Notes'],
  ].map(([k, t]) => el('a', { href: `#/car/${car.id}?tab=${k}`, class: 'tab', 'aria-current': tab === k ? 'page' : null }, t)));

  let body;
  if (tab === 'jobs') body = await tabJobs(car);
  else if (tab === 'fuses') body = await tabFuses(car);
  else if (tab === 'diagrams') body = await tabDiagrams(car);
  else body = tabNotes(car);

  return el('section', { class: 'stack' }, head, links, tabs, el('div', { class: 'tab-body' }, body));
}

async function deleteCarFlow(car) {
  const ok = await confirmBox(`Delete ${[car.make, car.model].filter(Boolean).join(' ') || 'this car'} and all its jobs, fuses, diagrams and notes? This cannot be undone.`);
  if (!ok) return;
  await store.deleteCar(car.id).catch(fail);
  toast('Car deleted.');
  location.hash = '#/cars';
}

// Links are filed as "Golf Mk6" or "Leon Mk2 1P"; a car may just say "Golf". Every word of the shorter name must be in the longer.
function sameModel(a, b) {
  const words = (v) => norm(v).split(/[^a-z0-9]+/).filter(Boolean);
  const [x, y] = [words(a), words(b)].sort((p, q) => p.length - q.length);
  return x.length > 0 && x.every((w) => y.includes(w));
}

async function linksFor(car) {
  const lk = await idx.links();
  if (!lk.ok) return missing('links.json', 'Links for this car');
  const mine = lk.list.filter((l) => {
    const mm = !l.m || norm(l.m) === norm(car.make);
    const mo = !l.mo || sameModel(car.model, l.mo);
    return mm && mo && yearIn(car.year, l.y);
  });
  if (!mine.length) return el('p', { class: 'muted', text: 'No links for this car yet.' });
  const cats = new Map();
  for (const l of mine) {
    const c = S(l.cat) || 'Other';
    if (!cats.has(c)) cats.set(c, []);
    cats.get(c).push(l);
  }
  return el('details', { class: 'card' },
    el('summary', { text: `Links for this car (${mine.length})` }),
    [...cats].map(([c, list]) => el('section', { class: 'stack small-gap' },
      el('h3', { text: cap(c) }),
      el('ul', { class: 'plain' }, list.map((l) => el('li', null, extLink(l.u, S(l.t) || S(l.u)),
        l.n ? el('p', { class: 'hint', text: S(l.n) }) : null))))));
}

async function tabJobs(car) {
  const jobs = (await store.byCar('jobs', car.id)).sort((a, b) => (S(b.date) > S(a.date) ? 1 : -1));
  const add = el('button', { class: 'btn primary', type: 'button', onclick: () => editJob(car) }, 'Add job');
  if (!jobs.length) return el('div', { class: 'stack' }, add, notice('No jobs yet. Add a fault, its code and what fixed it.'));
  return el('div', { class: 'stack' }, add, el('ul', { class: 'list' }, jobs.map((j) => el('li', { class: 'card stack' },
    el('div', { class: 'page-head' }, el('strong', { text: j.fault || j.code || 'Job' }), el('span', { class: 'muted', text: S(j.date) })),
    j.code ? el('p', null, el('a', { href: `#/code/${encodeURIComponent(j.code)}`, text: j.code })) : null,
    j.fixed ? el('p', null, el('span', { class: 'label', text: 'What fixed it: ' }), j.fixed) : null,
    el('div', { class: 'row-buttons' },
      el('button', { class: 'btn', type: 'button', onclick: () => editJob(car, j) }, 'Edit'),
      el('button', { class: 'btn danger', type: 'button', onclick: () => removeRecord('jobs', j, 'job') }, 'Delete'))))));
}

async function editJob(car, job) {
  const v = await formDialog(job ? 'Edit job' : 'Add job', [
    { name: 'date', label: 'Date', type: 'date', required: true, value: job?.date || today() },
    { name: 'fault', label: 'Fault', required: true, max: 200 },
    { name: 'code', label: 'Fault code', max: 5, hint: 'Optional, such as P0301.', parse: (r) => (r === '' || CODE_RE.test(r.toUpperCase()) ? { value: r.toUpperCase() } : { error: 'A fault code looks like P0301.' }) },
    { name: 'fixed', label: 'What fixed it', type: 'textarea', max: 2000 },
  ], job || {});
  if (!v) return;
  await store.put('jobs', { ...(job || {}), id: job?.id || uid(), carId: car.id, ...v }).catch(fail);
  rerender();
}

async function tabFuses(car) {
  const fuses = (await store.byCar('fuses', car.id)).sort((a, b) => S(a.number).localeCompare(S(b.number), undefined, { numeric: true }));
  const add = el('button', { class: 'btn primary', type: 'button', onclick: () => editFuse(car) }, 'Add fuse');
  const note = notice('Check against the fuse box lid or handbook. Fuse numbers and ratings differ between cars and years.');
  if (!fuses.length) return el('div', { class: 'stack' }, add, note, notice('No fuses yet.'));
  const rows = fuses.map((f) => el('tr', null,
    el('td', { text: S(f.number) }), el('td', { text: S(f.amps) }), el('td', { text: S(f.feeds) }), el('td', { text: S(f.source) }),
    el('td', null, el('span', { class: 'row-buttons' },
      el('button', { class: 'btn small', type: 'button', onclick: () => editFuse(car, f) }, 'Edit'),
      el('button', { class: 'btn small danger', type: 'button', onclick: () => removeRecord('fuses', f, 'fuse') })))));
  const table = el('table', null,
    el('thead', null, el('tr', null, el('th', { text: 'Fuse' }), el('th', { text: 'Amps' }), el('th', { text: 'Feeds' }), el('th', { text: 'Source' }), el('th', { text: '' }))),
    el('tbody', null, rows));
  return el('div', { class: 'stack' }, add, note, el('div', { class: 'table-wrap' }, table));
}

async function editFuse(car, fuse) {
  const v = await formDialog(fuse ? 'Edit fuse' : 'Add fuse', [
    { name: 'number', label: 'Fuse number', required: true, max: 20 },
    { name: 'amps', label: 'Amps', inputmode: 'decimal', max: 10,
      parse: (r) => (r === '' || (/^\d+(\.\d+)?$/.test(r) && +r <= 400) ? { value: r } : { error: 'Amps must be a number up to 400.' }) },
    { name: 'feeds', label: 'What it feeds', max: 200 },
    { name: 'source', label: 'Where you checked it', max: 200, hint: 'For example: fuse box lid, handbook.' },
  ], fuse || {});
  if (!v) return;
  await store.put('fuses', { ...(fuse || {}), id: fuse?.id || uid(), carId: car.id, ...v }).catch(fail);
  rerender();
}

async function removeRecord(storeName, rec, label) {
  const ok = await confirmBox(`Delete this ${label}?`);
  if (!ok) return;
  await store.del(storeName, rec.id).catch(fail);
  rerender();
}

function rerender() {
  // Re-run the current route without a hash change (keeps the page where it is).
  route();
}

async function tabDiagrams(car) {
  const items = (await store.byCar('diagrams', car.id)).sort((a, b) => S(a.label).localeCompare(S(b.label)));
  const labelIn = el('input', { id: 'dg-label', required: true, maxlength: 120, autocomplete: 'off', placeholder: 'For example: Headlight relay, under bonnet' });
  const fileIn = el('input', { id: 'dg-file', type: 'file', accept: 'image/*,application/pdf', required: true });
  const err = el('p', { class: 'error', role: 'alert' });
  const addForm = el('form', { class: 'card stack form', onsubmit: async (e) => {
    e.preventDefault();
    const label = labelIn.value.trim();
    const f = fileIn.files[0];
    if (!label) { err.textContent = 'Give the diagram a label.'; labelIn.focus(); return; }
    if (!f) { err.textContent = 'Choose an image or PDF.'; fileIn.focus(); return; }
    if (!FILE_TYPES.includes(f.type)) { err.textContent = 'Use a PNG, JPEG, WebP, GIF or PDF file.'; return; }
    if (f.size > MAX_FILE) { err.textContent = 'That file is over 15 MB. Make the photo smaller.'; return; }
    await store.put('diagrams', { id: uid(), carId: car.id, label, name: f.name, type: f.type, size: f.size, date: today(), blob: f }).catch(fail);
    rerender();
  } },
    el('h2', { text: 'Add diagram' }),
    field('Label', labelIn, null, true),
    field('Image or PDF', fileIn, 'Photos and PDFs stay on this phone or computer.', true),
    err,
    el('button', { class: 'btn primary', type: 'submit' }, 'Add diagram'));
  if (!items.length) return el('div', { class: 'stack' }, addForm, notice('No diagrams yet.'));
  return el('div', { class: 'stack' }, addForm,
    el('ul', { class: 'list' }, items.map((d) => {
      const isImg = d.type.startsWith('image/');
      const thumb = isImg ? el('img', { class: 'thumb', src: objUrl(d.blob), alt: '', loading: 'lazy' }) : el('span', { class: 'thumb pdf', text: 'PDF' });
      return el('li', { class: 'card diagram' },
        el('a', { href: `#/car/${car.id}/diagram/${d.id}`, class: 'diagram-link', 'aria-label': 'View ' + S(d.label) }, thumb,
          el('span', { class: 'stack small-gap' }, el('strong', { text: S(d.label) }), el('span', { class: 'muted', text: S(d.name) }))),
        el('div', { class: 'row-buttons' },
          el('button', { class: 'btn small', type: 'button', onclick: () => renameDiagram(d) }, 'Rename'),
          el('button', { class: 'btn small danger', type: 'button', onclick: () => removeRecord('diagrams', d, 'diagram') }, 'Delete')));
    })));
}

async function renameDiagram(d) {
  const v = await formDialog('Rename diagram', [{ name: 'label', label: 'Label', required: true, max: 120 }], { label: d.label });
  if (!v) return;
  await store.put('diagrams', { ...d, label: v.label }).catch(fail);
  rerender();
}

function tabNotes(car) {
  const area = el('textarea', { id: 'car-notes', rows: 12, maxlength: 5000, value: car.notes || '', 'aria-label': 'Notes for this car' });
  const saved = el('p', { class: 'hint', role: 'status' });
  return el('form', { class: 'stack form', onsubmit: async (e) => {
    e.preventDefault();
    const latest = (await store.get('cars', car.id)) || car;
    await store.put('cars', { ...latest, notes: area.value.trim(), updated: Date.now() }).catch(fail);
    saved.textContent = 'Notes saved.';
  } },
    el('label', { for: 'car-notes', text: 'Notes' }), area, saved,
    el('button', { class: 'btn primary', type: 'submit' }, 'Save notes'));
}

/* ---------- diagram viewer (full screen, pan and zoom) ---------- */

async function viewDiagram(carId, did) {
  const d = await store.get('diagrams', did);
  if (!d || d.carId !== carId) return notFound();
  const back = el('a', { class: 'btn', href: `#/car/${carId}?tab=diagrams` }, 'Close');
  const stage = el('div', { class: 'stage', tabindex: 0, 'aria-label': 'Diagram. Drag to pan, scroll or use the buttons to zoom.' });
  const bar = el('div', { class: 'viewer-bar' }, back,
    el('strong', { class: 'viewer-title', text: S(d.label) }));
  const wrap = el('div', { class: 'viewer' }, bar);
  const isImg = d.type.startsWith('image/');
  const src = objUrl(d.blob);
  if (!isImg) {
    wrap.append(el('div', { class: 'pdf-view' },
      el('p', { class: 'hint', text: 'PDF opens in the browser\u2019s own viewer. Pan and zoom there.' }),
      el('a', { class: 'btn primary', href: src, target: '_blank', rel: 'noopener noreferrer' }, 'Open PDF'),
      el('iframe', { src, title: S(d.label), class: 'pdf-frame' })));
    return wrap;
  }
  const img = el('img', { src, alt: S(d.label), draggable: 'false' });
  stage.append(img);
  const zoomBtns = el('div', { class: 'row-buttons' },
    el('button', { class: 'btn', type: 'button', 'aria-label': 'Zoom out', onclick: () => zoom(0.8) }, '−'),
    el('button', { class: 'btn', type: 'button', 'aria-label': 'Zoom in', onclick: () => zoom(1.25) }, '+'),
    el('button', { class: 'btn', type: 'button', onclick: () => fit() }, 'Fit'));
  bar.append(zoomBtns);
  wrap.append(stage);
  wrap.append(el('p', { class: 'hint viewer-hint', text: 'Drag to move. Pinch or scroll to zoom. Keys: + − 0 and arrows.' }));

  let s = 1, x = 0, y = 0;
  const pts = new Map();
  let prevMid = null, prevDist = 0;
  const apply = () => { img.style.transform = `translate(${x}px, ${y}px) scale(${s})`; };
  const clamp = (v) => Math.min(8, Math.max(0.2, v));
  function zoomAt(cx, cy, f) {
    const ns = clamp(s * f);
    x = cx - (cx - x) * (ns / s);
    y = cy - (cy - y) * (ns / s);
    s = ns;
    apply();
  }
  function zoom(f) {
    const r = stage.getBoundingClientRect();
    zoomAt(r.width / 2, r.height / 2, f);
  }
  function fit() {
    const r = stage.getBoundingClientRect();
    const iw = img.naturalWidth || r.width, ih = img.naturalHeight || r.height;
    s = Math.min(r.width / iw, r.height / ih);
    x = (r.width - iw * s) / 2;
    y = (r.height - ih * s) / 2;
    apply();
  }
  img.addEventListener('load', fit);
  img.addEventListener('error', () => { setKids(stage, notice('This image could not be shown.', 'warn')); });
  stage.style.touchAction = 'none';
  img.style.transformOrigin = '0 0';
  img.style.position = 'absolute';
  img.style.left = '0';
  img.style.top = '0';
  img.style.maxWidth = 'none';
  stage.addEventListener('pointerdown', (e) => {
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    stage.setPointerCapture?.(e.pointerId);
    prevMid = null;
  });
  stage.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const prev = pts.get(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const r = stage.getBoundingClientRect();
    if (pts.size === 1) {
      x += e.clientX - prev.x; y += e.clientY - prev.y; apply();
    } else if (pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const mid = { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      if (prevMid) { x += mid.x - prevMid.x; y += mid.y - prevMid.y; }
      if (prevDist) zoomAt(mid.x, mid.y, dist / prevDist);
      prevMid = mid; prevDist = dist;
    }
  });
  const end = (e) => { pts.delete(e.pointerId); if (pts.size < 2) { prevMid = null; prevDist = 0; } };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? 1.12 : 1 / 1.12);
  }, { passive: false });
  stage.addEventListener('keydown', (e) => {
    const step = 40;
    if (e.key === '+' || e.key === '=') zoom(1.25);
    else if (e.key === '-' || e.key === '_') zoom(0.8);
    else if (e.key === '0') fit();
    else if (e.key === 'ArrowLeft') { x += step; apply(); }
    else if (e.key === 'ArrowRight') { x -= step; apply(); }
    else if (e.key === 'ArrowUp') { y += step; apply(); }
    else if (e.key === 'ArrowDown') { y -= step; apply(); }
    else return;
    e.preventDefault();
  });
  if (img.complete && img.naturalWidth) fit();
  wrap._after = () => stage.focus({ preventScroll: true });
  return wrap;
}

/* ---------- reference ---------- */

const GROUPS = ['Terminals', 'Connectors', 'Fuses', 'Wire', 'VIN', 'Other'];

async function viewRef(id, params) {
  const ref = await idx.ref();
  const hub = el('nav', { class: 'chips', 'aria-label': 'Reference tools' },
    el('a', { class: 'chip', href: '#/ref/pids' }, 'Live PID list'),
    el('a', { class: 'chip', href: '#/ref/calc' }, 'Calculators'));
  if (!ref.ok) return el('section', { class: 'stack' }, el('h1', { text: 'Reference' }), hub, missing('ref.json', 'Reference tables'));

  const group = params.get('g') || '';
  const box = el('section', { class: 'stack' }, el('h1', { text: 'Reference' }), hub);
  const chips = el('nav', { class: 'chips', 'aria-label': 'Groups' }, ['', ...GROUPS].map((g) =>
    el('a', { class: 'chip', href: g ? `#/ref?g=${encodeURIComponent(g)}` : '#/ref', 'aria-current': group === g ? 'true' : null }, g || 'All')));
  const search = el('input', { type: 'search', placeholder: 'Filter reference', 'aria-label': 'Filter reference', autocomplete: 'off', value: params.get('q') || '' });
  const list = el('div', { class: 'stack' });
  const draw = () => {
    const q = norm(search.value).trim();
    const items = ref.list.filter((x) => (!id || x.rec.id === id) && (!group || x.rec.g === group) && (!q || x.hay.includes(q)));
    setKids(list, items.length ? items.map(refCard) : notice(id ? 'That reference item is not in the list.' : 'Nothing matches.'));
  };
  search.addEventListener('input', draw);
  draw();
  if (!id) box.append(chips, search);
  box.append(list);
  return box;
}

function refCard(x) {
  const r = x.rec;
  const table = A(r.cols).length ? el('div', { class: 'table-wrap' }, el('table', null,
    el('thead', null, el('tr', null, A(r.cols).map((c) => el('th', { text: S(c) })))),
    el('tbody', null, A(r.rows).map((row) => el('tr', null, A(row).map((c) => el('td', { text: S(c) }))))))) : null;
  return el('article', { class: 'card stack', id: 'ref-' + S(r.id) },
    el('p', { class: 'hint', text: S(r.g) }),
    el('h2', { text: S(r.t) }),
    r.intro ? el('p', { text: S(r.intro) }) : null,
    table,
    r.note ? el('p', { class: 'muted', text: S(r.note) }) : null,
    r.src ? el('p', { class: 'small' }, 'Source: ', extLink(r.src, 'page')) : null);
}

async function viewPids() {
  const p = await idx.pids();
  const box = el('section', { class: 'stack' }, el('h1', { text: 'Live PID list' }),
    notice('This is a reference list of OBD-II PIDs. The app does not connect to a car, so no live values are read.'));
  if (!p.ok) { box.append(missing('pids.json', 'The PID list')); return box; }
  const q = el('input', { type: 'search', placeholder: 'Filter by name, ID or unit', 'aria-label': 'Filter PIDs', autocomplete: 'off' });
  const out = el('ul', { class: 'list' });
  const draw = () => {
    const t = norm(q.value).trim();
    const hits = p.list.filter((x) => !t || norm([x.id, x.n, x.u].join(' ')).includes(t)).slice(0, 300);
    setKids(out, hits.map((x) => el('li', { class: 'static' },
      el('span', { class: 'row-title', text: `${S(x.n)} (${S(x.id)})` }),
      el('span', { class: 'row-sub', text: [x.u && 'Unit: ' + x.u, x.f && 'Formula: ' + x.f, (x.min != null || x.max != null) && `Range: ${S(x.min)} to ${S(x.max)}`].filter(Boolean).join(' · ') }))));
    if (!hits.length) setKids(out, el('li', { class: 'static', text: 'Nothing matches.' }));
  };
  q.addEventListener('input', draw);
  draw();
  box.append(q, out);
  return box;
}

function viewCalc() {
  const num = (s) => { const t = S(s).trim(); return t === '' ? null : Number(t); };
  const ni = (id, label, hint) => el('div', { class: 'field' }, el('label', { for: id, text: label }),
    el('input', { id, type: 'number', inputmode: 'decimal', step: 'any', autocomplete: 'off' }), hint ? el('p', { class: 'hint', text: hint }) : null);
  const out = (id) => el('p', { id, class: 'result', role: 'status' });

  const V = ni('o-v', 'Volts (V)'), I = ni('o-i', 'Amps (A)'), R = ni('o-r', 'Ohms (Ω)', 'Fill in any two.');
  const oOut = out('o-out');
  const ohm = el('section', { class: 'card stack form' }, el('h2', { text: 'Ohm\u2019s law and power' }), V, I, R,
    el('button', { class: 'btn primary', type: 'button', onclick: () => {
      let v = num(V.querySelector('input').value), i = num(I.querySelector('input').value), r = num(R.querySelector('input').value);
      const given = [v, i, r].filter((x) => x !== null && !Number.isNaN(x)).length;
      if (given !== 2) { oOut.textContent = 'Fill in exactly two of volts, amps and ohms.'; return; }
      if (v === null && i !== null && r !== null) v = i * r;
      if (i === null && v !== null && r !== null) { if (r === 0) { oOut.textContent = 'Ohms cannot be zero here.'; return; } i = v / r; }
      if (r === null && v !== null && i !== null) { if (i === 0) { oOut.textContent = 'Amps cannot be zero here.'; return; } r = v / i; }
      const p = v * i;
      oOut.textContent = `Volts ${v.toFixed(2)} V · Amps ${i.toFixed(3)} A · Ohms ${r.toFixed(3)} Ω · Power ${p.toFixed(2)} W`;
    } }, 'Work out'), oOut);

  const cA = ni('d-i', 'Current (A)'), cL = ni('d-l', 'One-way length (m)'), cS = ni('d-s', 'Wire cross-section (mm²)', 'Check the wire size on the wire or in the wiring data.'), cV = ni('d-v', 'Supply voltage (V)', 'Usually 12 V on a car.');
  cV.querySelector('input').value = '12';
  const dOut = out('d-out');
  const drop = el('section', { class: 'card stack form' }, el('h2', { text: 'Voltage drop (copper)' }), cA, cL, cS, cV,
    el('button', { class: 'btn primary', type: 'button', onclick: () => {
      const i = num(cA.querySelector('input').value), l = num(cL.querySelector('input').value),
        s = num(cS.querySelector('input').value), sv = num(cV.querySelector('input').value) || 12;
      if ([i, l, s].some((x) => x === null || Number.isNaN(x) || x <= 0)) { dOut.textContent = 'Enter current, length and wire size above zero.'; return; }
      const drop = (2 * l * i * 0.0175) / s;
      dOut.textContent = `Drop ${drop.toFixed(2)} V, which is ${((drop / sv) * 100).toFixed(1)}% of ${sv} V. Two wires are counted (out and back). Check the workshop manual\u2019s limit for that circuit.`;
    } }, 'Work out'), dOut);

  const fW = ni('f-w', 'Load power (W)'), fV = ni('f-v', 'Supply voltage (V)');
  fV.querySelector('input').value = '12';
  const fOut = out('f-out');
  const fuse = el('section', { class: 'card stack form' }, el('h2', { text: 'Load current' }), fW, fV,
    el('button', { class: 'btn primary', type: 'button', onclick: () => {
      const w = num(fW.querySelector('input').value), v = num(fV.querySelector('input').value);
      if (!w || !v || w <= 0 || v <= 0) { fOut.textContent = 'Enter power and voltage above zero.'; return; }
      fOut.textContent = `Current ${(w / v).toFixed(2)} A. This does not pick a fuse. Take the fuse rating from the handbook or wire chart, so the fuse protects the wire.`;
    } }, 'Work out'), fOut);

  return el('section', { class: 'stack' }, el('h1', { text: 'Calculators' }),
    el('p', { class: 'muted', text: 'Rough workshop sums. Check results against the manufacturer\u2019s data.' }),
    ohm, drop, fuse);
}

/* ---------- more ---------- */

const DATA_FILES = ['codes.json', 'codes-make.json', 'code-steps.json', 'pids.json', 'vin.json', 'ref.json', 'makes.json', 'engines.json', 'links.json', 'credits.json'];

// Fetches every data file (and every codes/XX.json) so the service worker keeps a copy.
async function downloadEverything(onProgress) {
  const files = [...DATA_FILES];
  const codes = await idx.codes();
  if (codes.ok) {
    for (const p of new Set(codes.list.map((x) => x.c.slice(0, 2).toUpperCase()))) files.push(`codes/${p}.json`);
  }
  let done = 0, failed = [];
  for (const f of files) {
    try {
      const r = await fetch('./data/' + f, { cache: 'no-cache' });
      if (!r.ok) failed.push(f); else await r.arrayBuffer();
    } catch { failed.push(f); }
    done++;
    onProgress(done, files.length);
  }
  return { total: files.length, failed };
}

function viewMore() {
  const theme = localStorage.getItem('bex-theme') || 'system';
  const sel = el('select', { id: 'theme', 'aria-label': 'Theme' },
    [['system', 'Follow the system'], ['light', 'Light'], ['dark', 'Dark']].map(([v, t]) => el('option', { value: v, text: t })));
  sel.value = theme;
  sel.addEventListener('change', () => { localStorage.setItem('bex-theme', sel.value); applyTheme(); });
  const offlineMsg = el('p', { class: 'hint', role: 'status' });
  const offlineBtn = el('button', { class: 'btn', type: 'button', onclick: async () => {
    if (!navigator.serviceWorker?.controller) {
      offlineMsg.textContent = 'Reload the page once, so offline support can start, then try again.';
      return;
    }
    offlineBtn.disabled = true;
    offlineMsg.textContent = 'Downloading…';
    const r = await downloadEverything((n, t) => { offlineMsg.textContent = `Downloading… ${n} of ${t}`; });
    offlineBtn.disabled = false;
    offlineMsg.textContent = r.failed.length
      ? `Done, but ${r.failed.length} file(s) are missing: ${r.failed.slice(0, 5).join(', ')}`
      : `Done. All ${r.total} data files are stored for offline use.`;
  } }, 'Download everything for offline use');
  return el('section', { class: 'stack' }, el('h1', { text: 'More' }),
    el('ul', { class: 'list' },
      el('li', null, el('a', { class: 'row', href: '#/more/links' }, el('span', { class: 'row-title', text: 'Links by make' }))),
      el('li', null, el('a', { class: 'row', href: '#/more/engines' }, el('span', { class: 'row-title', text: 'Engines' }))),
      el('li', null, el('a', { class: 'row', href: '#/more/backup' }, el('span', { class: 'row-title', text: 'Backup and restore' }))),
      el('li', null, el('a', { class: 'row', href: '#/more/credits' }, el('span', { class: 'row-title', text: 'Credits and licences' })))),
    el('section', { class: 'card stack' }, el('h2', { text: 'Offline' }),
      el('p', { class: 'hint', text: 'A code you open is kept for offline use automatically. This stores all of them.' }),
      offlineBtn, offlineMsg),
    el('div', { class: 'field' }, el('label', { for: 'theme', text: 'Appearance' }), sel));
}

async function viewLinks(params) {
  const lk = await idx.links();
  const box = el('section', { class: 'stack' }, el('h1', { text: 'Links by make' }));
  if (!lk.ok) { box.append(missing('links.json', 'Links')); return box; }
  const makeIn = el('input', { id: 'lk-make', list: 'lk-dl', value: params.get('make') || '', autocomplete: 'off', placeholder: 'Pick a make, or leave empty for general links' });
  const dl = el('datalist', { id: 'lk-dl' }, [...new Set(lk.list.map((l) => S(l.m)).filter(Boolean))].sort().map((m) => el('option', { value: m })));
  const out = el('div', { class: 'stack' });
  const draw = () => {
    const m = norm(makeIn.value).trim();
    const hits = lk.list.filter((l) => !l.m || (m && norm(l.m) === m));
    const cats = new Map();
    for (const l of hits) { const c = S(l.cat) || 'Other'; if (!cats.has(c)) cats.set(c, []); cats.get(c).push(l); }
    setKids(out, hits.length ? [...cats].map(([c, list]) => el('section', { class: 'stack small-gap' }, el('h2', { text: c }),
      el('ul', { class: 'plain' }, list.map((l) => el('li', null, extLink(l.u, S(l.t) || S(l.u)), l.n ? el('p', { class: 'hint', text: S(l.n) }) : null)))))
      : notice('No links for that make yet.'));
  };
  makeIn.addEventListener('input', draw);
  draw();
  box.append(el('label', { for: 'lk-make', class: 'sr-only', text: 'Make' }), makeIn, dl, out);
  return box;
}

async function viewEngines(params) {
  const eng = await idx.engines();
  const box = el('section', { class: 'stack' }, el('h1', { text: 'Engines' }));
  if (!eng.ok) { box.append(missing('engines.json', 'Engines')); return box; }
  const q = el('input', { type: 'search', placeholder: 'Engine code, make or fuel', 'aria-label': 'Filter engines', autocomplete: 'off', value: params.get('q') || '' });
  const out = el('div', { class: 'stack' });
  let limit = PAGE;
  const draw = () => {
    const t = norm(q.value).trim();
    const hits = eng.list.filter((x) => !t || x.hay.includes(t));
    const shown = hits.slice(0, limit).map((x) => {
      const r = x.rec;
      return engineCard(r);
    });
    setKids(out, shown.length ? shown : notice('No engines match.'),
      hits.length > limit ? el('button', { class: 'btn', type: 'button', onclick: () => { limit += PAGE; draw(); } }, `Show more (${hits.length - limit} left)`) : null);
  };
  q.addEventListener('input', () => { limit = PAGE; draw(); });
  draw();
  box.append(q, out);
  return box;
}

// One card per engine record. The same code can appear more than once (different power), so each is shown.
function engineCard(r) {
  const specs = [r.fuel && S(r.fuel), r.cc && `${r.cc} cc`, r.kw && `${r.kw} kW`, r.nm && `${r.nm} Nm`].filter(Boolean).join(' · ');
  const makes = A(r.m).map(S).filter(Boolean).join(', ');
  const cars = A(r.cars).map(S).filter(Boolean).join(', ') || S(r.cars);
  const srcs = [...A(r.srcs), r.src].map(S).filter(Boolean);
  return el('article', { class: 'card stack small-gap' },
    el('h2', { text: S(r.code) }),
    makes ? el('p', { text: makes + (r.years ? ' · ' + yearsText(r.years) : '') }) : (r.years ? el('p', { text: yearsText(r.years) }) : null),
    specs ? el('p', { class: 'muted', text: specs }) : null,
    cars ? el('p', { class: 'small', text: 'Cars: ' + cars }) : null,
    srcs.length ? el('p', { class: 'small' }, 'Source: ', srcs.map((u, i) => [i ? ', ' : '', extLink(u, 'page ' + (i + 1))])) : null);
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

function dataURLToBlob(url, type) {
  const i = url.indexOf(',');
  const bin = atob(url.slice(i + 1));
  const bytes = new Uint8Array(bin.length);
  for (let n = 0; n < bin.length; n++) bytes[n] = bin.charCodeAt(n);
  return new Blob([bytes], { type });
}

async function exportBackup() {
  const { cars, jobs, fuses, diagrams } = await allUserRecords();
  const dg = await Promise.all(diagrams.map(async (d) => ({
    id: d.id, carId: d.carId, label: d.label, name: d.name, type: d.type, size: d.size, date: d.date,
    data: await blobToDataURL(d.blob),
  })));
  const payload = { app: 'bex-motors', format: 1, exported: new Date().toISOString(), cars, jobs, fuses, diagrams: dg };
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: `bex-motors-backup-${today()}.json`, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  localStorage.setItem('bex-last-export', today());
  return { cars: cars.length, jobs: jobs.length, fuses: fuses.length, diagrams: dg.length };
}

const TYPE_OK = /^data:(image\/(png|jpeg|webp|gif)|application\/pdf);base64,/;
function cleanRec(r, fields) {
  const out = {};
  for (const [k, t] of Object.entries(fields)) {
    const v = r[k];
    if (v == null) continue;
    if (t === 's' && typeof v === 'string') out[k] = v.slice(0, 5000);
    else if (t === 'n' && typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

async function parseBackup(file) {
  if (file.size > 300 * 1024 * 1024) throw new Error('That file is too large to import.');
  let data;
  try { data = JSON.parse(await file.text()); } catch { throw new Error('This is not a Bex Motors backup file.'); }
  if (!data || data.app !== 'bex-motors' || data.format !== 1) throw new Error('This is not a Bex Motors backup file.');
  const cars = A(data.cars).filter((r) => r && typeof r.id === 'string' && r.id)
    .map((r) => ({ id: r.id, ...cleanRec(r, { make: 's', model: 's', year: 'n', engine: 's', reg: 's', vin: 's', mileage: 'n', notes: 's', created: 'n', updated: 'n' }) }));
  const carIds = new Set(cars.map((c) => c.id));
  const jobs = A(data.jobs).filter((r) => r && typeof r.id === 'string' && typeof r.carId === 'string')
    .map((r) => ({ id: r.id, carId: r.carId, ...cleanRec(r, { date: 's', fault: 's', code: 's', fixed: 's' }) }));
  const fuses = A(data.fuses).filter((r) => r && typeof r.id === 'string' && typeof r.carId === 'string')
    .map((r) => ({ id: r.id, carId: r.carId, ...cleanRec(r, { number: 's', amps: 's', feeds: 's', source: 's' }) }));
  const diagrams = [];
  let badFiles = 0;
  for (const r of A(data.diagrams)) {
    if (!r || typeof r.id !== 'string' || typeof r.carId !== 'string' || typeof r.data !== 'string') { badFiles++; continue; }
    if (!TYPE_OK.test(r.data) || !FILE_TYPES.includes(String(r.type))) { badFiles++; continue; }
    const type = String(r.type);
    diagrams.push({ id: r.id, carId: r.carId, label: S(r.label).slice(0, 120) || 'Diagram', name: S(r.name).slice(0, 200), type, size: 0, date: S(r.date), blob: dataURLToBlob(r.data, type) });
  }
  // Keep only children that point at a car in the file or at one already here.
  const existing = new Set((await store.getAll('cars')).map((c) => c.id));
  const ok = (r) => carIds.has(r.carId) || existing.has(r.carId);
  const keepJobs = jobs.filter(ok), keepFuses = fuses.filter(ok), keepDiag = diagrams.filter(ok);
  const skipped = (jobs.length - keepJobs.length) + (fuses.length - keepFuses.length) + (diagrams.length - keepDiag.length) + badFiles;
  return { cars, jobs: keepJobs, fuses: keepFuses, diagrams: keepDiag, skipped };
}

async function viewBackup() {
  const last = localStorage.getItem('bex-last-export');
  const msg = el('p', { role: 'status', class: 'hint' });
  const errBox = el('p', { class: 'error', role: 'alert' });
  const exportBtn = el('button', { class: 'btn primary', type: 'button', onclick: async () => {
    errBox.textContent = '';
    try {
      const n = await exportBackup();
      msg.textContent = `Exported ${n.cars} cars, ${n.jobs} jobs, ${n.fuses} fuses and ${n.diagrams} diagrams.`;
      const lastEl = $('#last-export'); if (lastEl) lastEl.textContent = 'Last backup: ' + today();
    } catch (e) { errBox.textContent = 'Could not make the backup: ' + e.message; console.error(e); }
  } }, 'Download backup');
  const file = el('input', { id: 'imp-file', type: 'file', accept: 'application/json,.json' });
  const importBtn = el('button', { class: 'btn', type: 'button', onclick: async () => {
    errBox.textContent = ''; msg.textContent = '';
    const f = file.files[0];
    if (!f) { errBox.textContent = 'Choose a backup file first.'; return; }
    let p;
    try { p = await parseBackup(f); } catch (e) { errBox.textContent = e.message; return; }
    const total = p.cars.length + p.jobs.length + p.fuses.length + p.diagrams.length;
    if (!total) { errBox.textContent = 'The file has nothing to import.'; return; }
    const sure = await confirmBox(`Import ${p.cars.length} cars, ${p.jobs.length} jobs, ${p.fuses.length} fuses and ${p.diagrams.length} diagrams? Records with the same id are replaced. Nothing is deleted.${p.skipped ? ` ${p.skipped} item(s) in the file were skipped as invalid.` : ''}`, 'Import', false);
    if (!sure) return;
    try {
      await store.putMany({ cars: p.cars, jobs: p.jobs, fuses: p.fuses, diagrams: p.diagrams.map(({ blob, ...m }) => ({ ...m, blob })) });
      msg.textContent = 'Import done.';
      toast('Import done.');
    } catch (e) { errBox.textContent = 'Import failed: ' + e.message; console.error(e); }
  } }, 'Import file');

  return el('section', { class: 'stack' }, el('h1', { text: 'Backup and restore' }),
    notice('Backups are single JSON files with photos and PDFs inside them. Keep a copy somewhere safe, such as a USB stick or cloud drive you already use.'),
    el('p', { id: 'last-export', class: 'hint', text: last ? 'Last backup: ' + last : 'No backup made yet on this device.' }),
    el('section', { class: 'card stack' }, el('h2', { text: 'Back up' }), exportBtn),
    el('section', { class: 'card stack' }, el('h2', { text: 'Restore' }),
      el('label', { for: 'imp-file', text: 'Backup file' }), file,
      el('p', { class: 'hint', text: 'Import adds the records to what is here. It asks first and deletes nothing.' }), importBtn),
    msg, errBox);
}

async function viewCredits() {
  const cr = await idx.credits();
  const box = el('section', { class: 'stack' }, el('h1', { text: 'Credits and licences' }),
    el('p', { text: 'Bex Motors is a personal workshop tool. It has no accounts, no tracking and no server.' }));
  if (!cr.ok) { box.append(missing('credits.json', 'Credits')); return box; }
  if (!cr.list.length) box.append(notice('No data credits listed yet.'));
  for (const c of cr.list) {
    box.append(el('section', { class: 'card stack' },
      el('h2', { text: S(c.name) }),
      el('p', null, 'Licence: ', c.licenceUrl ? extLink(c.licenceUrl, S(c.licence)) : S(c.licence)),
      c.url ? el('p', null, 'Source: ', extLink(c.url, S(c.url))) : null,
      c.attribution ? el('p', { text: S(c.attribution) }) : null,
      A(c.files).length ? el('p', { class: 'small', text: 'Files: ' + A(c.files).map(S).join(', ') }) : null,
      c.changes ? el('p', { class: 'small', text: 'Changes: ' + S(c.changes) }) : null));
  }
  return box;
}

/* ---------- circuits (optional module written separately) ---------- */

async function viewCircuits(id) {
  const host = el('div', { id: 'circuits-host' });
  const node = el('section', { class: 'stack' }, el('h1', { text: 'Circuits' }), host);
  node._after = async () => {
    try {
      const mod = await import('./circuits.js');
      if (typeof mod.mountCircuits !== 'function') throw new Error('mountCircuits is not exported');
      await mod.mountCircuits(host, id);
    } catch (e) {
      console.warn('Circuits not loaded:', e.message);
      setKids(host, notice('Circuits are not available yet: circuits.js is missing or did not load.', 'warn'));
    }
  };
  return node;
}

/* ---------- routing ---------- */

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs = ''] = raw.split('?');
  const parts = path.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  return { parts, params: new URLSearchParams(qs) };
}

function pick(parts, params) {
  const [a, b, c, d] = parts;
  switch (a) {
    case undefined:
    case 'search': return () => viewSearch(params);
    case 'code': return () => viewCode(b || '');
    case 'cars': return () => viewCars();
    case 'car':
      if (b === 'new') return () => viewCarForm(null, params);
      if (c === 'edit') return () => viewCarForm(b, params);
      if (c === 'diagram') return () => viewDiagram(b, d);
      return () => viewCar(b, params);
    case 'circuits': return () => viewCircuits(b);
    case 'ref':
      if (b === 'pids') return () => viewPids();
      if (b === 'calc') return () => viewCalc();
      return () => viewRef(b, params);
    case 'more':
      if (b === 'links') return () => viewLinks(params);
      if (b === 'engines') return () => viewEngines(params);
      if (b === 'backup') return () => viewBackup();
      if (b === 'credits') return () => viewCredits();
      return () => viewMore();
    default: return () => notFound();
  }
}

const NAV = { search: 'search', code: 'search', cars: 'cars', car: 'cars', circuits: 'circuits', ref: 'ref', more: 'more' };

let token = 0;
async function route() {
  const my = ++token;
  const { parts, params } = parseHash();
  const tab = NAV[parts[0] || 'search'] || 'search';
  for (const a of document.querySelectorAll('nav.bottom a')) {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  revokeUrls();
  pageTitle('');
  setKids(view, el('p', { class: 'muted', text: 'Loading…' }));
  let node;
  try {
    node = await pick(parts, params)();
  } catch (e) {
    console.error(e);
    node = notice('This page could not be shown: ' + e.message, 'warn');
  }
  if (my !== token) return;
  setKids(view, node);
  view.dataset.ready = location.hash;
  if (node._after) node._after();
  window.scrollTo(0, 0);
  if (!node._after) view.focus({ preventScroll: true });
}

/* ---------- theme ---------- */

function applyTheme() {
  const t = localStorage.getItem('bex-theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
}

/* ---------- start ---------- */

applyTheme();
window.addEventListener('hashchange', route);
window.addEventListener('error', (e) => console.error(e.error || e.message));
window.addEventListener('unhandledrejection', (e) => console.error(e.reason));
if (!location.hash) history.replaceState(null, '', '#/search');
route();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js', { scope: './' }).catch((e) => console.warn('Offline mode unavailable:', e.message));
}
navigator.storage?.persist?.().catch(() => {});
