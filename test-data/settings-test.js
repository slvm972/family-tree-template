// test-data/settings-test.js - checks of the project settings in the Worker (run: node test-data/settings-test.js)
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
const TREE = { nodes: { P1: { id: 'P1', name: 'Ann Test', birth: '9 OCT 1990', death: '', phone: '+1-555-0100', rel: 'x' } },
  families: {}, relatives: {}, child_of: {}, parent_in: {}, grandparents: {} };
const env = {
  ADMIN_PASSWORD_HASH: sha('admin-pass-1234'),
  GUEST_PASSWORD_HASH: sha('guest-pass-1234'),
  TREE_ACTIVE: 'true',
  FAMILY_NAME_RU: 'PLACEHOLDER_FAMILY_NAME',
  FAMILY_SLUG: 'PLACEHOLDER_FAMILY_SLUG',
  CALENDAR_UID_DOMAIN: 'PLACEHOLDER_CALENDAR_UID_DOMAIN',
  TREE_KV: makeKV({ tree_data: JSON.stringify(TREE) }),
};
let ipn = 10;
async function call(method, urlPath, pw, body) {
  const headers = { 'CF-Connecting-IP': '10.1.0.' + (ipn++), 'Content-Type': 'application/json' };
  if (pw) headers['X-Password'] = pw;
  const init = { method, headers };
  if (body !== undefined) init.body = JSON.stringify(body);
  return worker.fetch(new Request('https://t.test' + urlPath, init), env);
}
const ADMIN = 'admin-pass-1234', GUEST = 'guest-pass-1234';
let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log('PASS ' + name);
  else { failed++; console.log('FAIL ' + name + (extra ? ' (' + extra + ')' : '')); }
}

(async () => {
  let r = await call('GET', '/api/settings');
  check('GET /api/settings without password is refused (401)', r.status === 401, 'status ' + r.status);

  r = await call('GET', '/api/settings', GUEST);
  let d = await r.json();
  check('guest can read the settings (200)', r.status === 200 && d.ok === true, 'status ' + r.status);
  check('fresh install: not configured, deploy-time placeholders are shown as empty',
    d.settings && d.settings.configured === false && d.settings.familyNameRu === '' && d.settings.fileSlug === '', JSON.stringify(d.settings));

  r = await call('PUT', '/api/settings', GUEST, { familyNameRu: 'X', ownerEmail: 'a@b.co' });
  check('guest cannot change the settings (403)', r.status === 403, 'status ' + r.status);

  r = await call('PUT', '/api/settings', ADMIN, { ownerEmail: 'a@b.co' });
  d = await r.json();
  check('no family name at all is refused (need_name)', r.status === 400 && d.code === 'need_name', JSON.stringify(d));

  r = await call('PUT', '/api/settings', ADMIN, { familyNameRu: 'Levin' });
  d = await r.json();
  check('missing e-mail is refused (need_email)', r.status === 400 && d.code === 'need_email', JSON.stringify(d));

  r = await call('PUT', '/api/settings', ADMIN, { familyNameRu: 'Levin', ownerEmail: 'not-an-email' });
  d = await r.json();
  check('wrong e-mail is refused (bad_email)', r.status === 400 && d.code === 'bad_email', JSON.stringify(d));

  r = await call('PUT', '/api/settings', ADMIN, { familyNameRu: 'L'.repeat(81), ownerEmail: 'a@b.co' });
  d = await r.json();
  check('too long name is refused (too_long)', r.status === 400 && d.code === 'too_long', JSON.stringify(d));

  r = await call('PUT', '/api/settings', ADMIN, { familyNameRu: 'Levin', familyNameEn: 'Levin Family', ownerEmail: 'owner@example.com', fileSlug: 'Bad Slug!' });
  d = await r.json();
  check('valid settings are saved (200)', r.status === 200 && d.ok === true && d.settings.configured === true, JSON.stringify(d));
  check('an invalid slug falls back to "family"', d.settings && d.settings.fileSlug === 'family', d.settings && d.settings.fileSlug);

  r = await call('PUT', '/api/settings', ADMIN, { familyNameRu: 'Levin', familyNameEn: 'Levin Family', ownerEmail: 'owner@example.com', fileSlug: 'other' });
  d = await r.json();
  check('the slug stays stable once chosen', d.settings && d.settings.fileSlug === 'family', d.settings && d.settings.fileSlug);
  check('calendar domain is derived from the slug', d.settings && d.settings.calendarUidDomain === 'family.family-tree', d.settings && d.settings.calendarUidDomain);

  r = await call('GET', '/api/settings', GUEST);
  d = await r.json();
  check('guest reads the saved name and e-mail',
    d.settings && d.settings.familyNameRu === 'Levin' && d.settings.familyNameEn === 'Levin Family' && d.settings.ownerEmail === 'owner@example.com' && d.settings.configured === true, JSON.stringify(d.settings));

  r = await call('GET', '/calendar.ics', GUEST);
  let txt = await r.text();
  check('birthday calendar uses the saved family name', r.status === 200 && txt.includes('PRODID:-//Levin//') && !txt.includes('PLACEHOLDER'), txt.slice(0, 120));
  check('birthday calendar uses the saved slug and domain',
    (r.headers.get('Content-Disposition') || '').includes('family-birthdays.ics') && txt.includes('birthday-P1@family.family-tree'), r.headers.get('Content-Disposition'));

  r = await call('GET', '/contacts.vcf', GUEST);
  txt = await r.text();
  check('contacts file uses the saved family name and slug',
    r.status === 200 && txt.includes('ORG:Levin') && (r.headers.get('Content-Disposition') || '').includes('family-contacts.vcf') && !txt.includes('PLACEHOLDER'), txt.slice(0, 160));

  console.log(failed ? ('\n' + failed + ' check(s) FAILED') : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('FAIL: unexpected error: ' + e.message); process.exit(1); });