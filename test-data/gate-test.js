// test-data/gate-test.js - checks of the closed tree in the Worker (run: node test-data/gate-test.js)
// Needs Node 20+ (global crypto). Does not touch the network or any real data.
const fs = require('fs');
const path = require('path');
const nodeCrypto = require('crypto');
if (!globalThis.crypto) globalThis.crypto = nodeCrypto.webcrypto;
const sha = s => nodeCrypto.createHash('sha256').update(s).digest('hex');

let code = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
if (!/export\s+default\s+/.test(code)) { console.error('FAIL: no "export default" in src/index.js'); process.exit(1); }
code = code.replace(/export\s+default\s+/, 'module.exports = ');
const mod = { exports: {} };
new Function('module', code)(mod);
const worker = mod.exports;

function makeKV(init) {
  const m = new Map(Object.entries(init || {}));
  return {
    async get(k) { return m.has(k) ? m.get(k) : null; },
    async put(k, v) { m.set(k, String(v)); },
    async delete(k) { m.delete(k); },
    async list(o) { const p = (o && o.prefix) || ''; return { keys: [...m.keys()].filter(k => k.startsWith(p)).map(name => ({ name })) }; },
  };
}
const TREE = { nodes: { P1: { id: 'P1', name: 'Test Person', birth: '1 JAN 1950' } }, families: {}, relatives: {}, child_of: {}, parent_in: {}, grandparents: {} };
function makeEnv() {
  return {
    ADMIN_PASSWORD_HASH: sha('admin-pass-1234'),
    GUEST_PASSWORD_HASH: sha('guest-pass-1234'),
    TREE_ACTIVE: 'true',
    TREE_KV: makeKV({ tree_data: JSON.stringify(TREE) }),
    PHOTOS_BUCKET: { async get(key) { return key === 'p1.jpg' ? { body: 'IMG', httpMetadata: { contentType: 'image/jpeg' } } : null; } },
  };
}
async function call(urlPath, password, ip) {
  const headers = { 'CF-Connecting-IP': ip || '10.0.0.1' };
  if (password) headers['X-Password'] = password;
  const res = await worker.fetch(new Request('https://t.test' + urlPath, { headers }), makeEnv());
  return res;
}

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log('PASS ' + name);
  else { failed++; console.log('FAIL ' + name + (extra ? ' (' + extra + ')' : '')); }
}

(async () => {
  let r = await call('/api/tree/public');
  check('GET /api/tree/public without password is gone (404)', r.status === 404, 'status ' + r.status);
  r = await call('/api/tree/public', 'guest-pass-1234');
  check('GET /api/tree/public with a password is gone too (404)', r.status === 404, 'status ' + r.status);
  r = await call('/api/tree');
  check('GET /api/tree without password is refused (401)', r.status === 401, 'status ' + r.status);
  r = await call('/api/tree', 'guest-pass-1234');
  check('GET /api/tree with the guest password works (200)', r.status === 200, 'status ' + r.status);
  r = await call('/api/photo/p1.jpg');
  check('GET /api/photo without password is refused (401)', r.status === 401, 'status ' + r.status);
  r = await call('/api/photo/p1.jpg', 'wrong-password', '10.0.0.2');
  check('GET /api/photo with a wrong password is refused (401)', r.status === 401, 'status ' + r.status);
  r = await call('/api/photo/p1.jpg', 'guest-pass-1234', '10.0.0.3');
  check('GET /api/photo with the guest password works (200)', r.status === 200, 'status ' + r.status);
  check('photo cache is private, not public', /^private/.test(r.headers.get('Cache-Control') || ''), r.headers.get('Cache-Control'));
  r = await call('/api/photo/none.jpg', 'guest-pass-1234', '10.0.0.4');
  check('missing photo with a password gives 404', r.status === 404, 'status ' + r.status);
  console.log(failed ? ('\n' + failed + ' check(s) FAILED') : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('FAIL: unexpected error: ' + e.message); process.exit(1); });