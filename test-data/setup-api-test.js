// test-data/setup-api-test.js - first-run setup in the browser: the Worker side.
// Run: node test-data/setup-api-test.js   (no network, no Cloudflare: a fake KV storage is used)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
if (!globalThis.crypto) globalThis.crypto = crypto.webcrypto;

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8').replace(/export\s+default/, 'module.exports =');
const mod = { exports: {} };
new Function('module', 'exports', 'require', src)(mod, mod.exports, require);
const worker = mod.exports;

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
let total = 0, failed = 0;
function check(name, cond) {
  total++;
  if (cond) console.log('ok - ' + name);
  else { failed++; console.log('FAIL - ' + name); }
}

function makeKV() {
  const m = new Map();
  const kv = {
    puts: [], _m: m,
    async get(k) { return m.has(k) ? m.get(k) : null; },
    async put(k, v, o) { kv.puts.push({ k, o }); m.set(k, String(v)); },
    async delete(k) { m.delete(k); },
    async list() { return { keys: [...m.keys()].map(name => ({ name })) }; },
  };
  return kv;
}

const TOKEN = 'k3y-0123456789abcdef-0123456789abcdef';
function freshEnv(extra) {
  return Object.assign({
    TREE_KV: makeKV(), TREE_ACTIVE: 'true',
    ADMIN_PASSWORD_HASH: 'PLACEHOLDER_ADMIN_HASH',
    GUEST_PASSWORD_HASH: 'PLACEHOLDER_GUEST_HASH',
    SETUP_TOKEN_HASH: sha(TOKEN),
  }, extra || {});
}

async function call(env, method, p, opt) {
  opt = opt || {};
  const headers = { 'CF-Connecting-IP': opt.ip || '10.0.0.1' };
  if (opt.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opt.header) headers['X-Password'] = opt.header;
  const req = new Request('https://tree.example.workers.dev' + p, {
    method, headers, body: opt.body !== undefined ? JSON.stringify(opt.body) : undefined,
  });
  const res = await worker.fetch(req, env);
  let data = null;
  try { data = await res.json(); } catch (e) {}
  return { status: res.status, data };
}
const setup = (env, body, ip) => call(env, 'POST', '/api/setup', { body, ip });
const login = (env, password, ip) => call(env, 'POST', '/api/login', { body: { password }, ip });

const ADMIN = 'Admin-pass-123456';
const GUEST = 'guest-pass-12';

(async () => {
  // ---- before the setup ----
  let env = freshEnv();
  let r = await call(env, 'GET', '/api/setup-status');
  check('status: the setup is still needed on a fresh installation', r.status === 200 && r.data.needsSetup === true);
  check('status: needs no password', r.status === 200);

  r = await login(env, 'anything-at-all');
  check('login before the setup is refused (401)', r.status === 401);
  r = await login(env, 'PLACEHOLDER_ADMIN_HASH');
  check('the deploy-time placeholder text is not a password', r.status === 401);
  r = await call(env, 'GET', '/api/settings', { header: 'PLACEHOLDER_ADMIN_HASH' });
  check('the placeholder text is not accepted as an administrator header either', r.status === 401);

  // ---- wrong keys ----
  env = freshEnv();
  r = await setup(env, { token: 'wrong-key-wrong-key-wrong', adminPassword: ADMIN, guestPassword: GUEST });
  check('a wrong key is refused (403, bad_token)', r.status === 403 && r.data.code === 'bad_token');
  r = await setup(env, { token: 'short', adminPassword: ADMIN, guestPassword: GUEST });
  check('a too short key is refused (403)', r.status === 403);
  r = await setup(env, { adminPassword: ADMIN, guestPassword: GUEST });
  check('a missing key is refused (403)', r.status === 403);
  check('nothing but the attempt counter was written, and with an expiry',
    env.TREE_KV.puts.length > 0 && env.TREE_KV.puts.every(c => /^rl_login_/.test(c.k) && c.o && c.o.expirationTtl > 0));
  r = await call(env, 'GET', '/api/setup-status');
  check('still needed after wrong keys', r.data.needsSetup === true);

  let env2 = freshEnv({ SETUP_TOKEN_HASH: 'PLACEHOLDER_SETUP_TOKEN_HASH' });
  r = await setup(env2, { token: TOKEN, adminPassword: ADMIN, guestPassword: GUEST });
  check('without a configured key hash the setup is impossible (403)', r.status === 403);

  // ---- rate limit on the key ----
  env = freshEnv();
  let all403 = true;
  for (let i = 0; i < 10; i++) { const x = await setup(env, { token: 'bad-key-bad-key-bad-key-' + i, adminPassword: ADMIN, guestPassword: GUEST }); if (x.status !== 403) all403 = false; }
  check('ten wrong keys are answered with 403', all403);
  r = await setup(env, { token: TOKEN, adminPassword: ADMIN, guestPassword: GUEST });
  check('the eleventh attempt is blocked (429), even with the right key', r.status === 429);
  r = await setup(env, { token: TOKEN, adminPassword: ADMIN, guestPassword: GUEST }, '10.0.0.2');
  check('another address is not affected and can finish the setup', r.status === 200 && r.data.ok === true);

  // ---- password rules ----
  env = freshEnv();
  const cases = [
    ['the relatives password shorter than 8 is refused', { adminPassword: ADMIN, guestPassword: 'short' }, 'guest_short'],
    ['the administrator password shorter than 10 is refused', { adminPassword: 'abcdefghi', guestPassword: GUEST }, 'admin_short'],
    ['a simple administrator password is refused', { adminPassword: '1234567890', guestPassword: GUEST }, 'admin_weak'],
    ['a simple relatives password is refused', { adminPassword: ADMIN, guestPassword: 'Password' }, 'guest_weak'],
    ['equal passwords are refused', { adminPassword: 'same-password-1', guestPassword: 'same-password-1' }, 'same'],
    ['a missing password is refused', { adminPassword: ADMIN }, 'need_both'],
    ['a password that is not text is refused', { adminPassword: 12345678901, guestPassword: GUEST }, 'need_both'],
  ];
  for (const c of cases) {
    r = await setup(env, Object.assign({ token: TOKEN }, c[1]));
    check(c[0] + ' (400, ' + c[2] + ')', r.status === 400 && r.data.code === c[2]);
  }
  check('refused passwords write nothing', env.TREE_KV.puts.length === 0);

  // ---- the good setup ----
  env = freshEnv();
  r = await setup(env, { token: TOKEN, adminPassword: ADMIN, guestPassword: GUEST });
  check('the setup with the right key and good passwords succeeds', r.status === 200 && r.data.ok === true && r.data.role === 'admin');
  check('the administrator hash is stored', env.TREE_KV._m.get('admin_password_hash') === sha(ADMIN));
  check('the relatives hash is stored', env.TREE_KV._m.get('guest_password_hash_override') === sha(GUEST));
  check('the "done" mark is stored', env.TREE_KV._m.get('setup_done') === '1');
  check('the "done" mark is written last', env.TREE_KV.puts[env.TREE_KV.puts.length - 1].k === 'setup_done');
  check('the passwords themselves are never stored', ![...env.TREE_KV._m.values()].some(v => v.includes(ADMIN) || v.includes(GUEST)));

  r = await login(env, ADMIN);
  check('then the administrator password logs in as admin', r.status === 200 && r.data.role === 'admin');
  r = await login(env, GUEST);
  check('and the relatives password logs in as guest', r.status === 200 && r.data.role === 'guest');
  r = await login(env, 'something-else-1');
  check('another password is still refused', r.status === 401);
  r = await call(env, 'GET', '/api/settings', { header: ADMIN });
  check('the administrator header works for the settings request', r.status === 200);
  r = await call(env, 'GET', '/api/setup-status');
  check('status: the setup is no longer needed', r.data.needsSetup === false);

  r = await setup(env, { token: TOKEN, adminPassword: 'Another-admin-777', guestPassword: 'another-guest-77' });
  check('the setup cannot be repeated (409)', r.status === 409 && r.data.code === 'already_done');
  r = await login(env, ADMIN);
  check('the passwords did not change after the repeated try', r.status === 200 && r.data.role === 'admin');

  // ---- changing the relatives password later still works and still guards against equality ----
  r = await call(env, 'PATCH', '/api/settings/guest-password', { header: ADMIN, body: { password: ADMIN } });
  check('the relatives password cannot be set equal to the administrator password', r.status === 400);
  r = await call(env, 'PATCH', '/api/settings/guest-password', { header: ADMIN, body: { password: 'brand-new-guest-1' } });
  check('the administrator can change the relatives password', r.status === 200 && r.data.ok === true);
  r = await login(env, 'brand-new-guest-1');
  check('the new relatives password works', r.status === 200 && r.data.role === 'guest');
  r = await login(env, GUEST);
  check('the old relatives password no longer works', r.status === 401);

  // ---- an installation made the old way (passwords in the deploy settings), and the demo ----
  const legacy = freshEnv({ ADMIN_PASSWORD_HASH: sha('legacy-admin-pass-1'), GUEST_PASSWORD_HASH: sha('legacy-guest-1') });
  r = await call(legacy, 'GET', '/api/setup-status');
  check('legacy: no setup is offered', r.data.needsSetup === false);
  r = await setup(legacy, { token: TOKEN, adminPassword: ADMIN, guestPassword: GUEST });
  check('legacy: the setup is refused (409)', r.status === 409);
  r = await login(legacy, 'legacy-admin-pass-1');
  check('legacy: the old administrator password still works', r.status === 200 && r.data.role === 'admin');
  r = await login(legacy, 'legacy-guest-1');
  check('legacy: the old relatives password still works', r.status === 200 && r.data.role === 'guest');
  check('legacy: nothing was written by the refused setup', legacy.TREE_KV.puts.every(c => /^rl_login_/.test(c.k)));

  // ---- a storage problem must not open the setup ----
  const broken = freshEnv();
  broken.TREE_KV.get = async () => { throw new Error('storage down'); };
  r = await call(broken, 'GET', '/api/setup-status');
  check('storage problem: the setup is not offered', r.status === 200 && r.data.needsSetup === false);

  console.log(total + ' checks, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log('FAIL - the test crashed: ' + (e && e.stack || e)); process.exit(1); });
