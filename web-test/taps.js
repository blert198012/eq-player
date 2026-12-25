// Taps on the tab bar in the Home Screen app: does the button that is touched get them? (serve.js with AUTO=taps, WebTests.test9Taps)
(() => {
  const E = window.__E, T0 = Date.now(), wait = ms => new Promise(r => setTimeout(r, ms)), NAV = ['navHome', 'navSearch', 'navLib', 'navEq'];
  const say = m => fetch('/log', {method: 'POST', body: ((Date.now() - T0) / 1000).toFixed(1) + ' ' + m}).catch(() => {}), step = t => say('STEP ' + t);
  const until = async (f, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (f()) return true; await wait(50); } return false; };
  const box = document.createElement('div'); box.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)';
  const r = e => { const b = e.getBoundingClientRect(); return Math.round(b.top) + '-' + Math.round(b.bottom); }, vv = window.visualViewport;
  const how = () => `inner ${innerHeight} screen ${screen.height} client ${document.documentElement.clientHeight} fixed ${r(box)} seen ${Math.round(vv.height)}+${Math.round(vv.offsetTop)} scroll ${Math.round(scrollY)} safe ${getComputedStyle(box).paddingTop}/${getComputedStyle(box).paddingBottom} dock ${r(document.querySelector('.dock'))} mini ${r(document.getElementById('mini'))} nav ${r(document.querySelector('.nav'))}`;
  let got = [];
  document.addEventListener('touchstart', e => { const t = e.touches[0], b = e.target.closest('.nav button,#mini,#full,input'); got.push({id: b?.id || e.target.className || e.target.tagName, y: Math.round(t.clientY), sy: Math.round(t.screenY), py: Math.round(t.pageY)}); const x = got[got.length - 1]; setTimeout(() => x.view = E('inFull()') ? 'THE SONG' : E('view'), 500); }, {capture: true, passive: true});
  const vp = document.querySelector('meta[name=viewport]'); new MutationObserver(() => say('     viewport: ' + vp.content.slice(-40))).observe(vp, {attributes: true});
  addEventListener('resize', () => say('     resize: ' + how())); addEventListener('error', e => say('ERROR ' + e.message));
  const nav = async (n, what) => {
    say(`     ${what}: ${how()}`); got = []; step('NAV' + n); await until(() => got.length >= 4 || E('inFull()'), 25000); await wait(700);
    const full = E('inFull()'); say(`${!full && got.length === 4 && got.every((g, i) => g.view === ['home', 'search', 'lib', 'eq'][i]) ? 'ok  ' : 'FAIL'} ${what}: touched ${got.map(g => `${g.id} -> ${g.view} (at ${g.y}, on the screen ${g.sy}, page ${g.py})`).join(', ')}${full ? ', THE SONG OPENED' : ''}, view ${E('view')}`);
    if (full) { E('closeFull()'); await wait(900); }
  };
  (async () => {
    if (!navigator.standalone) return say('     this is Safari, waiting for the Home Screen');
    document.body.append(box); await until(() => E('FULL'), 15000); const go = +localStorage.tapsRun || 1; localStorage.tapsRun = go + 1;
    say(`     run ${go} standalone=${navigator.standalone} ` + how());
    // iOS now and then says that the screen is one status bar shorter: about one start in four. That's what the later starts look for.
    const LAST = 14, short = () => screen.height - innerHeight > 19; if (go > 2) { for (let i = 0; i < 20 && !short(); i++) await wait(100); if (!short()) { say('     the usual height'); return step(go < LAST ? 'AGAIN' + go : 'DONE'); } say('     SHORT: ' + how()); }
    let s = []; for (let i = 0; i < 4 && !s?.length; i++) try { s = await E(`(async () => (await svc('search', {src: 'sc', q: 'phonk'})).filter(t => t.full).map(tidy).slice(0, 3))()`); } catch (e) { say('search: ' + e.message); await wait(2000); }
    window.__s = s; E(`startQueue(__s, 0, {from: 'Test', name: 'Test'})`); await wait(1500); const N = i => go * 10 + i;
    await nav(N(1), 'just opened');
    const again = async n => { const whole = vp.content; vp.content = whole.replace(',viewport-fit=cover', ''); await wait(60); vp.content = whole; await wait(1500); await nav(N(n), (go > 2 ? 'SHORT, ' : '') + 'after asking iOS to look again'); };
    if (go > 2) { await again(2); scrollTo(0, 60); await wait(800); await nav(N(3), 'SHORT, scrolled a bit'); }
    if (go === 1) {
      await again(2);
      step('KEYS' + N(3)); await until(() => document.activeElement?.id === 'q', 20000); await wait(1800); say('     keyboard: ' + how()); document.activeElement.blur(); await wait(1500); await nav(N(4), 'after the keyboard');
      step('HOME' + N(5)); await until(() => document.hidden, 30000); await until(() => !document.hidden, 60000); await wait(2500); await nav(N(6), 'left the app and came back');
      E('openFull()'); await wait(1200); E('closeFull()'); await wait(1200); await nav(N(7), 'after the big player');
      step('KEYSHOME' + N(8)); await until(() => document.hidden, 40000); await until(() => !document.hidden, 60000); await wait(1500); document.activeElement?.blur(); await wait(1500); await nav(N(9), 'left it with the keyboard open');
    }
    step(go < LAST ? 'AGAIN' + go : 'DONE');
  })().catch(e => { say('FAIL CRASH ' + e.message); step('DONE'); });
})();
