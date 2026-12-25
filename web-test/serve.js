// The website as its host serves it, for the tests: the files, api/find.js, and auto.js inside the page.   node web-test/serve.js [PORT]
// Without ?auto it is the plain page. What auto.js reports goes to /tmp/webt/log.txt, and what it waits for to /tmp/webt/step.
const http = require('http'), fs = require('fs'), path = require('path'), R = path.join(__dirname, '..') + '/', find = require('../api/find.js'), OUT = '/tmp/webt/';
fs.mkdirSync(OUT, {recursive: true});
const TYPE = {html: 'text/html; charset=utf-8', js: 'text/javascript', png: 'image/png', webmanifest: 'application/manifest+json'};
http.createServer((q, s) => {
  const u = new URL(q.url, 'http://x'), name = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
  if (u.pathname === '/api/find') {
    const t = Date.now(); s.on('finish', () => fs.appendFileSync(OUT + 'log.txt', `     (the server answered ${u.searchParams.get('c')} with ${s.statusCode} in ${Date.now() - t} ms)\n`));
    return find(q, s);
  }
  if (u.pathname === '/log') { let b = ''; q.on('data', x => b += x); q.on('end', () => { fs.appendFileSync(OUT + 'log.txt', b + '\n'); console.log(b); const m = b.match(/STEP (\w+)/); if (m) fs.writeFileSync(OUT + 'step', m[1]); s.end(); }); return; }
  if (name === 'gpu-ref.bin') return s.end(fs.readFileSync(path.join(__dirname, name)));
  if (/^(sc|gpu)-test\.html$/.test(name)) { s.setHeader('Content-Type', TYPE.html); return s.end(fs.readFileSync(path.join(__dirname, name))); }
  if (!/^[\w.-]+$/.test(name) || !fs.existsSync(R + name)) { s.statusCode = 404; return s.end(); }
  let b = fs.readFileSync(R + name);
  if (name === 'index.html' && (u.searchParams.has('auto') || process.env.AUTO)) b = String(b).replace('let IMP = store', 'window.__E = s => eval(s); let IMP = store').replace('</body>', '<script>' + (process.env.AUTO === 'yt' ? 'window.__ytTest = 1;' : '') + fs.readFileSync(__dirname + (process.env.AUTO === 'taps' ? '/taps.js' : '/auto.js')) + '</script></body>');
  if (name === 'index.html' && u.searchParams.has('scapp')) b = String(b).replace('let IMP = store', 'window.__E = s => eval(s); let IMP = store').replace('<head>', () => '<head><script>' + fs.readFileSync(__dirname + '/sc-app.js') + '</script>');
  s.setHeader('Content-Type', TYPE[name.split('.').pop()] || 'application/octet-stream'); s.setHeader('Cache-Control', 'no-cache'); s.end(b);
}).listen(+process.argv[2] || 8099, () => console.log('serving'));
