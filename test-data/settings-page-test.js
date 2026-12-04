// test-data/settings-page-test.js - checks of the settings form code of the page (run: node test-data/settings-page-test.js)
// Takes the real code out of index.html and runs it against a tiny fake page. No browser, no network.
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const a = html.indexOf('// ---- project settings (admin form) ----');
const b = html.indexOf('// ---- end project settings ----');
if (a < 0 || b < 0 || b < a) { console.error('FAIL: settings code not found in index.html'); process.exit(1); }
const src = html.slice(a, b);

const KNOWN = ['ps_saved', 'ps_guest_saved', 'ps_err_generic', 'ps_err_bad_email', 'ps_err_need_name', 'ps_err_need_email', 'ps_err_too_long', 'ps_err_guest_short', 'ps_err_guest_same'];
function makePage(over) {
  over = over || {};
  const els = {};
  const clicks = [];
  const mk = id => ({ id, value: '', style: {}, dataset: {}, textContent: '', placeholder: '',
    addEventListener() {}, click() { clicks.push(id); } });
  const document = {
    getElementById: id => (els[id] = els[id] || mk(id)),
    querySelector: sel => (els[sel] = els[sel] || mk(sel)),
    querySelectorAll: () => [],
  };
  const TREE_CONFIG = { familyNameRu: 'OLDRU', familyNameEn: 'OLDEN', familyNameHe: 'OLDHE', ownerEmail: 'CHANGE_ME@example.com', fileSlug: 'family', calendarUidDomain: 'family-tree' };
  const UI = {
    ru: { tree_title: 'T OLDRU', prompt_header: 'Add OLDRU:', prompt_fix_header: 'Fix OLDRU:', login_title: 'Neutral RU' },
    en: { tree_title: 'T OLDEN', prompt_header: 'Add OLDEN:', prompt_fix_header: 'Fix OLDEN:', login_title: 'Neutral EN' },
    he: { tree_title: 'T OLDHE', prompt_header: 'Add OLDHE:', prompt_fix_header: 'Fix OLDHE:', login_title: 'Neutral HE' },
  };
  const calls = [];
  const queue = (over.responses || []).slice();
  const fetchMock = (url, init) => {
    calls.push({ url, init: init || {} });
    const next = queue.shift() || { status: 404, body: {} };
    return Promise.resolve({ ok: next.status >= 200 && next.status < 300, status: next.status, json: () => Promise.resolve(next.body) });
  };
  const toasts = [];
  const win = { _userRole: over.role === undefined ? 'admin' : over.role, applyLangCalls: 0, applyLang() { this.applyLangCalls++; } };
  const fn = new Function('TREE_CONFIG', 'UI', 'window', 'document', 'fetch', 'WORKER_URL', '_sessionPassword', 'currentLang', 'showToast', 't',
    src + '\nreturn { slugFromName, applyProjectSettings, loadProjectSettings, saveApSettings, changeGuestPassword, state: () => ({ prompted: _settingsPrompted, settings: _projectSettings }), setSettings: s => { _projectSettings = s; } };');
  const api = fn(TREE_CONFIG, UI, win, document, fetchMock, 'http://worker.test', 'pw-1234', 'ru', (m, bad) => toasts.push(m), k => (KNOWN.includes(k) ? 'TXT:' + k : k));
  return { api, els, clicks, TREE_CONFIG, UI, calls, win, toasts };
}
const wait = () => new Promise(r => setTimeout(r, 15));
let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log('PASS ' + name);
  else { failed++; console.log('FAIL ' + name + (extra ? ' (' + extra + ')' : '')); }
}

(async () => {
  let p = makePage();
  check('slug from an English name', p.api.slugFromName('Levin Family!') === 'levin-family', p.api.slugFromName('Levin Family!'));
  check('slug is empty for a non-Latin name', p.api.slugFromName('\u041b\u0435\u0432\u0438\u043d') === '');

  p = makePage();
  p.api.applyProjectSettings({ familyNameRu: 'NEWRU', familyNameEn: '', familyNameHe: '', ownerEmail: 'o@x.co', fileSlug: 'levin', calendarUidDomain: 'levin.family-tree', configured: true });
  check('one filled name is used for all three languages', p.TREE_CONFIG.familyNameRu === 'NEWRU' && p.TREE_CONFIG.familyNameEn === 'NEWRU' && p.TREE_CONFIG.familyNameHe === 'NEWRU');
  check('e-mail, slug and calendar domain are applied', p.TREE_CONFIG.ownerEmail === 'o@x.co' && p.TREE_CONFIG.fileSlug === 'levin' && p.TREE_CONFIG.calendarUidDomain === 'levin.family-tree');
  check('dictionary texts built from the old name are rebuilt',
    p.UI.ru.tree_title === 'T NEWRU' && p.UI.en.tree_title === 'T NEWRU' && p.UI.he.prompt_header === 'Add NEWRU:' && p.UI.en.prompt_fix_header === 'Fix NEWRU:');
  check('the neutral login title is left alone', p.UI.ru.login_title === 'Neutral RU' && p.UI.en.login_title === 'Neutral EN');
  check('the page is re-translated after the names changed', p.win.applyLangCalls === 1, 'calls ' + p.win.applyLangCalls);

  p = makePage();
  p.api.applyProjectSettings({ familyNameRu: '', familyNameEn: '', familyNameHe: '', ownerEmail: '', configured: false });
  check('empty settings change nothing', p.TREE_CONFIG.familyNameRu === 'OLDRU' && p.UI.ru.tree_title === 'T OLDRU' && p.win.applyLangCalls === 0);

  p = makePage({ responses: [{ status: 200, body: { ok: true, settings: { familyNameRu: '', configured: false } } }] });
  await p.api.loadProjectSettings(); await wait();
  check('settings are requested with the password', p.calls.length === 1 && p.calls[0].url === 'http://worker.test/api/settings' && p.calls[0].init.headers['X-Password'] === 'pw-1234');
  check('first run: the administrator gets the form opened by itself', p.els['admin-panel-overlay'] && p.els['admin-panel-overlay'].style.display === 'flex' && p.clicks.length === 1 && p.api.state().prompted === true);
  await p.api.loadProjectSettings();
  check('the form is not forced a second time in the same session', p.clicks.length === 1);

  p = makePage({ role: 'guest', responses: [{ status: 200, body: { ok: true, settings: { familyNameRu: 'G', configured: false } } }] });
  await p.api.loadProjectSettings(); await wait();
  check('a guest never gets the form', p.clicks.length === 0 && p.TREE_CONFIG.familyNameRu === 'G');

  p = makePage({ responses: [{ status: 200, body: { ok: true, settings: { familyNameRu: 'Done', ownerEmail: 'a@b.co', configured: true } } }] });
  await p.api.loadProjectSettings(); await wait();
  check('already configured: the form is not opened', p.clicks.length === 0 && p.api.state().prompted === false);

  p = makePage({ responses: [{ status: 404, body: {} }] });
  let threw = false;
  try { await p.api.loadProjectSettings(); } catch (e) { threw = true; }
  check('an older Worker without the endpoint: silently ignored', !threw && p.TREE_CONFIG.familyNameRu === 'OLDRU');

  p = makePage({ responses: [{ status: 200, body: { ok: true, settings: { familyNameRu: 'Lev', familyNameEn: 'Lev', fileSlug: 'lev', ownerEmail: 'a@b.co', configured: true } } }] });
  p.els['ps-name-ru'] = { value: ' Lev ' }; p.els['ps-name-en'] = { value: 'Lev Family' }; p.els['ps-name-he'] = { value: '' }; p.els['ps-email'] = { value: 'a@b.co ' };
  await p.api.saveApSettings();
  let body = JSON.parse(p.calls[0].init.body);
  check('save sends the trimmed fields with PUT and the password', p.calls[0].init.method === 'PUT' && p.calls[0].init.headers['X-Password'] === 'pw-1234' && body.familyNameRu === 'Lev' && body.ownerEmail === 'a@b.co');
  check('first save proposes a slug from the English name', body.fileSlug === 'lev-family', body.fileSlug);
  check('a successful save is confirmed and applied', p.els['ps-status'].textContent === 'TXT:ps_saved' && p.TREE_CONFIG.familyNameRu === 'Lev' && p.toasts.length === 1);

  p = makePage({ responses: [{ status: 200, body: { ok: true, settings: { familyNameRu: 'Lev', configured: true } } }] });
  p.api.setSettings({ fileSlug: 'kept' });
  p.els['ps-name-ru'] = { value: 'Lev' }; p.els['ps-name-en'] = { value: '' }; p.els['ps-name-he'] = { value: '' }; p.els['ps-email'] = { value: 'a@b.co' };
  await p.api.saveApSettings();
  body = JSON.parse(p.calls[0].init.body);
  check('once a slug exists the page does not send a new one', !('fileSlug' in body));

  p = makePage({ responses: [{ status: 400, body: { ok: false, code: 'bad_email' } }] });
  p.els['ps-name-ru'] = { value: 'Lev' }; p.els['ps-name-en'] = { value: '' }; p.els['ps-name-he'] = { value: '' }; p.els['ps-email'] = { value: 'oops' };
  await p.api.saveApSettings();
  check('a server error code becomes the matching message', p.els['ps-status'].textContent === 'TXT:ps_err_bad_email', p.els['ps-status'].textContent);

  p = makePage({ responses: [{ status: 400, body: { ok: false, code: 'weird' } }] });
  p.els['ps-name-ru'] = { value: 'Lev' }; p.els['ps-name-en'] = { value: '' }; p.els['ps-name-he'] = { value: '' }; p.els['ps-email'] = { value: 'a@b.co' };
  await p.api.saveApSettings();
  check('an unknown error code falls back to the generic message', p.els['ps-status'].textContent === 'TXT:ps_err_generic', p.els['ps-status'].textContent);

  p = makePage({ responses: [{ status: 500, body: null }] });
  p.els['ps-name-ru'] = { value: 'Lev' }; p.els['ps-name-en'] = { value: '' }; p.els['ps-name-he'] = { value: '' }; p.els['ps-email'] = { value: 'a@b.co' };
  await p.api.saveApSettings();
  check('an unknown failure gives the generic message', p.els['ps-status'].textContent === 'TXT:ps_err_generic');

  p = makePage();
  p.els['ps-guest-new'] = { value: 'short' };
  await p.api.changeGuestPassword();
  check('a short guest password is stopped before any request', p.calls.length === 0 && p.els['ps-status'].textContent === 'TXT:ps_err_guest_short');

  p = makePage({ responses: [{ status: 200, body: { ok: true } }] });
  p.els['ps-guest-new'] = { value: 'long-enough-1' };
  await p.api.changeGuestPassword();
  check('guest password is sent with PATCH and the field is cleared', p.calls[0].init.method === 'PATCH' && p.calls[0].url.endsWith('/api/settings/guest-password') && p.els['ps-guest-new'].value === '' && p.els['ps-status'].textContent === 'TXT:ps_guest_saved');

  p = makePage({ responses: [{ status: 400, body: { ok: false } }] });
  p.els['ps-guest-new'] = { value: 'long-enough-1' };
  await p.api.changeGuestPassword();
  check('a refused guest password (same as administrator) gets its message', p.els['ps-status'].textContent === 'TXT:ps_err_guest_same');

  const tabLabelRaw = (html.match(/<button[^>]*data-ap-tab="settings"[^>]*>([^<]*)</) || [])[1] || '';
  const tabLabel = tabLabelRaw.replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n));
  check('the Settings tab button has a Russian default label (the page text is Russian until another language is chosen)', /[\u0410-\u044F]/.test(tabLabel), tabLabel);
  console.log(failed ? ('\n' + failed + ' check(s) FAILED') : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('FAIL: unexpected error: ' + e.message); process.exit(1); });