// test-data/firstrun-test.js - first start of a fresh installation (run: node test-data/firstrun-test.js)
// A fresh installation has no tree data in KV: the first tree request after login must still open an (empty) tree, not an error.
// The login itself must never write to the storage: the login rate-limit test requires every write to carry an expiry.
// Needs Node 20+ (global crypto). No network, no real data.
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
const ADMIN = 'admin-pass-1234', GUEST = 'guest-pass-1234';
function makeEnv(init) {
  return { ADMIN_PASSWORD_HASH: sha(ADMIN), GUEST_PASSWORD_HASH: sha(GUEST), TREE_ACTIVE: 'true', TREE_KV: makeKV(init) };
}
let ipn = 20;
async function call(env, method, urlPath, pw, body) {
  const headers = { 'CF-Connecting-IP': '10.2.0.' + (ipn++), 'Content-Type': 'application/json' };
  if (pw) headers['X-Password'] = pw;
  const init = { method, headers };
  if (body !== undefined) init.body = JSON.stringify(body);
  return worker.fetch(new Request('https://t.test' + urlPath, init), env);
}
let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log('PASS ' + name);
  else { failed++; console.log('FAIL ' + name + (extra ? ' (' + String(extra).slice(0, 200) + ')' : '')); }
}

(async () => {
  let env = makeEnv();
  let r = await call(env, 'POST', '/api/login', null, { password: ADMIN });
  let d = await r.json();
  check('fresh install: the administrator can log in', r.status === 200 && d.ok === true && d.role === 'admin', r.status);
  r = await call(env, 'GET', '/api/tree', ADMIN);
  check('fresh install: the tree request after login is 200, not 404', r.status === 200, 'status ' + r.status);
  d = await r.json().catch(() => null);
  check('the tree of a fresh installation is empty but complete (nodes, families, links)',
    d && typeof d.nodes === 'object' && Object.keys(d.nodes).length === 0 && ['families', 'child_of', 'parent_in', 'relatives', 'grandparents'].every(k => d[k] && typeof d[k] === 'object'), JSON.stringify(d));

  env = makeEnv();
  r = await call(env, 'POST', '/api/login', null, { password: GUEST });
  check('fresh install: a relative can log in', r.status === 200);
  check('a successful login itself writes nothing to the storage (the login rate-limit rules stay untouched)', (await env.TREE_KV.get('tree_data')) === null);
  r = await call(env, 'GET', '/api/tree', GUEST);
  check('the first tree request prepares the empty tree in the storage', r.status === 200 && (await env.TREE_KV.get('tree_data')) !== null, 'status ' + r.status);

  env = makeEnv();
  r = await call(env, 'POST', '/api/login', null, { password: 'wrong-password' });
  check('a wrong password is refused (401)', r.status === 401, r.status);
  check('a wrong password creates nothing in the storage', (await env.TREE_KV.get('tree_data')) === null);

  env = makeEnv();
  r = await call(env, 'GET', '/api/tree', GUEST);
  check('even without a prior login call the tree request answers 200 with an empty tree', r.status === 200, 'status ' + r.status);
  r = await call(env, 'GET', '/api/tree');
  check('the tree is still closed without a password (401)', r.status === 401, 'status ' + r.status);

  const MINE = JSON.stringify({ nodes: { P1: { id: 'P1', name: 'Existing Person' } }, families: {}, child_of: {}, parent_in: {}, relatives: {}, grandparents: {} });
  env = makeEnv({ tree_data: MINE });
  await call(env, 'POST', '/api/login', null, { password: ADMIN });
  r = await call(env, 'GET', '/api/tree', ADMIN);
  check('existing tree data is never overwritten by a login', (await env.TREE_KV.get('tree_data')) === MINE && (await r.text()) === MINE);

  env = makeEnv();
  await call(env, 'POST', '/api/login', null, { password: ADMIN });
  r = await call(env, 'POST', '/api/person', ADMIN, { name: 'First Person', sex: 'F', gen: 0 });
  d = await r.json().catch(() => null);
  check('the first person can be added to a fresh installation', r.status === 200 && d && d.ok === true && d.personId === 'P1', r.status + ' ' + JSON.stringify(d));

  console.log(failed ? ('\n' + failed + ' check(s) FAILED') : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('FAIL: unexpected error: ' + e.message); process.exit(1); });