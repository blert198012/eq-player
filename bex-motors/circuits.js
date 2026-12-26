// Bex Motors: circuits.js
// Generic teaching circuits, drawn from data, solved with a resistive nodal solver.
// Pure functions (circuits, solve, measure) have no DOM dependency so they run in Node.

export const GENERIC_NOTE = 'Generic circuit. Wire colours and pin numbers on a real car will differ.';

// Model constants (ohms, amps). Steady state only: no inrush, no inductance.
const WIRE_R = 0.01;      // healthy plug connection or earth lead
const SWITCH_R = 0.01;    // closed switch
const FUSE_R = 0.005;     // intact fuse
const CONTACT_R = 0.005;  // closed relay contact
const SHORT_R = 0.01;     // default short-circuit resistance
const BATT_R = 0.01;      // battery internal resistance, good battery
const FUSE_BLOW = 1.35;   // a blade fuse carries its rating and blows somewhere above it (135 % used here)
const PICKUP_A = 0.10;    // relay coil current that pulls the armature in
const DROP_A = 0.05;      // relay coil current below which it drops out (hysteresis)
const MODULE_ON_V = 6;    // a control module needs at least this supply to work
const JOINED_R = 0.05;    // anything below this counts as a plain connection when the wires are styled
const MAX_ITER = 12;      // relay / fuse settle cap; beyond this we report oscillation
const LIVE_V = 1.0;       // node above this (volts) counts as live
const LIVE_A = 0.01;      // current above this (amps) counts as flowing

// ---------- linear algebra ----------

// Gaussian elimination with partial pivoting. Returns null if singular.
function gauss(A, b) {
  const n = b.length;
  for (let k = 0; k < n; k++) {
    let p = k;
    for (let i = k + 1; i < n; i++) if (Math.abs(A[i][k]) > Math.abs(A[p][k])) p = i;
    if (Math.abs(A[p][k]) < 1e-15) return null;
    [A[k], A[p]] = [A[p], A[k]];
    [b[k], b[p]] = [b[p], b[k]];
    for (let i = k + 1; i < n; i++) {
      const f = A[i][k] / A[k][k];
      if (f === 0) continue;
      for (let j = k; j < n; j++) A[i][j] -= f * A[k][j];
      b[i] -= f * b[k];
    }
  }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let j = i + 1; j < n; j++) s -= A[i][j] * x[j];
    x[i] = s / A[i][i];
  }
  return x;
}

// Nodal analysis. els: [{a, b, R}] resistive branches. inj: {node: amps injected}.
// ref is held at 0 V. Nodes with no resistive path to ref are floating: they are
// absent from the returned map, and callers must treat that as open (null), never 0 V.
export function nodalSolve(els, ref, inj = {}) {
  const adj = new Map();
  const link = (x, y) => {
    if (!adj.has(x)) adj.set(x, []);
    adj.get(x).push(y);
  };
  for (const e of els) { link(e.a, e.b); link(e.b, e.a); }

  const reach = [ref];
  const seen = new Set([ref]);
  for (let i = 0; i < reach.length; i++) {
    for (const n of adj.get(reach[i]) || []) {
      if (!seen.has(n)) { seen.add(n); reach.push(n); }
    }
  }
  const unk = reach.filter((n) => n !== ref);
  const idx = new Map(unk.map((n, i) => [n, i]));
  const N = unk.length;
  const A = Array.from({ length: N }, () => new Array(N).fill(0));
  const b = new Array(N).fill(0);
  for (const n of unk) b[idx.get(n)] = inj[n] || 0;

  for (const e of els) {
    if (!seen.has(e.a)) continue; // a and b are always both reachable or both not
    const G = 1 / e.R;
    const ia = idx.get(e.a);
    const ib = idx.get(e.b);
    if (ia !== undefined) A[ia][ia] += G;
    if (ib !== undefined) A[ib][ib] += G;
    if (ia !== undefined && ib !== undefined) { A[ia][ib] -= G; A[ib][ia] -= G; }
  }

  const x = N ? gauss(A, b) : [];
  if (N && !x) return null;
  const out = { [ref]: 0 };
  for (const n of unk) out[n] = x[idx.get(n)];
  return out;
}

// ---------- network build ----------

// Relay coil and contact terminals. A starter solenoid has the same parts with other terminal names.
const RELAY_T = { coil: ['86', '85'], com: '30', no: '87', nc: '87a' };
const SOLENOID_T = { coil: ['50', '31'], com: '30', no: 'M', nc: null };
const relayTerms = (p) => (p.solenoid ? SOLENOID_T : RELAY_T);

// Turn a circuit's parts into resistive branches for the current state.
// Every branch is {id, a, b, R, pa, pb}: pa and pb are the pins it uses, so that the drawing
// can show the current in each stretch of wire. inj is current fed in by sources.
function buildNetwork(circuit, ctx) {
  const els = [];
  const inj = {};
  const f = ctx.fault;
  const mode = (id) => (f && f.part === id ? f.mode : null);
  const add = (p, id, pa, pb, R) => els.push({ id, part: p.id, pa, pb, a: p.pins[pa], b: p.pins[pb], R });
  // Thevenin EMF + internal resistance, stamped as its Norton equivalent.
  const source = (p, id, pa, pb, E, R) => {
    add(p, id, pa, pb, R);
    els[els.length - 1].E = E;
    inj[p.pins[pa]] = (inj[p.pins[pa]] || 0) + E / R;
    inj[p.pins[pb]] = (inj[p.pins[pb]] || 0) - E / R;
  };

  for (const p of circuit.parts) {
    const m = mode(p.id);
    if (p.kind === 'battery') {
      if (!ctx.supply) continue;
      const R = m === 'resist' ? f.R : ctx.charging.has(p.id) && p.RiCharge ? p.RiCharge : p.Ri;
      source(p, p.id, '+', '-', p.E, R);
    } else if (p.kind === 'alternator') {
      // Generates only with the engine turning. Its diodes let no current back in (ctx.blocked).
      if (!ctx.supply || !ctx.sw[p.gate] || m === 'open' || ctx.blocked.has(p.id)) continue;
      source(p, p.id, '+', '-', m === 'emf' ? f.E : p.E, p.Ri);
    } else if (p.kind === 'wire' || p.kind === 'earth' || p.kind === 'load') {
      if (m === 'open') continue;
      // With the meter on ohms a lamp is cold and a motor is standing still: use the at-rest resistance.
      const R = m === 'resist' ? f.R : ctx.cold && p.Rrest ? p.Rrest : p.R;
      add(p, p.id, 'a', 'b', R);
    } else if (p.kind === 'switch') {
      if (ctx.sw[p.id] && m !== 'open') add(p, p.id, 'a', 'b', SWITCH_R);
    } else if (p.kind === 'fuse') {
      if (!ctx.blown.has(p.id) && m !== 'open') add(p, p.id, 'a', 'b', FUSE_R);
    } else if (p.kind === 'relay') {
      const t = relayTerms(p);
      if (m !== 'open') add(p, p.id + '#coil', t.coil[0], t.coil[1], p.coilR);
      if (ctx.energised[p.id]) add(p, p.id + '#no', t.com, t.no, p.contactR || CONTACT_R);
      else if (t.nc) add(p, p.id + '#nc', t.com, t.nc, p.contactR || CONTACT_R);
    } else if (p.kind === 'module') {
      // Control module: its own supply current, plus a weak 2.5 V bias on each bus line when awake.
      add(p, p.id + '#supply', '30', '31', p.R);
      const E = ctx.awake.has(p.id) ? 2.5 : 0;
      source(p, p.id + '#H', 'H', '31', E, p.biasR);
      source(p, p.id + '#L', 'L', '31', E, p.biasR);
    }
  }
  if (f && f.mode === 'short') els.push({ id: 'fault', part: 'fault', pa: 'a', pb: 'b', a: f.a, b: f.b, R: f.R || SHORT_R });
  return { els, inj };
}

// ---------- public solver ----------

// state: { switches:{id:bool}, relays:{id:bool} (hysteresis start), fault:'id'|null,
//          blown:[fuseId], supply:bool }
// Returns:
//   v          {node: volts | absent when floating}
//   currents   {elementId: amps, first pin to second; sources: amps out of +}
//   pinCurrent {'PART.pin': amps leaving the part into the wire at that pin}
//   netCurrent {node: amps flowing through the node's wires}
//   energised  {relayId: bool}  contact position (true = pulled over to 87)
//   blown      [fuseId] latched blown fuses (includes state.blown)
//   stable     bool  (false = relay/fuse logic did not settle: oscillation)
//   iterations number
function settle(circuit, state = {}, cold = false) {
  const faultId = state.fault || null;
  const faultDef = faultId && circuit.faults ? circuit.faults[faultId] : null;
  const fault = faultDef ? { ...faultDef, id: faultId } : null;
  const byKind = (k) => circuit.parts.filter((p) => p.kind === k);
  const relays = byKind('relay');
  const ctx = {
    sw: state.switches || {},
    fault,
    cold,
    supply: state.supply !== false,
    blown: new Set(state.blown || []),
    energised: {},
    charging: new Set(),   // batteries currently being charged
    blocked: new Set(),    // alternators whose diodes are blocking
    awake: new Set(),      // control modules with a good supply
  };
  for (const r of relays) ctx.energised[r.id] = !!(state.relays && state.relays[r.id]);

  let res = null;
  let net = null;
  let stable = false;
  let iterations = 0;
  for (let it = 1; it <= MAX_ITER; it++) {
    iterations = it;
    net = buildNetwork(circuit, ctx);
    const v = nodalSolve(net.els, 'GND', net.inj) || { GND: 0 };
    const currents = {};
    const pinCurrent = {};
    const touch = {};
    for (const e of net.els) {
      const known = v[e.a] !== undefined && v[e.b] !== undefined;
      // Current from pin a through the part to pin b (a source pushes the other way).
      const I = known ? (v[e.a] - v[e.b] - (e.E || 0)) / e.R : 0;
      currents[e.id] = e.E === undefined ? I : -I;
      pinCurrent[`${e.part}.${e.pa}`] = (pinCurrent[`${e.part}.${e.pa}`] || 0) - I;
      pinCurrent[`${e.part}.${e.pb}`] = (pinCurrent[`${e.part}.${e.pb}`] || 0) + I;
      touch[e.a] = (touch[e.a] || 0) + Math.abs(I);
      touch[e.b] = (touch[e.b] || 0) + Math.abs(I);
    }
    const netCurrent = {};
    for (const n of Object.keys(touch)) netCurrent[n] = touch[n] / 2;
    res = { v, currents, pinCurrent, netCurrent };

    let changed = false;
    const put = (set, id, want) => {
      if (want === set.has(id)) return;
      if (want) set.add(id); else set.delete(id);
      changed = true;
    };
    const next = {};
    for (const r of relays) {
      const forced = fault && fault.part === r.id;
      const I = Math.abs(currents[r.id + '#coil'] || 0);
      if (forced && fault.mode === 'stuck-on') next[r.id] = true;
      else if (forced && fault.mode === 'stuck-off') next[r.id] = false;
      else next[r.id] = I >= (ctx.energised[r.id] ? r.dropA || DROP_A : r.pickA || PICKUP_A);
      if (next[r.id] !== ctx.energised[r.id]) changed = true;
    }
    for (const fu of byKind('fuse')) {
      if (Math.abs(currents[fu.id] || 0) > fu.rating * FUSE_BLOW) put(ctx.blown, fu.id, true);
    }
    for (const b of byKind('battery')) put(ctx.charging, b.id, (currents[b.id] || 0) < -1e-9);
    for (const a of byKind('alternator')) if ((currents[a.id] || 0) < -1e-6) put(ctx.blocked, a.id, true);
    for (const m of byKind('module')) put(ctx.awake, m.id, (v[m.pins[30]] ?? 0) - (v[m.pins[31]] ?? 0) > MODULE_ON_V);
    ctx.energised = next;
    if (!changed) { stable = true; break; }
  }
  return {
    net,
    out: { ...res, energised: { ...ctx.energised }, blown: [...ctx.blown], awake: [...ctx.awake], stable, iterations },
  };
}

const solveCircuit = (circuit, state) => settle(circuit, state).out;

// A reading between two terminals.
//   volts: { kind:'volts', value } or { kind:'open' }
//   ohms (supply must be off): { kind:'ohms', value } | { kind:'open' } | { kind:'short' }
//   ohms with supply on: { kind:'need-supply-off' }
export function measure(circuit, state, pa, pb, mode = 'volts') {
  if (mode === 'ohms') {
    if (state.supply !== false) return { kind: 'need-supply-off' };
    if (pa === pb) return { kind: 'short', value: 0 };
    const { els } = settle(circuit, state, true).net;
    const v = nodalSolve(els, pb, { [pa]: 1 });   // 1 A forced in at pa, out at pb
    if (!v || v[pa] === undefined) return { kind: 'open' };
    if (v[pa] < 0.05) return { kind: 'short', value: v[pa] };
    return { kind: 'ohms', value: v[pa] };
  }
  if (pa === pb) return { kind: 'volts', value: 0 };
  const v = solveCircuit(circuit, state).v;
  const va = v[pa];
  const vb = v[pb];
  if (va === undefined || vb === undefined) return { kind: 'open' };   // floating: open, not 0 V
  return { kind: 'volts', value: va - vb };
}

export const LIMITS = { LIVE_V, LIVE_A, PICKUP_A, DROP_A, MAX_ITER, FUSE_BLOW };

// ---------- circuit data (generic teaching circuits, all values are model values) ----------
// Each circuit holds a netlist (parts with pins -> node names) and a position for every part.
// 'GND' is the car body (chassis), joined to battery negative.
// Wires are never listed by hand: every node is drawn as one trunk line with a square branch to each
// of its pins, so a pin in the netlist cannot be left off the drawing. `wires` only says where the
// trunk runs: {NODE: {y}} or {NODE: {x}}, plus `via` corner points for a branch that must go round something.
// Nodes whose pins already line up need no entry. `bar` is the height of the chassis line.

const battery = (x, y, extra = {}) => ({ id: 'BATT', kind: 'battery', pins: { '+': 'BPLUS', '-': 'GND' }, E: 12.6, Ri: BATT_R, x, y, label: 'Battery', ...extra });
const fuse = (id, x, y, rating, a, b, label, extra = {}) => ({ id, kind: 'fuse', rating, pins: { a, b }, x, y, label, ...extra });
const sw = (id, x, y, a, b, label, extra = {}) => ({ id, kind: 'switch', pins: { a, b }, x, y, label, ...extra });
// load: R in ohms while working; Rrest = what a meter finds with it cold or standing still.
const load = (id, x, y, look, R, Rrest, a, b, label, extra = {}) => ({ id, kind: 'load', look, R, Rrest, pins: { a, b }, x, y, label, ...extra });
const plug = (id, x, y, a, b, label, extra = {}) => ({ id, kind: 'wire', R: WIRE_R, pins: { a, b }, x, y, label, ...extra });
// earth point: ring terminal bolted to the body. y is the chassis line.
const earthPoint = (id, x, y, a, label, extra = {}) => ({ id, kind: 'earth', R: WIRE_R, pins: { a, b: 'GND' }, x, y, label, ...extra });
const relay = (id, x, y, pins, label, extra = {}) => ({ id, kind: 'relay', coilR: 70, pins, x, y, label, ...extra });

const FIVE_PIN = 'This relay has a fifth pin, 87a, which is joined to 30 while the relay is at rest. Nothing is connected to it here. Many relays have only four pins and no 87a.';

// Four circuits share one shape: battery, two fuses, relay, one load.
function relayCircuit({ relayId, relayLabel, n30, n87, nc, n86, n85, feedFuse, switchId, switchLabel, plugId, plugLabel, loadPart, na, nb, earthId, earthLabel, ...rest }) {
  return {
    bar: 516,
    parts: [
      battery(34, 330),
      fuse('F2', 120, 72, 7.5, 'BPLUS', n86, 'Coil\nfuse'),
      fuse('F1', 196, 72, feedFuse[0], 'BPLUS', n30, feedFuse[1]),
      relay(relayId, 120, 188, { 30: n30, 87: n87, '87a': nc, 86: n86, 85: n85 }, relayLabel),
      sw(switchId, 120, 328, n85, 'GND', switchLabel),
      plug(plugId, 220, 304, n87, na, plugLabel),
      load(loadPart.id, 220, 404, loadPart.look, loadPart.R, loadPart.Rrest, na, nb, loadPart.label),
      earthPoint(earthId, 220, 516, nb, earthLabel),
    ],
    switches: [switchId],
    wires: { BPLUS: { y: 24 }, GND: { y: 516 } },
    ...rest,
  };
}

const HEADLIGHTS = {
  id: 'headlights',
  title: 'Headlights with relay',
  summary: 'The switch works a relay, and the relay feeds both headlamps. The switch carries only the small coil current.',
  how: [
    'The battery feeds relay pin 30 through the 15 A lamp fuse, and coil pin 86 through the 7.5 A coil fuse.',
    'Pins 86 and 85 are the coil. The switch joins 85 to earth, so it carries only about 0.2 A.',
    'When the switch closes, the coil pulls the moving contact from 87a over to 87. Pin 87 then feeds both lamps, about 5 A each, and each lamp returns to earth at its own earth point.',
    FIVE_PIN,
    'Many cars fuse the left and right lamp separately, so one blown fuse cannot put both out. Newer cars often switch the lamps from a control module with no separate relay.',
  ],
  test: [
    'Switch off: 30, 86 and 87a read battery voltage. 85 also reads battery voltage, because it is fed through the coil. 87 reads 0 V.',
    'Switch on: 85 drops to nearly 0 V, the relay clicks and 87 reads within about 0.3 V of the battery. 87a is now joined to nothing: a real meter shows about 0 V or a drifting figure.',
    '85 stays at battery voltage with the switch on: the switch or its earth is open. 86 at 0 V: check the coil fuse.',
    'One lamp dim: with the lamps on, measure from the lamp earth pin to the chassis. More than about 0.2 V means a poor earth.',
    'Battery disconnected: 86 to 85 reads about 70 Ω here (real coils are commonly 50 to 120 Ω). Open means a broken coil.',
    'A cold filament reads far less than Ohm\'s law suggests, often well under 1 Ω, and with both lamps plugged in you read the two in parallel. Unplug a bulb to test it.',
  ],
  bar: 530,
  parts: [
    battery(34, 330),
    fuse('FB', 120, 72, 7.5, 'BPLUS', 'K86', 'Coil\nfuse'),
    fuse('FH', 196, 72, 15, 'BPLUS', 'FH_OUT', 'Lamp fuse'),
    relay('K1', 120, 188, { 30: 'FH_OUT', '87a': 'HNC', 87: 'K87', 86: 'K86', 85: 'K85' }, 'Relay K1'),
    sw('SW', 120, 328, 'K85', 'GND', 'Light\nswitch'),
    plug('W87', 220, 304, 'K87', 'HL', 'Plug'),
    load('LL', 212, 418, 'lamp', 2.6, 0.25, 'HL', 'LE', 'Left\nlamp'),
    load('LR', 304, 418, 'lamp', 2.6, 0.25, 'HL', 'RE', 'Right\nlamp'),
    earthPoint('EL', 212, 530, 'LE', 'Left\nearth'),
    earthPoint('ER', 304, 530, 'RE', 'Right\nearth'),
  ],
  faults: {
    'open-feed': { label: 'Broken feed wire (relay 87 to lamps)', part: 'W87', mode: 'open' },
    'bad-earth': { label: 'Bad earth on left lamp', part: 'EL', mode: 'resist', R: 2.5 },
    'blown-fuse': { label: 'Blown lamp fuse', part: 'FH', mode: 'open' },
    'short': { label: 'Lamp feed shorted to earth', a: 'HL', b: 'GND', R: 0.01, mode: 'short', at: { a: [320, 358], up: true, text: 'Short to\nearth' } },
    'stuck-off': { label: 'Relay stuck at rest (contact does not move)', part: 'K1', mode: 'stuck-off' },
    'coil-open': { label: 'Broken relay coil', part: 'K1', mode: 'open' },
  },
  switches: ['SW'],
  wires: { BPLUS: { y: 24 }, HL: { y: 358 }, GND: { y: 530 } },
};

const HORN = relayCircuit({
  id: 'horn',
  title: 'Horn with relay',
  summary: 'The horn button works only the relay coil. The relay feeds the horn.',
  how: [
    'The horn takes about 3.5 A here, and cars with two horns take more, so a relay carries it. The button carries only the coil current, about 0.2 A.',
    'The 15 A fuse protects the horn feed. The 7.5 A fuse protects the relay coil.',
    'The button joins coil pin 85 to earth. The coil pulls the contact over to 87 and the horn is fed.',
    'The horn returns to earth through its own earth point. Many horns earth through their mounting bracket instead.',
    FIVE_PIN,
  ],
  test: [
    'Button released: 30, 86, 85 and 87a read battery voltage. 87 reads 0 V.',
    'Button pressed: 85 drops to nearly 0 V, 86 stays at battery voltage and the relay clicks. If it does not click, check the coil fuse, the button and the coil.',
    'Button pressed: 87 and the horn feed read within about 0.3 V of the battery while the horn sounds. A bigger drop means a poor contact or wire on the feed side.',
    'Battery voltage at the horn feed but no sound: measure from the horn earth pin to the chassis while pressing. Near 0 V means the horn has failed. Near battery voltage means the earth is broken.',
    'Battery disconnected: the horn reads a low resistance, about 1 Ω here. Open means a broken horn.',
  ],
  relayId: 'K2', relayLabel: 'Horn relay', n30: 'HPOS', n87: 'HORNW', nc: 'HNC', n86: 'K2_86', n85: 'K2_85',
  feedFuse: [15, 'Horn fuse'], switchId: 'HSW', switchLabel: 'Horn\nbutton', plugId: 'WH', plugLabel: 'Horn plug',
  loadPart: { id: 'HORN', look: 'horn', R: 3.6, Rrest: 1, label: 'Horn' }, na: 'HA', nb: 'HE', earthId: 'EH', earthLabel: 'Horn earth',
  faults: {
    'open-feed': { label: 'Broken horn feed wire', part: 'WH', mode: 'open' },
    'bad-earth': { label: 'Bad horn earth', part: 'EH', mode: 'resist', R: 3 },
    'blown-fuse': { label: 'Blown horn fuse', part: 'F1', mode: 'open' },
    'stuck-off': { label: 'Relay stuck at rest (contact does not move)', part: 'K2', mode: 'stuck-off' },
    'stuck-on': { label: 'Relay contacts welded (horn will not stop)', part: 'K2', mode: 'stuck-on' },
    'coil-open': { label: 'Broken relay coil', part: 'K2', mode: 'open' },
  },
});

const STARTER = {
  id: 'starter',
  title: 'Starter motor and solenoid',
  summary: 'The ignition switch feeds solenoid terminal 50. The solenoid then connects the battery cable on terminal 30 to the motor.',
  how: [
    'A thick cable runs straight from the battery to starter terminal 30, normally with no fuse. It is live all the time, so disconnect the battery before working on it.',
    'Turning the key to start feeds terminal 50. The solenoid takes about 10 A here, through its own fuse, and earths through the starter body (31).',
    'The solenoid pulls in, pushes the pinion into the flywheel and closes the heavy contact from 30 to the motor. The motor takes about 160 A here. Real figures run from about 100 A to several hundred on a big diesel.',
    'The return path is the engine block, then the engine earth strap to the body and battery. A bad strap affects everything bolted to the engine.',
    'Simplified: a real solenoid has two windings (pull-in and hold-in), and most cars add a start relay, a clutch or gearbox switch and the immobiliser.',
  ],
  test: [
    'Key off: terminal 30 reads battery voltage, about 12.6 V when fully charged. Terminal 50 reads 0 V.',
    'Cranking: measure across the battery. About 10 to 11 V is normal. Below about 9.6 V suggests a weak or flat battery, or a motor taking too much current.',
    'Cranking: terminal 50 should be close to battery voltage. If it reads 0 V, work back to the ignition switch and its fuse.',
    'Cranking, volt drop: battery + to terminal 30, and engine block to battery −. Each should be under about 0.5 V. More means a bad cable or strap.',
    'Clicks but does not turn, with full voltage on 30 and nothing on the motor terminal: the solenoid contacts are burnt.',
    'Do not judge a starter motor with the ohms range. A good one reads close to 0 Ω. Use the volt drop tests.',
  ],
  bar: 564,
  parts: [
    battery(34, 330),
    fuse('FC', 120, 72, 30, 'BPLUS', 'IGN_IN', 'Ignition\nfuse'),
    sw('IGN', 120, 192, 'IGN_IN', 'K3_50', 'Start\nkey'),
    plug('CB', 196, 168, 'BPLUS', 'SOL30', 'Main battery\ncable', { R: 0.001, cable: true }),
    relay('K3', 120, 332, { 30: 'SOL30', M: 'MOTW', 50: 'K3_50', 31: 'ENGB' }, 'Solenoid', { solenoid: true, coilR: 1.2, pickA: 6, dropA: 2.5, contactR: 0.0005 }),
    load('MOT', 220, 452, 'motor', 0.065, 0.02, 'MOTW', 'ENGB', 'Starter motor', { nominal: 10.5 }),
    earthPoint('EM', 220, 564, 'ENGB', 'Engine earth\nstrap', { R: 0.001 }),
  ],
  faults: {
    'blown-fuse': { label: 'Blown ignition fuse', part: 'FC', mode: 'open' },
    'weak-battery': { label: 'Weak battery (high internal resistance)', part: 'BATT', mode: 'resist', R: 0.05 },
    'bad-cable': { label: 'Corroded main battery cable', part: 'CB', mode: 'resist', R: 0.03 },
    'bad-earth': { label: 'Bad engine earth strap', part: 'EM', mode: 'resist', R: 0.05 },
    'stuck-off': { label: 'Solenoid contacts burnt (do not connect)', part: 'K3', mode: 'stuck-off' },
    'coil-open': { label: 'Broken solenoid winding', part: 'K3', mode: 'open' },
  },
  switches: ['IGN'],
  wires: { BPLUS: { y: 24 }, SOL30: { x: 196 }, ENGB: { y: 504 }, GND: { y: 564 } },
};

const CHARGING = {
  id: 'charging',
  title: 'Charging (alternator to battery)',
  summary: 'With the engine running, the alternator feeds the car and charges the battery through its B+ terminal.',
  how: [
    'The engine drives the alternator by belt. Its regulator holds the output at about 14.4 V.',
    'B+ goes by a thick cable to battery +, usually through a large fuse or fusible link. The alternator body is its earth, through the engine and the engine earth strap.',
    'With the engine stopped, B+ still reads battery voltage, because it is always connected to the battery. Disconnect the battery before touching it.',
    'Diodes inside the alternator stop the battery feeding back into it.',
    'Simplified: the charge warning light, the regulator control wire and smart charging are not shown. Many newer cars vary the voltage, from about 12.5 V to 15 V.',
  ],
  test: [
    'Engine stopped: a charged, rested battery reads about 12.6 V, and so does B+.',
    'Engine running: the battery should read about 13.8 to 14.7 V on a car with conventional charging.',
    'Running with the lights and blower on: it should stay above about 13.5 V.',
    'Running, volt drop: B+ to battery + with loads on. Under about 0.3 V is good. Also check alternator body to battery −, under about 0.2 V.',
    'B+ well above the battery with the engine running: the cable or the large fuse is open. B+ no higher than about 12.6 V with the engine running: the alternator is not charging.',
    'Never disconnect the battery with the engine running. The voltage can jump and damage control modules.',
  ],
  bar: 412,
  parts: [
    battery(34, 160, { RiCharge: 0.15 }),
    fuse('FA', 170, 72, 150, 'BPLUS', 'ALTP', 'Main fuse'),
    plug('WA', 170, 168, 'ALTP', 'ALTX', 'B+ cable', { R: 0.002, cable: true }),
    { id: 'ALT', kind: 'alternator', pins: { '+': 'ALTX', '-': 'ENGB' }, E: 14.4, Ri: 0.02, gate: 'ENG', x: 170, y: 290, label: 'Alternator' },
    { id: 'ENG', kind: 'engine', pins: {}, x: 84, y: 290, label: 'Engine' },
    earthPoint('EM', 170, 412, 'ENGB', 'Engine\nearth strap', { R: 0.001 }),
    sw('LOADS', 304, 166, 'BPLUS', 'LDP', 'Loads'),
    load('CAR', 304, 290, 'heater', 0.6, 0.4, 'LDP', 'GND', 'Car\nloads'),
  ],
  faults: {
    'no-output': { label: 'Alternator not charging', part: 'ALT', mode: 'open' },
    'overcharge': { label: 'Regulator failed (overcharging)', part: 'ALT', mode: 'emf', E: 16.8 },
    'blown-fuse': { label: 'Blown main fuse', part: 'FA', mode: 'open' },
    'bad-cable': { label: 'Poor connection on the B+ cable', part: 'WA', mode: 'resist', R: 0.1 },
    'bad-earth': { label: 'Bad engine earth strap', part: 'EM', mode: 'resist', R: 0.1 },
  },
  switches: ['ENG', 'LOADS'],
  wires: { BPLUS: { y: 24 }, GND: { y: 412 } },
};

const FUEL_PUMP = relayCircuit({
  id: 'fuelpump',
  title: 'Fuel pump relay with ECU switch',
  summary: 'The engine ECU earths the relay coil. The relay feeds the fuel pump.',
  how: [
    'The pump takes about 5 A, so the relay carries it. The ECU carries only the coil current, about 0.2 A, by joining pin 85 to earth inside itself.',
    'The ECU usually runs the pump for about two seconds when the ignition comes on, then only while it sees the engine turning. Silence after that is normal.',
    'The 15 A fuse protects the pump feed. The 7.5 A fuse protects the relay coil.',
    'Simplified: on many cars the coil feed comes from the ignition or a main relay, and newer cars drive the pump from its own control module.',
    FIVE_PIN,
  ],
  test: [
    'ECU off: 30, 86, 85 and 87a read battery voltage. 87 reads 0 V.',
    'ECU on: 85 drops to nearly 0 V, the relay clicks, and 87 reads within about 0.3 V of the battery while the pump runs.',
    'If 85 stays at battery voltage while the engine cranks, the ECU is not asking for the pump. Check its crank signal, immobiliser and supplies before blaming the ECU.',
    'Pump silent with battery voltage at its feed pin: check the pump earth pin to the chassis. Near 0 V means the pump has failed. Near battery voltage means the earth is broken.',
    'Volt drop with the pump running: 30 to 87 should be under about 0.2 V. More means burnt relay contacts.',
    'Battery disconnected: a standing pump reads low, about 1 Ω here. Open means a broken pump or wire. Do not make sparks near fuel.',
  ],
  relayId: 'KP', relayLabel: 'Pump relay', n30: 'FPOS', n87: 'PUMPW', nc: 'FPNC', n86: 'KP86', n85: 'KP85',
  feedFuse: [15, 'Pump fuse'], switchId: 'ECU', switchLabel: 'Engine\nECU', plugId: 'WP', plugLabel: 'Pump plug',
  loadPart: { id: 'PUMP', look: 'motor', R: 2.5, Rrest: 1, label: 'Fuel pump' }, na: 'PA', nb: 'PE', earthId: 'EP', earthLabel: 'Pump earth',
  faults: {
    'open-feed': { label: 'Broken pump feed wire', part: 'WP', mode: 'open' },
    'bad-earth': { label: 'Bad pump earth', part: 'EP', mode: 'resist', R: 2.5 },
    'blown-fuse': { label: 'Blown pump fuse', part: 'F1', mode: 'open' },
    'no-command': { label: 'ECU does not switch the relay', part: 'ECU', mode: 'open' },
    'stuck-off': { label: 'Relay stuck at rest (contact does not move)', part: 'KP', mode: 'stuck-off' },
    'coil-open': { label: 'Broken relay coil', part: 'KP', mode: 'open' },
  },
});

const COOLING_FAN = relayCircuit({
  id: 'fan',
  title: 'Cooling fan relay',
  summary: 'A temperature switch works the fan relay. The relay carries the fan current.',
  how: [
    'The fan takes about 17 A here, so the relay carries it. The temperature switch carries only the coil current, about 0.2 A.',
    'When the coolant gets hot the switch closes and joins pin 85 to earth. The coil pulls in and the fan runs.',
    'The 30 A fuse protects the fan feed. The 7.5 A fuse protects the coil.',
    'Because both feeds are permanent here, the fan can start with the ignition off. Keep hands clear.',
    'Simplified: on newer cars the engine ECU works the relay, or a fan module varies the speed.',
    FIVE_PIN,
  ],
  test: [
    'Switch open (engine cold): 30, 86, 85 and 87a read battery voltage. 87 reads 0 V.',
    'Switch closed (engine hot): 85 drops to nearly 0 V and 87 reads within about 0.4 V of the battery while the fan runs.',
    'Fan never runs: join the temperature switch wire (pin 85) to earth. If the fan starts, the relay side is good, so suspect the switch or its earth.',
    'Fan slow: with it running, measure the volt drop on the feed (battery + to fan feed pin) and on the earth (fan earth pin to chassis). Each should be under about 0.5 V.',
    'Battery disconnected: a standing fan motor reads well under 1 Ω. Open means a dead motor or a broken lead.',
  ],
  relayId: 'KF', relayLabel: 'Fan relay', n30: 'FANP', n87: 'FANW', nc: 'FNC', n86: 'KF86', n85: 'KF85',
  feedFuse: [30, 'Fan fuse'], switchId: 'TH', switchLabel: 'Temp.\nswitch', plugId: 'WF', plugLabel: 'Fan plug',
  loadPart: { id: 'FAN', look: 'motor', R: 0.7, Rrest: 0.3, label: 'Fan motor' }, na: 'FA', nb: 'FE', earthId: 'EF', earthLabel: 'Fan earth',
  faults: {
    'open-feed': { label: 'Broken fan feed wire', part: 'WF', mode: 'open' },
    'bad-earth': { label: 'Bad fan earth', part: 'EF', mode: 'resist', R: 0.5 },
    'blown-fuse': { label: 'Blown fan fuse', part: 'F1', mode: 'open' },
    'open-switch': { label: 'Temperature switch never closes', part: 'TH', mode: 'open' },
    'stuck-off': { label: 'Relay stuck at rest (contact does not move)', part: 'KF', mode: 'stuck-off' },
    'stuck-on': { label: 'Relay contacts welded (fan never stops)', part: 'KF', mode: 'stuck-on' },
    'coil-open': { label: 'Broken relay coil', part: 'KF', mode: 'open' },
  },
});

const HEATED_REAR_WINDOW = relayCircuit({
  id: 'heated-rear',
  title: 'Heated rear window',
  summary: 'The dashboard switch works a relay, and the relay feeds the heater lines on the glass.',
  how: [
    'The heater takes about 10 A, so the relay carries it. The switch carries only the coil current, about 0.2 A.',
    'The lines on the glass run side by side between a feed strip and an earth strip. One broken line leaves one band that stays misted. The rest still work.',
    'The 20 A fuse protects the heater feed. The 7.5 A fuse protects the coil.',
    'Simplified: most cars add a timer and only allow the heater with the engine running.',
    FIVE_PIN,
  ],
  test: [
    'Switch off: 30, 86, 85 and 87a read battery voltage. 87 reads 0 V and the glass is cold.',
    'Switch on: 85 drops to nearly 0 V, and 87 and the feed strip read within about 0.4 V of the battery.',
    'Whole window cold: check for battery voltage at the feed tab, then check the earth tab to the chassis. Tabs often come off the glass.',
    'One band cold: with the heater on, slide the probe gently along that line. The voltage should fall evenly from the feed side to the earth side, about 6 V in the middle. A sudden jump marks the break.',
    'Battery disconnected: feed tab to earth tab reads about 1.2 Ω here. One broken line hardly changes that, so use the voltage test to find it.',
  ],
  relayId: 'KH', relayLabel: 'Heater relay', n30: 'HRP', n87: 'HRW', nc: 'HNC', n86: 'KH86', n85: 'KH85',
  feedFuse: [20, 'Heater fuse'], switchId: 'HSW', switchLabel: 'Window\nswitch', plugId: 'WG', plugLabel: 'Feed tab',
  loadPart: { id: 'GRID', look: 'heater', R: 1.2, Rrest: 1.2, label: 'Heater lines' }, na: 'HGA', nb: 'HGE', earthId: 'EG', earthLabel: 'Earth tab',
  faults: {
    'open-feed': { label: 'Feed tab off the glass', part: 'WG', mode: 'open' },
    'open-grid': { label: 'One heater line broken (1 of 10)', part: 'GRID', mode: 'resist', R: 1.333 },
    'bad-earth': { label: 'Bad window earth', part: 'EG', mode: 'resist', R: 1 },
    'blown-fuse': { label: 'Blown heater fuse', part: 'F1', mode: 'open' },
    'stuck-off': { label: 'Relay stuck at rest (contact does not move)', part: 'KH', mode: 'stuck-off' },
    'coil-open': { label: 'Broken relay coil', part: 'KH', mode: 'open' },
  },
});

const BRAKE_LIGHTS = {
  id: 'brake',
  title: 'Brake lights',
  summary: 'The brake pedal switch feeds both brake lamps directly, with no relay.',
  how: [
    'Each 21 W brake lamp takes about 1.8 A. The pedal switch carries both, about 3.6 A.',
    'The lamps are in parallel, each with its own earth point, so one can fail without the other.',
    'Pressing the pedal closes the switch. Current runs from the battery through the fuse, the switch and the lamps to earth.',
    'Simplified: the high-level lamp is not shown. Newer cars use the pedal switch only as a signal, and a control module feeds the lamps.',
  ],
  test: [
    'Pedal released: battery voltage at the fuse and the switch input. 0 V at the lamps.',
    'Pedal pressed: the lamp feed reads close to battery voltage, and each lamp earth reads close to 0 V to the chassis.',
    'Both lamps out: check the switch input. 0 V there points to the fuse. Battery voltage in but not out, with the pedal pressed, points to the switch.',
    'One lamp out: check the bulb first. If the bulb is good and has battery voltage on its feed, check its earth pin to the chassis. Near battery voltage there means the earth is broken.',
    'One lamp dim: with the pedal pressed, more than about 0.2 V on its earth pin means a poor earth.',
  ],
  bar: 456,
  parts: [
    battery(34, 210),
    fuse('FBR', 150, 72, 10, 'BPLUS', 'BRKIN', 'Brake light fuse'),
    sw('BRK', 150, 192, 'BRKIN', 'BRKL', 'Brake pedal\nswitch'),
    load('LBL', 150, 336, 'lamp', 6.9, 0.6, 'BRKL', 'BLE', 'Left\nlamp'),
    load('LBR', 270, 336, 'lamp', 6.9, 0.6, 'BRKL', 'BRE', 'Right\nlamp'),
    earthPoint('EBL', 150, 456, 'BLE', 'Left\nearth'),
    earthPoint('EBR', 270, 456, 'BRE', 'Right\nearth'),
  ],
  faults: {
    'blown-fuse': { label: 'Blown brake light fuse', part: 'FBR', mode: 'open' },
    'open-switch': { label: 'Pedal switch does not close', part: 'BRK', mode: 'open' },
    'bad-earth': { label: 'Bad earth on left lamp', part: 'EBL', mode: 'resist', R: 4 },
    'open-right': { label: 'Right bulb blown', part: 'LBR', mode: 'open' },
  },
  switches: ['BRK'],
  wires: { BPLUS: { y: 24 }, BRKL: { y: 270 }, GND: { y: 456 } },
};

const INDICATORS = {
  id: 'indicators',
  title: 'Indicators (one side)',
  summary: 'The flasher unit feeds the stalk switch, which feeds the front and rear lamps on one side.',
  how: [
    'The feed goes through the fuse to flasher terminal 49. Terminal 49a goes to the stalk switch, then to both 21 W lamps in parallel, about 3.6 A in total.',
    'The flasher switches the feed on and off, about 90 times a minute. It is drawn here in the ON half of the flash, so the lamps stay lit.',
    'With one bulb out, the current halves. Many flashers then flash fast to warn the driver.',
    'Simplified: one side only, with no side repeater, hazard switch or flasher earth (31). On newer cars a control module does the flashing.',
  ],
  test: [
    'Stalk off: 49 and 49a read battery voltage here. The lamps read 0 V.',
    'Stalk on: the lamp feed and 49a switch between battery voltage and 0 V as it flashes. Use a test lamp, as many meters are too slow to follow it.',
    'Fast flashing: look for a blown bulb on that side first.',
    'One lamp out, bulb good: check its earth pin to the chassis while flashing. If it rises to battery voltage, the earth is broken. If neither pin gets voltage, the feed wire is broken.',
    'Both lamps out: check for battery voltage at 49. If it is missing, check the fuse. If 49 is good but 49a stays at 0 V, suspect the flasher.',
  ],
  bar: 574,
  parts: [
    battery(34, 300),
    fuse('FI', 150, 72, 15, 'BPLUS', 'FL49', 'Indicator fuse'),
    { id: 'FLASH', kind: 'wire', look: 'flasher', R: 0.02, pins: { a: 'FL49', b: 'INDIN' }, names: { a: '49', b: '49a' }, x: 150, y: 176, label: 'Flasher unit' },
    sw('IND', 150, 310, 'INDIN', 'INDL', 'Indicator\nstalk'),
    load('LF', 150, 454, 'lamp', 6.9, 0.6, 'INDL', 'IFE', 'Front\nlamp'),
    load('LR', 270, 454, 'lamp', 6.9, 0.6, 'INDL', 'IRE', 'Rear\nlamp'),
    earthPoint('EIF', 150, 574, 'IFE', 'Front\nearth'),
    earthPoint('EIR', 270, 574, 'IRE', 'Rear\nearth'),
  ],
  faults: {
    'blown-fuse': { label: 'Blown indicator fuse', part: 'FI', mode: 'open' },
    'dead-flasher': { label: 'Flasher unit failed (no output)', part: 'FLASH', mode: 'open' },
    'open-switch': { label: 'Stalk switch does not close', part: 'IND', mode: 'open' },
    'bulb-rear': { label: 'Rear bulb blown', part: 'LR', mode: 'open' },
    'open-front': { label: 'Broken front earth', part: 'EIF', mode: 'open' },
    'bad-earth': { label: 'Bad rear earth', part: 'EIR', mode: 'resist', R: 4 },
  },
  switches: ['IND'],
  wires: { BPLUS: { y: 24 }, INDL: { y: 388 }, GND: { y: 574 } },
};

const CENTRAL_LOCKING = {
  id: 'central-locking',
  title: 'Central locking (two relays reverse the motor)',
  summary: 'Two changeover relays swap the feed and earth across the lock motor, so it can run both ways.',
  how: [
    'Each end of the motor goes to pin 30 of one relay. On both relays 87 is the 20 A feed and 87a is earth.',
    'At rest both ends of the motor are earthed through 87a, so nothing moves.',
    'Lock: relay A pulls in and feeds the top of the motor. The other end stays earthed through relay B at rest. Unlock is the reverse.',
    'Both coils are fed on 86 through the 7.5 A fuse. Each switch earths its own coil at 85.',
    'If both relays pull in, both ends of the motor are at battery voltage and it does not turn.',
    'Simplified: one motor stands for all the doors, and a real control unit sends a pulse of under a second. The switches here stay on until you tap them again.',
  ],
  test: [
    'At rest: both 30 pins and both 87a pins read about 0 V. Both 87 pins read battery voltage.',
    'Lock pressed: volts across the motor read about +12 V. Unlock pressed: about −12 V.',
    'Coil check: 86 to 85 reads battery voltage while that switch is pressed, and about 0 V when released.',
    'Works one way only: compare the two relays. If one clicks but its pin 30 does not rise to battery voltage, its contact is not moving over to 87.',
    'Neither way works: also check the 87a earths. The motor needs one relay feeding it and the other one earthing it.',
    'Unplug the motor before testing it on ohms. In the circuit, both ends are joined to earth through 87a, so the meter reads close to 0 Ω whatever state the motor is in.',
  ],
  bar: 540,
  parts: [
    battery(22, 440, { label: 'Batt.' }),
    fuse('FC', 92, 72, 7.5, 'BPLUS', 'K86', 'Coil\nfuse'),
    fuse('FL', 222, 72, 20, 'BPLUS', 'BPLUSF', 'Lock fuse'),
    load('LM', 276, 200, 'motor', 3, 2, 'LA', 'LB', 'Lock\nmotor', { reversible: true }),
    relay('KL', 92, 320, { 30: 'LA', 87: 'BPLUSF', '87a': 'GND', 86: 'K86', 85: 'KL85' }, 'Relay A', { labelAt: [102, 240, 'start'] }),
    relay('KU', 352, 320, { 30: 'LB', 87: 'BPLUSF', '87a': 'GND', 86: 'K86', 85: 'KU85' }, 'Relay B', { flip: true, labelAt: [342, 240, 'end'] }),
    sw('LOCK', 92, 460, 'KL85', 'GND', 'Lock\nswitch'),
    sw('UNLOCK', 352, 460, 'KU85', 'GND', 'Unlock\nswitch', { side: 'l' }),
  ],
  faults: {
    'blown-fuse': { label: 'Blown locking fuse', part: 'FL', mode: 'open' },
    'open-motor': { label: 'Broken lock motor', part: 'LM', mode: 'open' },
    'stuck-lock': { label: 'Relay A contacts welded to 87', part: 'KL', mode: 'stuck-on' },
    'stuck-off': { label: 'Relay A stuck at rest (will not lock)', part: 'KL', mode: 'stuck-off' },
    'coil-open': { label: 'Broken relay B coil (will not unlock)', part: 'KU', mode: 'open' },
  },
  switches: ['LOCK', 'UNLOCK'],
  wires: {
    BPLUS: { y: 24 },
    K86: { y: 116 },
    LA: { y: 140 },
    BPLUSF: { y: 382 },
    GND: { y: 540, via: { 'KL.87a': [[144, 400], [222, 400]], 'KU.87a': [[300, 400], [222, 400]] } },
  },
};

// CAN bus: two modules, a 120 ohm resistor at each end of the pair and the diagnostic socket.
// Awake but idle (recessive), each module holds both lines at 2.5 V through a high resistance,
// so a short on one line drags the other with it through the resistors, as on a real car.
const CAN_BUS = {
  id: 'can',
  title: 'CAN bus pair (teaching view)',
  summary: 'Two control modules share a pair of wires, CAN-H and CAN-L, with a 120 Ω resistor at each end. Shown awake but idle.',
  how: [
    'Every module on the bus is joined to both lines. The resistors at the two ends are usually inside two of the modules.',
    'Idle, both lines sit at about 2.5 V. To send, a module pulls CAN-H up to about 3.5 V and CAN-L down to about 1.5 V for a moment. The difference between the two carries the message.',
    'On a working bus a meter shows the average: CAN-H a little above 2.5 V and CAN-L a little below. Only a scope shows the messages.',
    'With the ignition off the modules go to sleep and both lines fall to about 0 V. Real cars can take several minutes.',
    'High speed CAN is commonly on pins 6 (H) and 14 (L) of the diagnostic socket. Its supply and earth pins are not shown. On many newer cars a gateway sits between the socket and the car\'s own buses.',
  ],
  test: [
    'Ignition on: CAN-H to earth and CAN-L to earth both read about 2.5 V. On a busy bus expect roughly 2.6 V on H and 2.4 V on L.',
    'Battery disconnected: pin 6 to pin 14 reads about 60 Ω, which is the two 120 Ω resistors in parallel.',
    'About 120 Ω: one resistor or its wiring is missing. Close to 0 Ω: the two lines are shorted together.',
    'Both lines near 0 V with the ignition on: one of them is shorted to earth, or no module has power. Both near battery voltage: one is shorted to a live wire. The resistors drag the good line along with the bad one.',
    'To find a short, unplug modules one at a time until the reading comes right.',
  ],
  bar: 500,
  parts: [
    battery(22, 116),
    fuse('FM', 92, 24, 10, 'BPLUS', 'F15', 'Fuse', { o: 'h' }),
    sw('IGN', 212, 24, 'F15', 'KL15', 'Ignition', { o: 'h' }),
    { id: 'MA', kind: 'module', R: 100, biasR: 25000, pins: { 30: 'KL15', 31: 'GND', H: 'CANH', L: 'CANL' }, x: 136, y: 176, label: 'Module A' },
    { id: 'MB', kind: 'module', R: 100, biasR: 25000, pins: { 30: 'KL15', 31: 'GND', H: 'CANH', L: 'CANL' }, x: 288, y: 176, label: 'Module B', flip: true },
    load('T1', 110, 304, 'resistor', 120, 120, 'CANH', 'CANL', '120\nΩ', { quiet: true }),
    load('T2', 314, 304, 'resistor', 120, 120, 'CANH', 'CANL', '120\nΩ', { quiet: true, side: 'l' }),
    { id: 'OBD', kind: 'socket', pins: { 14: 'CANL', 6: 'CANH' }, x: 212, y: 420, label: 'Diagnostic\nsocket' },
  ],
  faults: {
    'missing-terminator': { label: 'Right-hand 120 Ω resistor missing', part: 'T2', mode: 'open' },
    'short-pair': { label: 'CAN-H shorted to CAN-L', a: 'CANH', b: 'CANL', R: 0.01, mode: 'short', at: { a: [190, 262], b: [190, 346] } },
    'canh-earth': { label: 'CAN-H shorted to earth', a: 'CANH', b: 'GND', R: 0.01, mode: 'short', at: { a: [85, 262], text: 'GND' } },
    'canl-battery': { label: 'CAN-L shorted to battery +', a: 'CANL', b: 'BPLUS', R: 0.01, mode: 'short', at: { a: [96, 346], text: '+12 V' } },
    'blown-fuse': { label: 'Blown module fuse', part: 'FM', mode: 'open' },
  },
  switches: ['IGN'],
  wires: {
    BPLUS: { y: 24 },
    KL15: { y: 92, via: { 'IGN.b': [[260, 92]] } },
    CANH: { y: 262, name: 'CAN-H', nameAt: [206, 256] },
    CANL: { y: 346, name: 'CAN-L', nameAt: [136, 364] },
    GND: { y: 500, via: { 'MA.31': [[64, 164]], 'MB.31': [[354, 164]] } },
  },
};

const circuitList = [HEADLIGHTS, HORN, STARTER, CHARGING, FUEL_PUMP, COOLING_FAN, BRAKE_LIGHTS, INDICATORS, CENTRAL_LOCKING, HEATED_REAR_WINDOW, CAN_BUS];

// ---------- public API ----------

export const circuits = circuitList;

const byId = (id) => circuitList.find((c) => c.id === id) || null;

// solve(circuit | circuitId, state) -> see settle()
export function solve(circuit, state = {}) {
  const c = typeof circuit === 'string' ? byId(circuit) : circuit;
  if (!c) throw new Error('Unknown circuit');
  return solveCircuit(c, state);
}

// ---------- geometry (pure, no DOM) ----------

const LAYOUT_W = 368;
const HIT = 48;           // tap square, in drawing units (about 47 px on a 390 px phone)

// Pin positions relative to a part's centre. Vertical parts have pin a at the top.
function pinOffset(p, pin) {
  const s = p.flip ? -1 : 1;
  switch (p.kind) {
    case 'battery': return pin === '+' ? [0, -30] : [0, 30];
    case 'alternator': return pin === '+' ? [0, -32] : [0, 32];
    case 'relay': {
      const t = relayTerms(p);
      const at = { [t.coil[0]]: [0, -44], [t.coil[1]]: [0, 44], [t.com]: [76, -44], [t.no]: [100, 44], 87: [100, 44], '87a': [52, 44] }[pin];
      return [at[0] * s, at[1]];
    }
    case 'module': return { 30: [0, -36], 31: [-50 * s, -12], H: [-26 * s, 36], L: [26 * s, 36] }[pin];
    case 'socket': return pin === '14' ? [-26, -26] : [26, -26];
    case 'earth': return pin === 'a' ? [0, -36] : [0, 0];
    default: {
      const d = (p.kind === 'switch' ? 48 : p.kind === 'load' ? 28 : p.look === 'flasher' ? 32 : 24) * (pin === 'a' ? -1 : 1);
      return p.o === 'h' ? [d, 0] : [0, d];
    }
  }
}

// Every pin of every part, with its node and position. An active short adds its own pins.
export function pinList(c, faultId = null) {
  const out = [];
  for (const p of c.parts) {
    for (const pin of Object.keys(p.pins)) {
      const [dx, dy] = pinOffset(p, pin);
      out.push({ ref: `${p.id}.${pin}`, part: p, pin, node: p.pins[pin], x: p.x + dx, y: p.y + dy });
    }
  }
  const f = faultId && c.faults[faultId];
  if (f && f.at) {
    for (const k of Object.keys(f.at)) {
      if (k === 'a' || k === 'b') out.push({ ref: `fault.${k}`, part: null, pin: k, node: f[k], x: f.at[k][0], y: f.at[k][1] });
    }
  }
  return out;
}

const samePt = (p, q) => p[0] === q[0] && p[1] === q[1];
const onSeg = (p, [a, b]) => (a[0] === b[0]
  ? p[0] === a[0] && p[1] >= Math.min(a[1], b[1]) && p[1] <= Math.max(a[1], b[1])
  : p[1] === a[1] && p[0] >= Math.min(a[0], b[0]) && p[0] <= Math.max(a[0], b[0]));

// Wires for every node, worked out from the netlist: a trunk plus one square branch per pin,
// cut into edges at every join. Returns {node: {edges:[[p,q]], dots:[p]}}.
export function buildWires(c, faultId = null) {
  const pins = pinList(c, faultId);
  const out = {};
  for (const node of new Set(pins.map((p) => p.node))) {
    const mine = pins.filter((p) => p.node === node);
    if (mine.length < 2) continue;
    let hint = (c.wires || {})[node] || {};
    if (hint.x === undefined && hint.y === undefined) {
      if (mine.every((p) => p.x === mine[0].x)) hint = { ...hint, x: mine[0].x };
      else if (mine.every((p) => p.y === mine[0].y)) hint = { ...hint, y: mine[0].y };
      else throw new Error(`${c.id}: node ${node} needs a trunk position`);
    }
    const toTrunk = (p) => (hint.x !== undefined ? [hint.x, p[1]] : [p[0], hint.y]);
    const raw = [];
    const ends = [];
    for (const p of mine) {
      const pts = [[p.x, p.y], ...((hint.via && hint.via[p.ref]) || [])];
      pts.push(toTrunk(pts[pts.length - 1]));
      ends.push(pts[pts.length - 1]);
      for (let i = 1; i < pts.length; i++) if (!samePt(pts[i - 1], pts[i])) raw.push([pts[i - 1], pts[i]]);
    }
    const axis = hint.x !== undefined ? 1 : 0;
    ends.sort((p, q) => p[axis] - q[axis]);
    if (!samePt(ends[0], ends[ends.length - 1])) raw.push([ends[0], ends[ends.length - 1]]);

    // cut at every end point that touches another stretch, and drop repeats
    const points = [...raw.flat(), ...mine.map((p) => [p.x, p.y]), ...ends];
    const edges = new Map();
    for (const seg of raw) {
      const k = seg[0][0] === seg[1][0] ? 1 : 0;
      const cuts = points.filter((p) => onSeg(p, seg)).sort((p, q) => p[k] - q[k]);
      for (let i = 1; i < cuts.length; i++) if (!samePt(cuts[i - 1], cuts[i])) edges.set(`${cuts[i - 1]}|${cuts[i]}`, [cuts[i - 1], cuts[i]]);
    }
    const list = [...edges.values()];
    const degree = new Map();
    for (const p of list.flat()) degree.set(String(p), (degree.get(String(p)) || 0) + 1);
    for (const p of mine) degree.set(`${p.x},${p.y}`, (degree.get(`${p.x},${p.y}`) || 0) + 1);
    const dots = [...degree].filter(([, n]) => n >= 3).map(([k]) => k.split(',').map(Number));
    // on the chassis line every wire that lands gets a dot, the end ones too
    if (node === 'GND') {
      for (const q of ends) {
        if (!mine.some((p) => p.x === q[0] && p.y === q[1]) && !dots.some((d) => samePt(d, q))) dots.push(q);
      }
    }
    out[node] = { edges: list, dots };
  }
  // where a level wire crosses an upright wire of another node it gets a bridge
  const all = Object.entries(out).flatMap(([node, w]) => w.edges.map((e) => ({ node, e })));
  for (const [node, w] of Object.entries(out)) {
    w.hops = w.edges.map(([a, b]) => {
      if (a[1] !== b[1]) return [];
      return all.filter((o) => o.node !== node && o.e[0][0] === o.e[1][0]
        && o.e[0][0] > a[0] && o.e[0][0] < b[0]
        && a[1] > Math.min(o.e[0][1], o.e[1][1]) && a[1] < Math.max(o.e[0][1], o.e[1][1])).map((o) => o.e[0][0]).sort((p, q) => p - q);
    });
  }
  return out;
}

// Current in each edge of a node, amps from the edge's first point to its second.
// The drawn wires of a node form a tree, so it is the sum of what the pins on one side feed in.
export function edgeCurrents(c, node, wires, res, faultId = null) {
  const pins = pinList(c, faultId).filter((p) => p.node === node);
  const { edges } = wires[node];
  return edges.map((edge, skip) => {
    const seen = new Set([String(edge[0])]);
    const queue = [String(edge[0])];
    while (queue.length) {
      const at = queue.pop();
      edges.forEach(([a, b], i) => {
        if (i === skip) return;
        const other = String(a) === at ? String(b) : String(b) === at ? String(a) : null;
        if (other && !seen.has(other)) { seen.add(other); queue.push(other); }
      });
    }
    let sum = 0;
    for (const p of pins) if (seen.has(`${p.x},${p.y}`)) sum += res.pinCurrent[p.ref] || 0;
    return sum;
  });
}

// How each node should look right now:
//   supply  = joined to battery + through nothing but wires and fuses
//   live    = any other node with voltage on it
//   earth   = joined to the chassis, or carrying return current close to 0 V
//   lifted  = an earth wire that has voltage on it (bad earth)
//   dead    = no voltage and no path that matters
export function nodeRoles(c, res, state) {
  const { els } = settle(c, state).net;
  const flood = (start, keep) => {
    const set = new Set([start]);
    for (let grew = true; grew;) {
      grew = false;
      for (const e of els) {
        if (!keep(e) || set.has(e.a) === set.has(e.b)) continue;
        set.add(e.a); set.add(e.b); grew = true;
      }
    }
    return set;
  };
  const kind = (e) => (c.parts.find((p) => p.id === e.part) || {}).kind;
  const supply = flood('BPLUS', (e) => kind(e) === 'fuse' || (kind(e) === 'wire' && e.R <= 0.2));
  const earth = flood('GND', (e) => e.E === undefined && e.R < JOINED_R && kind(e) !== 'load');
  const earthWires = new Set(c.parts.filter((p) => p.kind === 'earth').map((p) => p.pins.a));
  const roles = {};
  for (const node of new Set(c.parts.flatMap((p) => Object.values(p.pins)))) {
    const v = res.v[node];
    if (v !== undefined && Math.abs(v) > LIVE_V) {
      roles[node] = earthWires.has(node) ? 'lifted' : supply.has(node) ? 'supply' : 'live';
    } else if (v !== undefined && (earth.has(node) || earthWires.has(node))) roles[node] = 'earth';
    else roles[node] = 'dead';
  }
  return roles;
}

// ---------- SVG ----------

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, parent) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const k of Object.keys(attrs)) n.setAttribute(k, String(attrs[k]));
  if (parent) parent.appendChild(n);
  return n;
}

function txt(parent, x, y, s, cls = 'cx-small', anchor = 'start') {
  const t = el('text', { x, y, class: cls, 'text-anchor': anchor }, parent);
  t.textContent = s;
  return t;
}

const line = (g, x1, y1, x2, y2, cls = 'cx-lead') => el('line', { x1, y1, x2, y2, class: cls }, g);

function pinName(p, pin) {
  if (p.names) return p.names[pin];
  if (p.kind === 'battery') return pin === '+' ? '+' : '−';
  if (p.kind === 'alternator') return pin === '+' ? 'B+' : 'body';
  if (p.kind === 'module') return { H: 'CAN-H', L: 'CAN-L' }[pin] || pin;
  if (p.kind === 'relay' || p.kind === 'socket') return pin;
  if (p.kind === 'load') return pin === 'a' ? (p.look === 'resistor' ? 'H side' : p.reversible ? 'top' : 'feed') : (p.look === 'resistor' ? 'L side' : p.reversible ? 'bottom' : 'earth');
  if (p.kind === 'earth') return 'wire';
  return pin === 'a' ? 'in' : 'out';
}
const oneLine = (s) => s.replace(/\n/g, ' ');
const termName = (t) => `${oneLine(t.part.label)} ${pinName(t.part, t.pin)}`;

const faultMode = (c, st, p) => (st.fault && c.faults[st.fault].part === p.id ? c.faults[st.fault].mode : null);

// What a load is doing, from the voltage across it.
function loadState(c, st, res, p) {
  if (faultMode(c, st, p) === 'open') return p.look === 'lamp' ? '!BLOWN' : p.reversible ? '!open' : '!BROKEN';
  const I = res.currents[p.id] || 0;
  const share = Math.abs(I) * p.R / (p.nominal || 12);
  const words = p.reversible ? ['off', 'slow', ''] : {
    lamp: ['off', 'dim', 'lit'],
    motor: ['stopped', 'slow', 'running'],
    horn: ['silent', 'weak', 'sounding'],
    heater: ['off', 'weak', 'on'],
  }[p.look];
  if (p.reversible && share > 0.8) return I > 0 ? 'lock' : 'unlock';
  return words[share < 0.05 ? 0 : share < 0.85 ? 1 : 2];
}

// Draw one part. Returns the text lines that go beside it.
function drawPart(g, c, p, res, st, roles) {
  const { x, y } = p;
  // a closed contact is drawn in the live colour only if there is voltage on it
  const hot = (pin) => (['supply', 'live'].includes(roles[p.pins[pin]]) ? ' cx-hot-lever' : '');
  const m = faultMode(c, st, p);
  const cross = () => el('path', { d: `M ${x - 9} ${y - 9} L ${x + 9} ${y + 9} M ${x + 9} ${y - 9} L ${x - 9} ${y + 9}`, class: 'cx-cross' }, g);
  const name = p.label.split('\n');
  const ends = (d) => {
    const pins = Object.keys(p.pins).map((k) => pinOffset(p, k));
    for (const [dx, dy] of pins) line(g, x + dx, y + dy, x + Math.sign(dx) * d, y + Math.sign(dy) * d);
  };

  if (p.kind === 'battery') {
    line(g, x, y - 30, x, y - 11); line(g, x, y + 30, x, y + 11);
    // two cells: long plate is +
    for (const [dy, half, cls] of [[-11, 14, 'cx-plate'], [-4, 8, 'cx-plate2'], [4, 14, 'cx-plate'], [11, 8, 'cx-plate2']]) line(g, x - half, y + dy, x + half, y + dy, cls);
    return [st.supply ? '12.6 V' : 'OFF', ...name];
  }
  if (p.kind === 'alternator') {
    ends(24);
    el('circle', { cx: x, cy: y, r: 24, class: 'cx-body' }, g);
    txt(g, x, y + 1, 'G', 'cx-sym', 'middle');
    el('path', { d: `M ${x - 9} ${y + 11} h 18 M ${x - 9} ${y + 15} h 4 m 3 0 h 4 m 3 0 h 4`, class: 'cx-lead' }, g);
    return [...name, m === 'open' ? '!no output' : !st.switches[p.gate] ? 'stopped' : m === 'emf' ? '!too high' : 'turning'];
  }
  if (p.kind === 'engine') {
    // pulley and belt to the alternator beside it
    line(g, x, y - 18, x + 62, y - 18, 'cx-belt'); line(g, x, y + 18, x + 62, y + 18, 'cx-belt');
    el('circle', { cx: x, cy: y, r: 18, class: 'cx-body' }, g);
    el('circle', { cx: x, cy: y, r: 4, class: 'cx-body' }, g);
    return [...name, st.switches[p.id] ? 'RUNNING' : 'STOPPED'];
  }
  if (p.kind === 'fuse') {
    const gone = m === 'open' || res.blown.includes(p.id);
    const [w, h] = p.o === 'h' ? [28, 14] : [14, 28];
    ends(14);
    el('rect', { x: x - w / 2, y: y - h / 2, width: w, height: h, rx: 2, class: 'cx-body' }, g);
    if (gone) cross();
    else line(g, x - (w > h ? 14 : 0), y - (w > h ? 0 : 14), x + (w > h ? 14 : 0), y + (w > h ? 0 : 14), 'cx-thin');
    return [...name, gone ? '!BLOWN' : `${p.rating} A`];
  }
  if (p.kind === 'switch') {
    const on = !!st.switches[p.id];
    const closed = on && m !== 'open';
    const q = (u, v) => (p.o === 'h' ? [x + u, y - v] : [x + (p.side === 'l' ? -v : v), y + u]);   // u along the switch, v to its side
    const ln = (a, b, cls) => line(g, ...a, ...b, cls);
    ln(q(-48, 0), q(-16, 0)); ln(q(16, 0), q(48, 0));
    ln(q(-16, 0), closed ? q(16, 0) : q(12, 14), 'cx-lever' + (closed ? ' cx-on' + hot('a') : ''));
    for (const u of [-16, 16]) el('circle', { cx: q(u, 0)[0], cy: q(u, 0)[1], r: 3.5, class: 'cx-body' }, g);
    return [...name, m === 'open' && on ? '!BROKEN' : on ? 'ON' : 'OFF'];
  }
  if (p.kind === 'relay') {
    const t = relayTerms(p);
    const s = p.flip ? -1 : 1;
    const X = (d) => x + d * s;
    const over = !!res.energised[p.id];
    const pulling = Math.abs(res.currents[p.id + '#coil'] || 0) > LIVE_A;
    el('rect', { x: Math.min(X(-12), X(124)), y: y - 44, width: 136, height: 88, rx: 3, class: 'cx-body' }, g);
    // coil
    line(g, X(0), y - 44, X(0), y - 14); line(g, X(0), y + 14, X(0), y + 44);
    el('rect', { x: X(0) - 8, y: y - 14, width: 16, height: 28, class: 'cx-coil' + (pulling ? ' cx-on' : '') }, g);
    // contacts
    line(g, X(76), y - 44, X(76), y - 18);
    line(g, X(100), y + 44, X(100), y + 16);
    el('circle', { cx: X(100), cy: y + 14, r: 3.5, class: 'cx-body' }, g);
    if (t.nc) {
      line(g, X(52), y + 44, X(52), y + 16);
      el('circle', { cx: X(52), cy: y + 14, r: 3.5, class: 'cx-body' }, g);
    }
    const tip = over ? 100 : t.nc ? 52 : 80;
    line(g, X(8), y - 1, X((76 + tip) / 2 - 2), y - 1, 'cx-link');
    line(g, X(76), y - 16, X(tip), y + 12, 'cx-lever' + (over ? ' cx-on' + hot(t.com) : ''));
    el('circle', { cx: X(76), cy: y - 16, r: 3.5, class: 'cx-body' }, g);
    if (m === 'open') el('path', { d: `M ${x - 11} ${y - 9} l 22 18 m 0 -18 l -22 18`, class: 'cx-cross' }, g);
    if (m === 'stuck-on' || m === 'stuck-off') el('circle', { cx: X(tip), cy: y + 13, r: 9, class: 'cx-ring-fault' }, g);
    const side = p.flip ? 'end' : 'start';
    txt(g, X(6), y - 26, t.coil[0], 'cx-pin', side);
    txt(g, X(6), y + 37, t.coil[1], 'cx-pin', side);
    txt(g, X(82), y - 26, t.com, 'cx-pin', side);
    txt(g, X(105), y + 37, t.no, 'cx-pin', side);
    if (t.nc) txt(g, X(58), y + 37, t.nc, 'cx-pin', side);
    const state = m === 'open' ? '!BROKEN' : m ? '!STUCK' : over ? 'pulled in' : 'at rest';
    return [...name, state];
  }
  if (p.kind === 'module') {
    el('rect', { x: x - 50, y: y - 36, width: 100, height: 72, rx: 3, class: 'cx-body' }, g);
    const s = p.flip ? -1 : 1;
    txt(g, x + 6, y - 20, '30', 'cx-pin');
    txt(g, x - 45 * s, y - 7, '31', 'cx-pin', p.flip ? 'end' : 'start');
    txt(g, x + 8 * s, y - 5, p.label.replace('Module ', 'Mod. '), 'cx-pin cx-strong', 'middle');
    txt(g, x + 2 * s, y + 10, res.awake.includes(p.id) ? 'awake' : 'asleep', 'cx-pin', 'middle');
    txt(g, x - 26 * s, y + 26, 'H', 'cx-pin cx-strong', 'middle');
    txt(g, x + 26 * s, y + 26, 'L', 'cx-pin cx-strong', 'middle');
    return [];
  }
  if (p.kind === 'socket') {
    el('path', { d: `M ${x - 52} ${y - 26} h 104 l -10 46 h -84 z`, class: 'cx-body' }, g);
    txt(g, x - 26, y - 5, '14', 'cx-pin cx-strong', 'middle');
    txt(g, x + 26, y - 5, '6', 'cx-pin cx-strong', 'middle');
    txt(g, x - 26, y + 11, 'L', 'cx-pin', 'middle');
    txt(g, x + 26, y + 11, 'H', 'cx-pin', 'middle');
    return name;
  }
  if (p.kind === 'earth') {
    line(g, x, y - 36, x, y - 25); line(g, x, y - 11, x, y);
    el('circle', { cx: x, cy: y - 18, r: 7, class: 'cx-body' }, g);
    el('circle', { cx: x, cy: y - 18, r: 2.5, class: 'cx-bolt' }, g);
    if (m) el('circle', { cx: x, cy: y - 18, r: 11, class: 'cx-ring-fault' }, g);
    return m === 'open' ? [name[0], '!BROKEN'] : m ? [name[0], '!BAD'] : name;
  }
  if (p.kind === 'wire') {
    if (p.look === 'flasher') {
      ends(24);
      el('rect', { x: x - 26, y: y - 24, width: 52, height: 48, rx: 3, class: 'cx-body' }, g);
      txt(g, x, y - 7, '49', 'cx-pin', 'middle');
      txt(g, x, y + 17, '49a', 'cx-pin', 'middle');
      if (m) cross();
      return [...name, m ? '!no output' : 'on phase'];
    }
    // plug and socket, or a bolted cable end
    ends(6);
    if (p.cable) {
      el('rect', { x: x - 5, y: y - 10, width: 10, height: 20, class: 'cx-body' }, g);
    } else {
      el('path', { d: `M ${x - 8} ${y - 10} L ${x} ${y - 2} L ${x + 8} ${y - 10} M ${x - 8} ${y - 2} L ${x} ${y + 6} L ${x + 8} ${y - 2}`, class: 'cx-lead' }, g);
      if (!m) line(g, x, y - 6, x, y + 6);
    }
    if (m === 'open') cross();
    if (m === 'resist') el('circle', { cx: x, cy: y, r: 13, class: 'cx-ring-fault' }, g);
    return m ? [...name, m === 'open' ? '!BROKEN' : '!poor joint'] : name;
  }
  if (p.kind === 'load') {
    if (p.look === 'resistor') {
      ends(18);
      el('path', { d: `M ${x} ${y - 18} l 7 3 l -14 6 l 14 6 l -14 6 l 14 6 l -14 6 L ${x} ${y + 18}`, class: 'cx-zig' }, g);
      if (m === 'open') cross();
      return m === 'open' ? ['!OFF'] : name;
    }
    const state = loadState(c, st, res, p);
    const on = !['off', 'stopped', 'silent', '!BLOWN', '!BROKEN', '!open'].includes(state);
    ends(16);
    if (p.look === 'heater') el('rect', { x: x - 12, y: y - 16, width: 24, height: 32, class: 'cx-body' + (on ? ' cx-working' : '') }, g);
    else el('circle', { cx: x, cy: y, r: 16, class: 'cx-body' + (on ? ' cx-working' : '') }, g);
    if (p.look === 'lamp') el('path', { d: `M ${x - 11} ${y - 11} L ${x + 11} ${y + 11} M ${x + 11} ${y - 11} L ${x - 11} ${y + 11}`, class: 'cx-lead' }, g);
    if (p.look === 'motor') txt(g, x, y + 6, 'M', 'cx-sym', 'middle');
    if (p.look === 'heater') el('path', { d: `M ${x - 7} ${y - 9} h 14 M ${x - 7} ${y - 3} h 14 M ${x - 7} ${y + 3} h 14 M ${x - 7} ${y + 9} h 14`, class: 'cx-lead' }, g);
    if (p.look === 'horn') el('path', { d: `M ${x - 9} ${y - 4} h 6 l 10 -6 v 20 l -10 -6 h -6 z`, class: 'cx-lead' }, g);
    if (m === 'open') cross();
    if (m === 'resist') el('circle', { cx: x, cy: y, r: 19, class: 'cx-ring-fault' }, g);
    return [...name, m === 'resist' && on ? '!1 line out' : state];
  }
  return [];
}

// Text beside (or under) a part.
function drawLabel(parent, p, lines) {
  if (!lines.length) return;
  const LH = 16;
  let x = p.x;
  let y = p.y - ((lines.length - 1) * LH) / 2 + 5;
  let anchor = p.side === 'l' ? 'end' : 'start';
  const out = p.side === 'l' ? -1 : 1;
  if (p.labelAt) { [x, y, anchor] = p.labelAt; }
  else if (p.o === 'h') { anchor = 'middle'; y = p.y + 24; }
  else if (p.kind === 'engine') { anchor = 'middle'; y = p.y + 36; }
  else if (p.kind === 'relay') x = p.x + 132;
  else if (p.kind === 'earth') { x += 14; y -= 22; }
  else x += out * ({ battery: 18, alternator: 30, fuse: 12, switch: 17, wire: p.look === 'flasher' ? 34 : 14, socket: 58 }[p.kind] || (p.look === 'resistor' ? 12 : 22));
  lines.forEach((s, i) => txt(parent, x, y + i * LH, s.replace('!', ''), 'cx-small' + (s[0] === '!' ? ' cx-alert' : i === 0 && lines.length > 1 && p.kind !== 'battery' ? ' cx-name' : ''), anchor));
}

function wirePath([a, b], hops) {
  let d = `M ${a[0]} ${a[1]}`;
  for (const h of hops) d += ` L ${h - 7} ${a[1]} A 7 7 0 0 1 ${h + 7} ${a[1]}`;
  return `${d} L ${b[0]} ${b[1]}`;
}

// Arrow heads along an edge, pointing the way the current goes (+ to −).
function arrows(parent, [a, b], amps, avoid, cls) {
  const k = Math.abs(amps) > 50 ? 1.5 : 1;   // bigger heads on the heavy cables
  const len = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
  if (len < 22) return;
  const n = Math.max(1, Math.round(len / 90));
  const ux = Math.sign(b[0] - a[0]) * Math.sign(amps);
  const uy = Math.sign(b[1] - a[1]) * Math.sign(amps);
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const x = a[0] + (b[0] - a[0]) * t;
    const y = a[1] + (b[1] - a[1]) * t;
    if (avoid.some((q) => Math.abs(q[0] - x) + Math.abs(q[1] - y) < 17)) continue;
    el('path', { d: `M ${x + ux * 7 * k} ${y + uy * 7 * k} L ${x + (-ux * 6 - uy * 6.5) * k} ${y + (-uy * 6 - ux * 6.5) * k} L ${x + (-ux * 6 + uy * 6.5) * k} ${y + (-uy * 6 + ux * 6.5) * k} Z`, class: 'cx-arrow ' + cls }, parent);
  }
}

// Draw the whole diagram for a circuit in its current state.
function drawDiagram(c, st, res, selected) {
  const svg = el('svg', { viewBox: `0 0 ${LAYOUT_W} ${c.bar + 24}`, class: 'cx-svg', role: 'group', 'aria-label': `${c.title} diagram` });
  const wires = buildWires(c, st.fault);
  const roles = nodeRoles(c, res, st);

  // chassis: one thick line that every earth joins
  line(svg, 8, c.bar, LAYOUT_W - 8, c.bar, 'cx-chassis');
  txt(svg, 8, c.bar + 19, 'Chassis earth (car body, battery −)', 'cx-small');

  const base = el('g', { class: 'cx-wires' }, svg);
  const core = el('g', {}, svg);
  const heads = el('g', {}, svg);
  const crossings = Object.values(wires).flatMap((w) => w.edges.flatMap((e, i) => w.hops[i].map((h) => [h, e[0][1]])));
  for (const [node, w] of Object.entries(wires)) {
    const amps = edgeCurrents(c, node, wires, res, st.fault);
    const role = roles[node];
    w.edges.forEach((e, i) => {
      const flowing = Math.abs(amps[i]) > LIVE_A;
      const onBar = node === 'GND' && e[0][1] === c.bar && e[1][1] === c.bar;
      const d = wirePath(e, w.hops[i]);
      if (!onBar) {
        const big = Math.abs(amps[i]) > 50 ? ' cx-big' : '';
        el('path', { d, class: `cx-wire cx-${role}${flowing ? ' cx-flow' : ''}${big}` }, base);
        if (role === 'live') el('path', { d, class: 'cx-core' + (flowing ? ' cx-flow' : '') }, core);
      }
      if (flowing) arrows(heads, e, amps[i], [...crossings, ...w.dots], onBar ? 'cx-a-bar' : `cx-a-${role}`);
    });
    for (const [x, y] of w.dots) el('circle', { cx: x, cy: y, r: 4.5, class: 'cx-junction' }, heads);
  }

  const labels = el('g', { class: 'cx-labels' });
  for (const p of c.parts) {
    const g = el('g', { class: 'cx-part', 'data-part': p.id }, svg);
    drawLabel(labels, p, drawPart(g, c, p, res, st, roles));
  }
  for (const w of Object.values(c.wires || {})) if (w.name) txt(labels, ...w.nameAt, w.name, 'cx-small cx-name', 'middle');

  const f = st.fault && c.faults[st.fault];
  if (f && f.at) {
    // a short is drawn as a jagged red link, to the other wire or to a named place
    const g = el('g', { class: 'cx-part', 'data-part': 'fault' }, svg);
    const [x, y] = f.at.a;
    const s = f.at.up ? -1 : 1;
    const len = f.at.b ? f.at.b[1] - y : 40;
    const k = (len - 16) / 4;
    el('path', { d: `M ${x} ${y} v ${8 * s} l 7 ${k * s} l -14 ${k * s} l 14 ${k * s} l -7 ${k * s} v ${8 * s}`, class: 'cx-short' }, g);
    if (f.at.text) f.at.text.split('\n').forEach((t, i, all) => txt(labels, x, s > 0 ? y + len + 14 + i * 16 : y - len - 6 - (all.length - 1 - i) * 16, t, 'cx-small cx-alert', 'middle'));
  }
  svg.append(labels);

  // pins, then the tap areas on top
  const pins = pinList(c, st.fault);
  for (const t of pins) {
    el('circle', { cx: t.x, cy: t.y, r: t.part && t.part.kind === 'earth' && t.pin === 'b' ? 2.5 : 4.5, class: 'cx-pin-dot', 'data-pin': t.ref }, svg);
  }
  for (const p of c.parts) {
    if (p.kind !== 'switch' && p.kind !== 'engine') continue;
    const on = !!st.switches[p.id];
    const g = el('g', { class: 'cx-tap', 'data-sw': p.id, role: 'button', tabindex: '0', 'aria-pressed': String(on), 'aria-label': `${oneLine(p.label)}: ${on ? 'on' : 'off'}` }, svg);
    const box = p.kind === 'engine' ? [p.x - 44, p.y - 24, 92, 78]
      : p.o === 'h' ? [p.x - 24, p.y - 24, 48, 66]
        : p.side === 'l' ? [p.x - 72, p.y - 24, 96, 48] : [p.x - 24, p.y - 24, 96, 48];
    el('rect', { x: box[0], y: box[1], width: box[2], height: box[3], rx: 6, class: 'cx-hit' }, g);
  }
  for (const t of pins) {
    if (!t.part || (t.part.kind === 'earth' && t.pin === 'b')) continue;
    const probe = selected.indexOf(t.ref);
    const g = el('g', { class: 'cx-term' + (probe >= 0 ? ' cx-term-sel' : ''), 'data-term': t.ref, role: 'button', tabindex: '0', 'aria-label': `Probe ${termName(t)}` }, svg);
    el('rect', { x: t.x - HIT / 2, y: t.y - HIT / 2, width: HIT, height: HIT, class: 'cx-hit' }, g);
    if (probe >= 0) {
      el('circle', { cx: t.x, cy: t.y, r: 10, class: 'cx-term-ring' }, g);
      txt(g, t.x, t.y + 5, probe ? 'B' : 'A', 'cx-probe', 'middle');
    }
  }
  return svg;
}

// ---------- mount ----------

const STYLE = `
.cx-root{font:16px/1.4 system-ui,sans-serif;color:var(--fg,var(--cx-fg));background:transparent;--cx-fg:#16181c;--cx-bg:#fff;--cx-muted:#5c626c;--cx-line:#c3c8d0;--cx-accent:#b45309;--cx-card:#f4f5f7;--cx-danger:#a3261a}
@media (prefers-color-scheme:dark){.cx-root{--cx-fg:#eceef2;--cx-bg:#15171b;--cx-muted:#9aa2ad;--cx-line:#3c424c;--cx-accent:#f59e0b;--cx-card:#1f2227;--cx-danger:#ff9a8c}}
.cx-root{--c-fg:var(--fg,var(--cx-fg));--c-bg:var(--bg,var(--cx-bg));--c-muted:var(--muted,var(--cx-muted));--c-line:var(--line,var(--cx-line));--c-accent:var(--accent,var(--cx-accent));--c-card:var(--card,var(--cx-card));--c-danger:var(--danger,var(--cx-danger))}
.cx-root *{box-sizing:border-box}
.cx-layout{display:grid;gap:12px;grid-template-columns:minmax(0,1fr)}
.cx-main,.cx-left,.cx-text{min-width:0}
.cx-list{display:flex;gap:8px;overflow-x:auto;padding-bottom:4px}
.cx-list button{flex:0 0 auto;min-height:44px;padding:8px 12px;border:1px solid var(--c-line);background:var(--c-card);color:var(--c-fg);border-radius:6px;font:inherit;text-align:left;cursor:pointer}
.cx-list button[aria-current=true]{border:2px solid var(--c-accent);font-weight:600}
.cx-main h2{font-size:20px;margin:6px 0 4px}
.cx-note{color:var(--c-muted);font-size:14px;margin:0 0 8px}
.cx-controls{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0;align-items:center}
.cx-controls button,.cx-controls select{min-height:44px;width:auto;max-width:100%;padding:6px 12px;border:1px solid var(--c-line);background:var(--c-card);color:var(--c-fg);border-radius:6px;font:inherit;cursor:pointer}
.cx-controls button[aria-pressed=true]{border:2px solid var(--c-accent);font-weight:600}
.cx-status{font-size:15px;margin:6px 0}
.cx-warn{color:var(--c-danger);font-weight:600}
.cx-scroll{overflow:auto;border:1px solid var(--c-line);border-radius:8px;background:var(--c-bg)}
.cx-svg{display:block;width:100%;height:auto;margin:0 auto;touch-action:manipulation}
.cx-zoom .cx-svg{width:165%;max-width:none}
@media (max-width:480px){.cx-scroll{margin-inline:-10px;border-inline:0;border-radius:0}}
@media (min-width:800px){
.cx-layout{grid-template-columns:190px minmax(0,1fr)}
.cx-list{flex-direction:column;overflow:visible}.cx-list button{width:100%}
.cx-cols{display:grid;gap:16px;grid-template-columns:minmax(0,440px) minmax(0,1fr);align-items:start}
}
.cx-svg text{fill:var(--c-fg);font-size:14.8px;pointer-events:none}
.cx-svg .cx-small{fill:var(--c-fg)}
.cx-svg .cx-name,.cx-svg .cx-strong{font-weight:600}
.cx-svg .cx-alert{fill:var(--c-danger);font-weight:700}
.cx-svg .cx-sym{font-size:17px;font-weight:700}
.cx-svg .cx-probe{font-size:14.8px;font-weight:700;fill:var(--c-bg)}
.cx-body{fill:var(--c-card);stroke:var(--c-fg);stroke-width:1.8}
.cx-working{stroke:var(--c-accent);stroke-width:4}
.cx-lead,.cx-zig{fill:none;stroke:var(--c-fg);stroke-width:1.8;stroke-linejoin:round}
.cx-thin{stroke:var(--c-fg);stroke-width:1.2}
.cx-plate{stroke:var(--c-fg);stroke-width:2}
.cx-plate2{stroke:var(--c-fg);stroke-width:4.5}
.cx-belt{stroke:var(--c-fg);stroke-width:2.5}
.cx-bolt{fill:var(--c-fg)}
.cx-coil{fill:var(--c-card);stroke:var(--c-fg);stroke-width:1.8}
.cx-coil.cx-on{fill:var(--c-accent)}
.cx-link{stroke:var(--c-fg);stroke-width:1.2;stroke-dasharray:2 3}
.cx-lever{stroke:var(--c-fg);stroke-width:3;stroke-linecap:round}
.cx-lever.cx-on{stroke-width:4}
.cx-lever.cx-hot-lever{stroke:var(--c-accent)}
.cx-cross{fill:none;stroke:var(--c-danger);stroke-width:3.5;stroke-linecap:round}
.cx-ring-fault{fill:none;stroke:var(--c-danger);stroke-width:2.5;stroke-dasharray:4 3}
.cx-short{fill:none;stroke:var(--c-danger);stroke-width:3.5;stroke-linejoin:round}
.cx-chassis{stroke:var(--c-muted);stroke-width:7}
.cx-wire{fill:none;stroke-linejoin:round}
.cx-supply{stroke:var(--c-accent);stroke-width:3}
.cx-supply.cx-flow{stroke-width:5}
.cx-live{stroke:var(--c-accent);stroke-width:5.5}
.cx-live.cx-flow{stroke-width:7}
.cx-core{fill:none;stroke:var(--c-bg);stroke-width:2.2}
.cx-core.cx-flow{stroke-width:2.6}
.cx-earth{stroke:var(--c-fg);stroke-width:2;stroke-dasharray:8 4}
.cx-earth.cx-flow{stroke-width:4}
.cx-lifted{stroke:var(--c-accent);stroke-width:4.5;stroke-dasharray:8 4}
.cx-dead{stroke:var(--c-muted);stroke-width:2.2;stroke-dasharray:.1 5;stroke-linecap:round}
.cx-big.cx-flow{stroke-width:9}
.cx-arrow{stroke:var(--c-bg);stroke-width:1.2}
.cx-a-supply,.cx-a-live,.cx-a-lifted{fill:var(--c-accent)}
.cx-a-earth,.cx-a-dead,.cx-a-bar{fill:var(--c-fg)}
.cx-junction{fill:var(--c-fg);stroke:var(--c-bg);stroke-width:1}
.cx-pin-dot{fill:var(--c-bg);stroke:var(--c-fg);stroke-width:1.6;pointer-events:none}
.cx-tap,.cx-term{cursor:pointer}
.cx-hit{fill:transparent}
.cx-term-ring{fill:var(--c-fg);stroke:var(--c-bg);stroke-width:2}
.cx-meter{position:sticky;top:0;z-index:5;display:flex;gap:12px;align-items:center;min-height:52px;border:1px solid var(--c-line);border-radius:8px;padding:6px 10px;margin:8px 0;background:var(--c-card)}
.cx-reading{flex:0 0 auto;min-width:92px;font-size:24px;font-weight:700;font-variant-numeric:tabular-nums}
.cx-detail{font-size:14px;margin:0}
.cx-main h3{font-size:17px;margin:10px 0 4px}
.cx-legend{display:grid;gap:4px;font-size:14px;margin:8px 0;padding:0;list-style:none}
.cx-legend li{display:flex;gap:10px;align-items:center}
.cx-legend li svg{margin:0;flex:0 0 52px;width:52px;height:18px}
.cx-text ol,.cx-text ul{padding-left:20px;margin:4px 0}
.cx-text li{margin:6px 0}
.cx-root button:focus-visible,.cx-root select:focus-visible{outline:3px solid var(--focus,var(--c-accent));outline-offset:2px}
.cx-svg [tabindex]{outline:none}
.cx-svg [tabindex]:focus-visible .cx-hit{stroke:var(--focus,var(--c-accent));stroke-width:3}
`;

function injectStyle() {
  if (document.getElementById('cx-style')) return;
  const st = document.createElement('style');
  st.id = 'cx-style';
  st.textContent = STYLE;
  document.head.appendChild(st);
}

function freshState() {
  return { switches: {}, fault: null, supply: true, blown: [], relays: {} };
}

function node(tag, cls, text, attrs = {}) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  for (const k of Object.keys(attrs)) n.setAttribute(k, attrs[k]);
  return n;
}

const button = (text, attrs = {}) => node('button', '', text, { type: 'button', ...attrs });

function fmtVolts(x) {
  const s = (Math.abs(x) < 0.005 ? 0 : x).toFixed(2);
  return `${s} V`;
}

function fmtOhms(x) {
  if (x >= 1000) return `${(x / 1000).toFixed(2)} kΩ`;
  return `${x.toFixed(2)} Ω`;
}

export function mountCircuits(host, id) {
  injectStyle();
  const inst = { host, id: null, mode: 'volts', zoom: false, probes: [], states: {} };
  for (const c of circuitList) inst.states[c.id] = freshState();

  const root = node('div', 'cx-root');
  const layout = node('div', 'cx-layout');
  inst.list = node('nav', 'cx-list', '', { 'aria-label': 'Circuits' });
  inst.main = node('section', 'cx-main');
  layout.append(inst.list, inst.main);
  root.append(layout);
  host.replaceChildren(root);

  for (const c of circuitList) {
    const b = button(c.title, { 'aria-current': 'false', 'data-circuit': c.id });
    b.addEventListener('click', () => select(inst, c.id));
    inst.list.append(b);
  }
  select(inst, id && byId(id) ? id : circuitList[0].id);
  return { select: (cid) => { if (byId(cid)) select(inst, cid); }, circuit: () => inst.id };
}

function select(inst, cid) {
  inst.id = cid;
  inst.probes = [];
  for (const b of inst.list.querySelectorAll('button')) {
    b.setAttribute('aria-current', String(b.dataset.circuit === cid));
  }
  inst.main.dataset.circuit = cid;
  renderCircuit(inst);
}

function statusLine(c, st, res) {
  const parts = [];
  if (st.fault) parts.push(`Fault: ${c.faults[st.fault].label}.`);
  if (res.blown.length) parts.push(`Blown: ${res.blown.map((f) => oneLine(c.parts.find((p) => p.id === f).label)).join(', ')}.`);
  if (!st.supply) parts.push('Battery disconnected.');
  for (const p of c.parts) {
    if (p.kind === 'load' && !p.quiet) {
      const s = loadState(c, st, res, p);
      parts.push(`${oneLine(p.label)}: ${{ lock: 'running (lock)', unlock: 'running (unlock)' }[s] || s.replace('!', '').toLowerCase()}.`);
    }
    if (p.kind === 'module') parts.push(`${p.label}: ${res.awake.includes(p.id) ? 'awake' : 'asleep'}.`);
  }
  if (!res.stable) parts.push('The relay keeps switching on and off and does not settle.');
  return parts.join(' ');
}

const LEGEND = [
  ['supply', 'Battery supply: solid line'],
  ['live', 'Switched on, or live through a coil or load: double line'],
  ['earth', 'Earth return: dashed line'],
  ['lifted', 'Earth wire with voltage on it (bad earth)'],
  ['dead', 'No voltage: dotted line'],
];

function legend() {
  const ul = node('ul', 'cx-legend');
  for (const [role, text] of LEGEND) {
    const li = node('li');
    const s = el('svg', { viewBox: '0 0 52 18', class: 'cx-svg', 'aria-hidden': 'true' }, li);
    el('path', { d: 'M 2 9 H 50', class: `cx-wire cx-${role}` }, s);
    if (role === 'live') el('path', { d: 'M 2 9 H 50', class: 'cx-core' }, s);
    li.append(node('span', '', text));
    ul.append(li);
  }
  const li = node('li');
  const s = el('svg', { viewBox: '0 0 52 18', class: 'cx-svg', 'aria-hidden': 'true' }, li);
  el('path', { d: 'M 2 9 H 50', class: 'cx-wire cx-supply cx-flow' }, s);
  arrows(s, [[2, 9], [50, 9]], 1, [], 'cx-a-supply');
  li.append(node('span', '', 'Arrows: current flowing, + to −. No arrow means no current.'));
  ul.append(li);
  const li2 = node('li');
  const s2 = el('svg', { viewBox: '0 0 52 18', class: 'cx-svg', 'aria-hidden': 'true' }, li2);
  el('path', { d: 'M 13 0 V 18', class: 'cx-wire cx-supply' }, s2);
  el('path', { d: wirePath([[2, 11], [24, 11]], [13]), class: 'cx-wire cx-supply' }, s2);
  el('path', { d: 'M 30 9 H 50 M 40 0 V 18', class: 'cx-wire cx-supply' }, s2);
  el('circle', { cx: 40, cy: 9, r: 4, class: 'cx-junction' }, s2);
  li2.append(node('span', '', 'Bridge: wires cross, not joined. Dot: joined.'));
  ul.append(li2);
  return ul;
}

// Reading and the line of text beside it.
function meterText(inst, c, st) {
  const terms = pinList(c);
  const name = (r) => termName(terms.find((t) => t.ref === r));
  const [a, b] = inst.probes;
  if (inst.mode === 'ohms' && st.supply) return ['--', 'Disconnect the battery to read ohms.'];
  if (!a) return ['--', 'Meter: tap a terminal for the red probe (A), then one for the black probe (B).'];
  if (!b) return ['--', `A: ${name(a.ref)}. Now tap the second terminal, B.`];
  const at = (r) => terms.find((t) => t.ref === r).node;
  const r = measure(c, st, at(a.ref), at(b.ref), inst.mode);
  const where = `A: ${name(a.ref)}. B: ${name(b.ref)}.`;
  if (r.kind === 'volts') return [fmtVolts(r.value), where];
  if (r.kind === 'ohms') return [fmtOhms(r.value), where];
  if (r.kind === 'short') return ['≈ 0 Ω', where];
  if (inst.mode === 'ohms') return ['Open', `${where} No path between them (OL on a meter).`];
  return ['Open', `${where} One of them is joined to nothing. A real meter shows about 0 V or a drifting figure.`];
}

function renderCircuit(inst) {
  const c = byId(inst.id);
  const st = inst.states[c.id];
  const res = solveCircuit(c, st);
  st.blown = res.blown;
  st.relays = res.energised;
  const again = () => renderCircuit(inst);
  const main = inst.main;

  // keep keyboard focus where it was, since everything below is rebuilt
  const old = main.contains(document.activeElement) ? document.activeElement : null;
  const focusKey = old && ['data-key', 'data-term', 'data-sw'].filter((k) => old.hasAttribute(k)).map((k) => `[${k}="${old.getAttribute(k)}"]`)[0];
  const oldScroll = main.querySelector('.cx-scroll');
  const pan = oldScroll ? [oldScroll.scrollLeft, oldScroll.scrollTop] : [0, 0];

  const flip = (sid) => { st.switches[sid] = !st.switches[sid]; again(); };

  // controls
  const controls = node('div', 'cx-controls');
  for (const sid of c.switches) {
    const part = c.parts.find((p) => p.id === sid);
    const on = !!st.switches[sid];
    const b = button(`${oneLine(part.label)}: ${part.kind === 'engine' ? (on ? 'running' : 'stopped') : on ? 'on' : 'off'}`, { 'aria-pressed': String(on), 'data-key': 'sw-' + sid });
    b.addEventListener('click', () => flip(sid));
    controls.append(b);
  }
  const supply = button(`Battery: ${st.supply ? 'connected' : 'disconnected'}`, { 'aria-pressed': String(!st.supply), 'data-key': 'supply' });
  supply.addEventListener('click', () => { st.supply = !st.supply; again(); });
  controls.append(supply);

  const faultSel = node('select', '', '', { 'aria-label': 'Fault', 'data-key': 'fault' });
  faultSel.append(new Option('No fault', ''));
  for (const k of Object.keys(c.faults || {})) faultSel.append(new Option(c.faults[k].label, k));
  faultSel.value = st.fault || '';
  // choosing a different fault starts again with good fuses
  faultSel.addEventListener('change', () => { st.fault = faultSel.value || null; st.blown = []; again(); });
  controls.append(faultSel);

  if (st.blown.length) {
    const rep = button('Replace blown fuse', { 'data-key': 'replace' });
    rep.addEventListener('click', () => { st.blown = []; again(); });
    controls.append(rep);
  }

  const status = node('p', 'cx-status' + (res.stable ? '' : ' cx-warn'), statusLine(c, st, res), { role: 'status' });

  // meter
  const tools = node('div', 'cx-controls');
  for (const [m, label] of [['volts', 'Volts'], ['ohms', 'Ohms']]) {
    const b = button(label, { 'aria-pressed': String(inst.mode === m), 'data-key': m });
    b.addEventListener('click', () => { inst.mode = m; again(); });
    tools.append(b);
  }
  const clear = button('Clear', { 'data-key': 'clear' });
  clear.addEventListener('click', () => { inst.probes = []; again(); });
  const zoom = button(inst.zoom ? 'Fit' : 'Zoom in', { 'data-key': 'zoom' });
  zoom.addEventListener('click', () => { inst.zoom = !inst.zoom; again(); });
  tools.append(clear, zoom);

  const meter = node('div', 'cx-meter');
  const [value, detail] = meterText(inst, c, st);
  meter.append(node('div', 'cx-reading', value, { 'aria-live': 'polite' }), node('p', 'cx-detail', detail));

  // diagram
  const scroll = node('div', 'cx-scroll' + (inst.zoom ? ' cx-zoom' : ''));
  const svg = drawDiagram(c, st, res, inst.probes.map((p) => p.ref));
  scroll.append(svg);
  const act = (target) => {
    const t = target.closest && target.closest('[data-term],[data-sw]');
    if (!t) return false;
    if (t.dataset.sw) flip(t.dataset.sw); else tapTerminal(inst, t.dataset.term);
    return true;
  };
  svg.addEventListener('click', (ev) => act(ev.target));
  svg.addEventListener('keydown', (ev) => {
    if ((ev.key === 'Enter' || ev.key === ' ') && act(ev.target)) ev.preventDefault();
  });

  const left = node('div', 'cx-left');
  left.append(tools, meter, scroll, legend());
  const text = node('div', 'cx-text');
  text.append(section('How it works', c.how, 'ul'), section('How to test', c.test, 'ol'));
  const cols = node('div', 'cx-cols');
  cols.append(left, text);

  main.replaceChildren(node('h2', '', c.title), node('p', 'cx-note', `${c.summary} ${GENERIC_NOTE}`), controls, status, cols);
  scroll.scrollTo(...pan);
  const back = focusKey && main.querySelector(focusKey);
  if (back) back.focus({ preventScroll: true });
}

function section(title, items, tag) {
  const wrap = node('div');
  const list = node(tag);
  for (const s of items) list.append(node('li', '', s));
  wrap.append(node('h3', '', title), list);
  return wrap;
}

function tapTerminal(inst, ref) {
  const ps = inst.probes;
  if (ps.length !== 1) inst.probes = [{ ref }];
  else if (ps[0].ref === ref) inst.probes = [];
  else inst.probes = [ps[0], { ref }];
  renderCircuit(inst);
}
