// The add-on on the real YouTube: does the EQ come on, and is it heard? What the browser plays is recorded (a silent sound card)
// and compared: the same seconds of the same song with the EQ flat, with a lot of bass, and in Rave.
const {chromium} = require('playwright'), http = require('http'), fs = require('fs'), {spawn, execFileSync} = require('child_process');
const SONGS = JSON.parse(fs.readFileSync(__dirname + '/songs.json')), ext = process.env.EXT, wait = ms => new Promise(r => setTimeout(r, ms));
const page = `<body><button id=go style="width:200px;height:60px">go</button><div id=b></div><script>window.log=[];addEventListener('message',e=>{if(e.data&&e.data.eqp)log.push(e.data.s)});window.onYouTubeIframeAPIReady=()=>{window.p=new YT.Player('b',{width:640,height:360,playerVars:{playsinline:1},events:{onReady:()=>log.push('ready'),onStateChange:e=>log.push('st'+e.data),onError:e=>log.push('err'+e.data)}})};window.set=v=>document.querySelector('iframe').contentWindow.postMessage({eqp:'set',v},'https://www.youtube.com')</script><script src="https://www.youtube.com/iframe_api"></script>`;
const V = o => ({g: [0, 0, 0, 0, 0, 0, 0, 0], bass: 0, treble: 0, pre: 0, over: 0, ...o});
const record = async (name, s) => { const f = `/tmp/${name}.wav`, p = spawn('parec', ['-d', 'quiet.monitor', '--file-format=wav', '--rate=44100', '--channels=2', f]); await wait(s * 1000); p.kill('SIGINT'); await wait(300); return f; };
const level = (f, af) => { const o = execFileSync('bash', ['-c', `ffmpeg -hide_banner -nostats -i ${f} -af "${af}volumedetect" -f null - 2>&1 | grep mean_volume`]).toString(); return +o.match(/(-?[\d.]+) dB/)[1]; };
(async () => {
  const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(page); }).listen(8931); let heard = 0, on = 0;
  const c = await chromium.launchPersistentContext('/tmp/prof', {headless: false, args: ['--no-sandbox', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`]}), p = await c.newPage();
  await p.goto('http://localhost:8931/'); await wait(4000); console.log('start:', await p.evaluate('log.join()')); await p.click('#go');
  for (const [name, id] of SONGS) {
    await p.evaluate(id => { log.length = 0; p.loadVideoById({videoId: id, startSeconds: 60}); }, id); const T = Date.now(); let st;
    while (Date.now() - T < 15000) { st = await p.evaluate('({st:p.getPlayerState(),t:p.getCurrentTime(),err:log.find(x=>/err/.test(x)),log:log.join()})'); if (st.err || st.st === 1 && st.t > 60.5) break; await wait(200); }
    if (st.err || st.st !== 1) { const f = p.frames().find(f => /youtube/.test(f.url())), t = await f?.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 160)).catch(() => ''); console.log(`${name} (${id}): doesn't play here: ${st.log} | ${t}`); await p.screenshot({path: `/tmp/${id}.png`}); continue; }
    await p.evaluate(v => set(v), V()); await wait(1500); const says = await p.evaluate('log.filter(x=>!/^st/.test(x)).slice(-2).join()'), r = {};
    if (/on/.test(says)) on++;
    for (const [k, v] of [['flat', V()], ['bass', V({g: [12, 10, 0, 0, 0, 0, 0, 0], bass: 10, over: 1.5})], ['rave', V({mode: 'rave'})]]) {
      await p.evaluate(v => set(v), v); await p.evaluate('p.seekTo(75,true)'); await wait(1800); const f = await record(k, 6); r[k] = [level(f, 'lowpass=f=120,lowpass=f=120,'), level(f, 'highpass=f=1000,'), level(f, '')];
    }
    const ok = r.bass[0] - r.flat[0] > 4; if (ok) heard++;
    console.log(`${name} (${id}): plays after ${((Date.now() - T) / 1000 - 30 > 0 ? '' : '')}says "${says}" | bass below 120 Hz ${r.flat[0]} -> ${r.bass[0]} dB, above 1000 Hz ${r.flat[1]} -> ${r.bass[1]} dB | whole ${r.flat[2]} -> Rave ${r.rave[2]} dB ${ok ? 'HEARD' : 'NOT HEARD'}`);
  }
  console.log(`EQ on in ${on}, bass heard in ${heard} of ${SONGS.length} songs`); await c.close(); process.exit();
})().catch(e => { console.log('CRASH', e.message); process.exit(1); });
