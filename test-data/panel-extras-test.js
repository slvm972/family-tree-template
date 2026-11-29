// test-data/panel-extras-test.js - checks of the photo + biography code of the person panel
// (run: node test-data/panel-extras-test.js). Takes the real fillPanelExtras() text out of index.html
// and runs it against a tiny fake page. No network, no browser, no real data.
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const a = html.indexOf('// ---- photo + biography in the person panel');
const b = html.indexOf('function showPanel(id){');
if (a < 0 || b < 0 || b < a) { console.error('FAIL: helper code not found in index.html'); process.exit(1); }
const src = html.slice(a, b);

function makePage(opts) {
  const els = {};
  const sec = { id: 'p-photo-sec', dataset: { pid: opts.pid }, style: {} };
  const img = { id: 'p-photo', style: { display: 'none' }, src: '', onerror: null };
  const bio = { id: 'p-bio', textContent: '' };
  if (opts.withPhotoEl !== false) { els['p-photo-sec'] = sec; els['p-photo'] = img; }
  if (opts.withBioEl) els['p-bio'] = bio;
  const calls = [];
  const document = { getElementById: id => els[id] || null };
  const fetchMock = (url, init) => {
    calls.push({ url, headers: (init && init.headers) || {} });
    if (opts.fetchStatus && opts.fetchStatus !== 200) return Promise.resolve({ ok: false, status: opts.fetchStatus });
    return Promise.resolve({ ok: true, status: 200, blob: () => Promise.resolve('BLOB') });
  };
  const URLmock = { createObjectURL: () => 'blob:test' };
  const fn = new Function('document', 'fetch', 'URL', 'WORKER_URL', '_sessionPassword', src + '\nreturn fillPanelExtras;');
  const fill = fn(document, fetchMock, URLmock, 'http://worker.test', opts.password === undefined ? 'pw-1234' : opts.password);
  return { fill, sec, img, bio, calls };
}
const wait = () => new Promise(r => setTimeout(r, 15));

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log('PASS ' + name);
  else { failed++; console.log('FAIL ' + name + (extra ? ' (' + extra + ')' : '')); }
}

(async () => {
  let p = makePage({ pid: 'P3' });
  p.fill('P3', { photo: 'https://old.example.workers.dev/api/photo/P3-1-ab.jpg' });
  await wait();
  check('uploaded photo is fetched from the configured Worker', p.calls.length === 1 && p.calls[0].url === 'http://worker.test/api/photo/P3-1-ab.jpg', JSON.stringify(p.calls));
  check('uploaded photo is fetched WITH the password header', p.calls.length === 1 && p.calls[0].headers['X-Password'] === 'pw-1234');
  check('uploaded photo is shown through a blob: URL', p.img.src === 'blob:test' && p.img.style.display === 'block', p.img.src);

  p = makePage({ pid: 'P3' });
  p.fill('P3', { photo: 'https://example.com/a.jpg' });
  await wait();
  check('external photo link is not fetched by the page code', p.calls.length === 0);
  check('external photo link is shown as a plain image', p.img.src === 'https://example.com/a.jpg' && p.img.style.display === 'block');

  p = makePage({ pid: 'P3' });
  p.fill('P3', { photo: 'javascript:alert(1)' });
  await wait();
  check('non-web photo link is rejected (section hidden)', p.img.src === '' && p.sec.style.display === 'none');

  p = makePage({ pid: 'P9' });
  p.fill('P3', { photo: 'https://x.test/api/photo/k.jpg' });
  await wait();
  check('a photo that arrives after another person was opened is not shown', p.img.src === '');

  p = makePage({ pid: 'P3', fetchStatus: 401 });
  p.fill('P3', { photo: 'https://x.test/api/photo/k.jpg' });
  await wait();
  check('refused photo (401) hides the section', p.sec.style.display === 'none' && p.img.src === '');

  p = makePage({ pid: 'P3', password: '' });
  p.fill('P3', { photo: 'https://x.test/api/photo/k.jpg' });
  await wait();
  check('without a password the photo is not even requested', p.calls.length === 0 && p.sec.style.display === 'none');

  p = makePage({ pid: 'P3', withBioEl: true });
  p.fill('P3', { bio: '<b>Life</b> & <i>work</i>' });
  check('biography is set as plain text, not as HTML', p.bio.textContent === '<b>Life</b> & <i>work</i>');

  p = makePage({ pid: 'P3', withPhotoEl: false });
  let threw = false;
  try { p.fill('P3', {}); } catch (e) { threw = true; }
  check('person without photo and biography: nothing happens, no error', !threw && p.calls.length === 0);

  console.log(failed ? ('\n' + failed + ' check(s) FAILED') : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('FAIL: unexpected error: ' + e.message); process.exit(1); });