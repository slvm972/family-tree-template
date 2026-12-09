// test-data/setup-test.js - checks of the installer flow (setup.js) without touching Cloudflare (FT_DRY=1)
// Run: node test-data/setup-test.js
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const TOML = [
  'name = "my-family-tree"', 'main = "src/index.js"', 'compatibility_date = "2024-01-01"', '',
  '[[kv_namespaces]]', 'binding = "TREE_KV"', 'id = "placeholder-kv-id"', '',
  '[vars]', 'GUEST_PASSWORD_HASH = "PLACEHOLDER_GUEST_HASH"', 'ADMIN_PASSWORD_HASH = "PLACEHOLDER_ADMIN_HASH"',
  'SETUP_TOKEN_HASH = "PLACEHOLDER_SETUP_TOKEN_HASH"',
  'TREE_ACTIVE = "true"', 'FAMILY_NAME_RU = "PLACEHOLDER_FAMILY_NAME"', '',
  '[[r2_buckets]]', 'binding = "PHOTOS_BUCKET"', 'bucket_name = "placeholder-photos-bucket-name"', ''
].join('\n');
const HTML = '<html><head><script>\nconst TREE_CONFIG = {\n  workerUrl:    \'https://REPLACE_AFTER_DEPLOY.workers.dev\',\n};\n</script>\n<script src="tree-a.js"></script>\n<script src="https://cdn.example.com/x.js"></script>\n</head><body></body></html>\n';

function setup(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-test-'));
  fs.copyFileSync(path.join(REPO, 'setup.js'), path.join(dir, 'setup.js'));
  fs.writeFileSync(path.join(dir, 'wrangler.toml'), (files && files.toml) || TOML);
  fs.writeFileSync(path.join(dir, 'index.html'), HTML);
  fs.writeFileSync(path.join(dir, 'tree-a.js'), '// module a\n');
  fs.writeFileSync(path.join(dir, 'secret-notes.txt'), 'must never reach the site folder\n');
  fs.mkdirSync(path.join(dir, 'src')); fs.writeFileSync(path.join(dir, 'src', 'index.js'), '// worker\n');
  return dir;
}
function run(dir, lines, env, raw) {
  // By default the installer asks for nothing, so nothing has to be typed. With FT_CONFIRM=1 the pauses come back:
  // then the first typed line is the Enter that accepts the terms of use (unless raw input is requested).
  // Empty input means the input simply closes: any question the installer asked would end the run with exit code 1.
  const confirm = !!(env && env.FT_CONFIRM === '1');
  const typed = raw ? lines : (confirm ? [''].concat(lines) : lines);
  const input = typed.length ? typed.join('\n') + '\n' : '';
  const r = spawnSync(process.execPath, [path.join(dir, 'setup.js')], {
    cwd: dir, input, encoding: 'utf8',
    env: Object.assign({}, process.env, { FT_DRY: '1', FT_LANG: 'en' }, env || {}),
  });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log('PASS ' + name);
  else { failed++; console.log('FAIL ' + name + (extra ? ' (' + String(extra).slice(0, 200) + ')' : '')); }
}
const sha = x => crypto.createHash('sha256').update(x).digest('hex');
// The installer asks for nothing at all (the passwords are chosen in the browser, the terms come with the order, the Cloudflare sign-in starts by itself).
const GOOD = [];
// The address the installer opened in the browser (a dry run writes it to dry-commands.log), and the one-time key inside it.
function openedUrl(dir) {
  const f = path.join(dir, 'dry-commands.log');
  if (!fs.existsSync(f)) return null;
  const m = fs.readFileSync(f, 'utf8').match(/^OPEN (\S+)$/m);
  return m ? m[1] : null;
}
function keyOf(url) { const m = url && url.match(/#setup=([0-9a-f]{48})$/); return m ? m[1] : null; }
function rd(dir, f) { const p = path.join(dir, f); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''; }

// 1. happy path
let d = setup();
let r = run(d, GOOD);
check('happy path: exit code 0', r.code === 0, r.code + ' ' + r.out.slice(-300));
check('no password is asked in the console any more', !/Password for relatives|Administrator password \(at least|Two passwords/.test(r.out), r.out.slice(0, 600));
const toml = fs.readFileSync(path.join(d, 'wrangler.toml'), 'utf8');
const url1 = openedUrl(d);
const key1 = keyOf(url1);
check('the browser is opened on the site address with a one-time key after the # sign (48 hex characters)', /^https:\/\/family-tree-[0-9a-f]{6}\.pages\.dev\/#setup=[0-9a-f]{48}$/.test(url1 || ''), url1);
check('the settings file holds the hash of that key and the storage id, no placeholders for them', !/PLACEHOLDER_SETUP_TOKEN_HASH|placeholder-kv-id|placeholder-photos/.test(toml) && toml.includes('0123456789abcdef0123456789abcdef') && !!key1 && toml.includes('SETUP_TOKEN_HASH = "' + sha(key1) + '"'), toml);
check('the key itself is in no file of the installation folder except the result file', !!key1 && !fs.readdirSync(d).filter(f => fs.statSync(path.join(d, f)).isFile() && !/^(install-result\.txt|dry-commands\.log)$/.test(f)).some(f => fs.readFileSync(path.join(d, f), 'utf8').includes(key1)));
check('the key is not in the site folder either', !!key1 && !rd(d, 'site/index.html').includes(key1));
check('the key never reaches the log or the state file', !!key1 && !rd(d, 'install-log.txt').includes(key1) && !rd(d, 'install-state.json').includes(key1));
check('the key is shown in the console (the buyer needs it if the browser did not open)', !!url1 && r.out.includes(url1));
check('the plain site address is shown too, without the key (this is the one for the relatives)', /DONE![\s\S]*\n   https:\/\/family-tree-[0-9a-f]{6}\.pages\.dev\r?\n/.test(r.out));
const siteFiles = fs.existsSync(path.join(d, 'site')) ? fs.readdirSync(path.join(d, 'site')).sort() : [];
check('the site folder holds only the page and its own scripts', JSON.stringify(siteFiles) === JSON.stringify(['index.html', 'tree-a.js']), siteFiles.join(','));
const siteHtml = fs.existsSync(path.join(d, 'site', 'index.html')) ? fs.readFileSync(path.join(d, 'site', 'index.html'), 'utf8') : '';
check('the Worker address is written into the site copy of the page', siteHtml.includes("workerUrl:    'https://my-family-tree.test-account.workers.dev'"), siteHtml.slice(0, 200));
check('the source index.html is left untouched', fs.readFileSync(path.join(d, 'index.html'), 'utf8') === HTML);
const res = fs.existsSync(path.join(d, 'install-result.txt')) ? fs.readFileSync(path.join(d, 'install-result.txt'), 'utf8') : '';
check('the result file has the site link without the 8-character deployment prefix', /Site: https:\/\/family-tree-[0-9a-f]{6}\.pages\.dev/.test(res), res);
check('the final text tells what to do next and that the passwords are chosen in the browser', r.out.includes('DONE!') && r.out.includes('choose two passwords'), r.out.slice(-900));

// 2. Russian messages
d = setup();
r = run(d, GOOD, { FT_LANG: 'ru' });
check('Russian system: messages are in Russian', r.out.includes('\u0428\u0410\u0413 1 \u0438\u0437 4') && r.out.includes('\u0413\u041E\u0422\u041E\u0412\u041E'), r.out.slice(0, 200));
d = setup();
r = run(d, GOOD, { FT_LANG: 'he' });
check('Hebrew system: the console falls back to English', r.out.includes('STEP 1 of 4'));

// 3. no photo storage
d = setup();
r = run(d, GOOD, { FT_FAIL_R2: '1' });
const toml2 = fs.readFileSync(path.join(d, 'wrangler.toml'), 'utf8');
check('no photo storage: installation still succeeds', r.code === 0 && r.out.includes('DONE!'), r.out.slice(-200));
check('no photo storage: its block is removed from the settings file (otherwise publishing would fail)', !toml2.includes('r2_buckets') && !toml2.includes('placeholder-photos') && toml2.includes('[vars]'), toml2);

// 4. data storage failure stops everything
d = setup();
r = run(d, GOOD, { FT_FAIL_KV: '1' });
check('data storage failure: exit code 1 and an explanation', r.code === 1 && r.out.includes('Could not create the data storage'), r.out.slice(-200));
check('data storage failure: nothing was published', !fs.existsSync(path.join(d, 'site')));

// 5. a half-finished run can be repeated, a finished one is not repeated
d = setup();
r = run(d, GOOD, { FT_FAIL_WORKER: '1' });
check('Worker failure: exit code 1', r.code === 1, r.code);
r = run(d, GOOD);
check('after a failed run the installation can be started again from the beginning', r.code === 0 && r.out.includes('DONE!'), r.out.slice(-200));
r = run(d, GOOD);
check('a finished installation is not repeated', r.code === 0 && r.out.includes('already done') && !r.out.includes('STEP 1 of 4'), r.out.slice(-200));

// 6. Pages failure
d = setup();
r = run(d, GOOD, { FT_FAIL_PAGES: '1' });
check('site publishing failure: exit code 1 and an explanation', r.code === 1 && r.out.includes('Could not publish the site'), r.out.slice(-200));

// 7. signing in to Cloudflare (the step that most often fails for a newcomer)
d = setup();
r = run(d, GOOD);
check('already signed in: the sign-in is skipped without asking for Enter', r.out.includes('already signed in') && !r.out.includes('wrangler login'), r.out.slice(0, 400));
d = setup();
r = run(d, GOOD, { FT_LOGIN_FAILS: '0' });
check('not signed in yet: signs in by itself (no Enter), continues', r.code === 0 && r.out.includes('Signed in to Cloudflare.') && r.out.includes('wrangler login') && r.out.includes('DONE!') && !/Press Enter/.test(r.out), r.out.slice(-250));
check('the sign-in text says the account can be created on the Cloudflare page, and mentions the 2 minutes', r.out.includes('Sign up') && r.out.includes('2 minutes'), r.out.slice(0, 900));
d = setup();
r = run(d, [], { FT_LOGIN_FAILS: '2' });
check('a sign-in window that expires twice is repeated by itself (no Enter) and then succeeds', r.code === 0 && (r.out.match(/window expired/g) || []).length === 2 && (r.out.match(/wrangler login/g) || []).length === 3 && r.out.includes('Signed in to Cloudflare.') && r.out.includes('DONE!') && !/Press Enter/.test(r.out), r.out.slice(-400));
check('the expired-window message tells to use the NEWEST browser tab', /NEWEST browser tab/.test(r.out));
d = setup();
r = run(d, [], { FT_LOGIN_FAILS: '99', FT_LOGIN_ATTEMPTS: '3' });
check('a sign-in that never succeeds stops after the allowed attempts and points to the log', r.code === 1 && r.out.includes('all the attempts') && r.out.includes('install-log.txt') && (r.out.match(/> npx --yes wrangler login/g) || []).length === 3 && (r.out.match(/window expired/g) || []).length === 2, r.out.slice(-400));
check('the last failed window does not promise a new one (the expired message is shown only when another window follows)', (r.out.match(/window expired/g) || []).length === 2);
check('after a failed sign-in nothing was created or published and the settings file is untouched',
  !fs.existsSync(path.join(d, 'site')) && !fs.existsSync(path.join(d, 'install-result.txt')) && fs.readFileSync(path.join(d, 'wrangler.toml'), 'utf8').includes('PLACEHOLDER_SETUP_TOKEN_HASH'));

// 8. the log
d = setup();
r = run(d, GOOD);
const logTxt = fs.existsSync(path.join(d, 'install-log.txt')) ? fs.readFileSync(path.join(d, 'install-log.txt'), 'utf8') : '';
check('a log file is written', logTxt.includes('STEP 1 of 4') && logTxt.includes('DONE!'), logTxt.slice(0, 200));
check('the log has no password and no one-time key (nothing secret is ever logged)', !/guest-pass-12|admin-pass-123456/.test(logTxt) && !/#setup=|[0-9a-f]{48}/.test(logTxt), logTxt.slice(-300));

// 9. a repeated run reuses what the earlier run created (the sandbox test hit "namespace already exists")
d = setup();
run(d, GOOD, { FT_FAIL_WORKER: '1' });
r = run(d, GOOD);
const cmds = fs.readFileSync(path.join(d, 'dry-commands.log'), 'utf8').split('\n');
check('a repeated run reuses the data storage instead of creating it again', r.code === 0 && r.out.includes('created earlier') && cmds.filter(c => /kv namespace create/.test(c)).length === 1, cmds.join(' / '));
check('a repeated run reuses the photo storage instead of creating it again', cmds.filter(c => /r2 bucket create/.test(c)).length === 1);
check('the data storage gets a unique title, so it cannot clash with an existing namespace', /kv namespace create family_tree_[0-9a-f]{6}\b/.test(cmds.join('\n')), cmds.join(' / '));
check('every wrangler call is non-interactive (npx --yes)', cmds.every(c => !/npx wrangler/.test(c)));
const stTxt = fs.existsSync(path.join(d, 'install-state.json')) ? fs.readFileSync(path.join(d, 'install-state.json'), 'utf8') : '';
check('the state file keeps only storage ids, no key', stTxt.includes('kvId') && !/#setup=|[0-9a-f]{48}/.test(stTxt), stTxt);

// 10. terms of use and the order number
d = setup();
r = run(d, GOOD);
check('the terms of use are shown before anything is done', r.out.includes('TERMS OF USE') && r.out.indexOf('TERMS OF USE') < r.out.indexOf('STEP 1 of 4'), r.out.slice(0, 300));
check('the terms mention one tree, no resale, own data, support and the contact', ['ONE family tree', 'resell', 'belongs to you', 'Paid support', 'slvm97238@gmail.com'].every(x => r.out.includes(x)));
check('a copy of the accepted terms is saved as TERMS.txt', fs.existsSync(path.join(d, 'TERMS.txt')) && fs.readFileSync(path.join(d, 'TERMS.txt'), 'utf8').includes('TERMS OF USE'));
const res10 = fs.readFileSync(path.join(d, 'install-result.txt'), 'utf8');
check('the result file records that the terms were shown at the start (version 1)', res10.includes('Terms: shown at the start of the installation (version 1)'), res10);
d = setup();
r = run(d, [], { FT_CONFIRM: '1' }, true);
check('FT_CONFIRM=1: without the Enter that accepts the terms nothing is done (exit 1)', r.code === 1 && !fs.existsSync(path.join(d, 'site')) && !fs.existsSync(path.join(d, 'install-state.json')) && fs.readFileSync(path.join(d, 'wrangler.toml'), 'utf8').includes('PLACEHOLDER_SETUP_TOKEN_HASH'), r.code + ' ' + r.out.slice(-200));
d = setup();
r = run(d, GOOD, { FT_LANG: 'ru' });
check('Russian system: the terms are in Russian', r.out.includes('\u0423\u0421\u041B\u041E\u0412\u0418\u042F \u0418\u0421\u041F\u041E\u041B\u042C\u0417\u041E\u0412\u0410\u041D\u0418\u042F') && r.out.includes('\u041E\u0414\u041D\u041E \u0441\u0435\u043C\u0435\u0439\u043D\u043E\u0435 \u0434\u0435\u0440\u0435\u0432\u043E'), r.out.slice(0, 200));
d = setup();
fs.writeFileSync(path.join(d, 'order.txt'), 'Order: FT-2026-0001\nBuilt: test\n');
r = run(d, GOOD);
check('an order number in order.txt is shown at the start', r.out.includes('Order number: FT-2026-0001'), r.out.slice(0, 300));
check('the order number is written to the result file', fs.readFileSync(path.join(d, 'install-result.txt'), 'utf8').includes('Order: FT-2026-0001'));
check('the order number is also in the log', fs.readFileSync(path.join(d, 'install-log.txt'), 'utf8').includes('FT-2026-0001'));
d = setup();
r = run(d, GOOD);
check('without order.txt there is no order line', !fs.readFileSync(path.join(d, 'install-result.txt'), 'utf8').includes('Order:'));

// 11. the finished tree is opened in the browser
d = setup();
r = run(d, GOOD);
let cmds11 = fs.readFileSync(path.join(d, 'dry-commands.log'), 'utf8');
check('at the end the finished site is opened in the browser (on the first-open link)', /^OPEN https:\/\/family-tree-[0-9a-f]{6}\.pages\.dev\/#setup=[0-9a-f]{48}$/m.test(cmds11) && r.out.includes('Opening your tree'), cmds11.slice(-200));
check('the browser tab "Authorization granted" can be closed (the buyer is told)', (function () { const d2 = setup(); const r2 = run(d2, GOOD, { FT_LOGIN_FAILS: '0' }); return r2.out.includes('Authorization granted'); })());
d = setup();
r = run(d, GOOD, { FT_FAIL_PAGES: '1' });
const cmdsFail = fs.existsSync(path.join(d, 'dry-commands.log')) ? fs.readFileSync(path.join(d, 'dry-commands.log'), 'utf8') : '';
check('if publishing fails, nothing is opened', r.code === 1 && !/^OPEN /m.test(cmdsFail));

// 12. the one-time key (passwords are chosen in the browser, see the Worker routes /api/setup-status and /api/setup)
d = setup();
r = run(d, []);
const resA = rd(d, 'install-result.txt');
const urlA = openedUrl(d);
check('the result file has the plain site address and the first-open link with the key', /Site: https:\/\/family-tree-[0-9a-f]{6}\.pages\.dev\r?\n/.test(resA) && !!urlA && resA.includes('First-open link') && resA.includes(urlA), resA);
check('the result file warns not to share the file before the passwords are chosen', /do not share this file/i.test(resA), resA);
const d3 = setup();
run(d3, []);
check('every installation gets its own key', !!keyOf(urlA) && !!keyOf(openedUrl(d3)) && keyOf(urlA) !== keyOf(openedUrl(d3)));
d = setup();
run(d, GOOD, { FT_FAIL_WORKER: '1' });
check('a failed run does not open the browser and leaves no key behind', !openedUrl(d) && !fs.existsSync(path.join(d, 'install-result.txt')));
r = run(d, GOOD);
const urlB = openedUrl(d);
check('after a repeated run the settings file holds the hash of the NEW key', r.code === 0 && !!keyOf(urlB) && rd(d, 'wrangler.toml').includes('SETUP_TOKEN_HASH = "' + sha(keyOf(urlB)) + '"'), urlB);
d = setup();
r = run(d, [], { FT_LANG: 'ru' });
check('Russian system: the closing text tells that the passwords are chosen in the browser', r.out.includes('\u0434\u0432\u0430 \u043F\u0430\u0440\u043E\u043B\u044F') && r.out.includes('install-result.txt'), r.out.slice(-700));
d = setup();
r = run(d, GOOD, { FT_FAIL_KV: '1' });
check('a failure before the settings step leaves the key placeholder in the settings file', rd(d, 'wrangler.toml').includes('PLACEHOLDER_SETUP_TOKEN_HASH'));

// 13. silent mode: from the start of the .bat to the first-open link the installer never waits for a key press
d = setup();
r = run(d, []);
check('by default the installer finishes with NO input at all (it never waits for a key)', r.code === 0 && r.out.includes('DONE!'), r.code + ' ' + r.out.slice(-300));
check('the output has no "Press Enter" (English) and no "Enter" request (Russian)', !/Press Enter/.test(r.out) && !/Enter, /.test(r.out));
check('the terms are still shown, with a note that they came with the order, and TERMS.txt is saved', r.out.includes('TERMS OF USE') && r.out.includes('came with your order') && rd(d, 'TERMS.txt').includes('TERMS OF USE'), r.out.slice(0, 700));
check('the intro tells that nothing has to be typed in this window', r.out.includes('nothing to type in this window'), r.out.slice(0, 500));
check('the log says the terms were shown (not "accepted")', rd(d, 'install-log.txt').includes('terms shown (version 1)'));
d = setup();
r = run(d, [], { FT_LANG: 'ru' });
check('Russian system: no request to press Enter either', r.code === 0 && !/Enter/.test(r.out.replace(/install-result\.txt/g, '')), r.out.slice(0, 600));
d = setup();
r = run(d, [], { FT_LOGIN_FAILS: '0' });
check('not signed in yet and NO input: the sign-in still starts by itself and the run finishes', r.code === 0 && r.out.includes('wrangler login') && r.out.includes('DONE!'), r.code + ' ' + r.out.slice(-250));
d = setup();
r = run(d, [], { FT_LOGIN_FAILS: '1' });
check('after an expired sign-in window the repeat starts by itself: no input at all and the run still finishes', r.code === 0 && r.out.includes('window expired') && r.out.includes('DONE!') && !/Press Enter/.test(r.out), r.code + ' ' + r.out.slice(-300));
d = setup();
r = run(d, [], { FT_LOGIN_FAILS: '99' });
check('by default the installer opens the sign-in window up to 10 times (about 20 minutes) before giving up, with no input', r.code === 1 && (r.out.match(/> npx --yes wrangler login/g) || []).length === 10 && r.out.includes('all the attempts') && !/Press Enter/.test(r.out), (r.out.match(/> npx --yes wrangler login/g) || []).length + ' ' + r.out.slice(-200));
d = setup();
r = run(d, [], { FT_LOGIN_FAILS: '5' });
check('a person who needs about 12 minutes (6 windows) is still served without any key press', r.code === 0 && (r.out.match(/> npx --yes wrangler login/g) || []).length === 6 && r.out.includes('DONE!'), r.out.slice(-300));
d = setup();
r = run(d, ['', ''], { FT_CONFIRM: '1', FT_LOGIN_FAILS: '1' });   // the terms Enter is added by run(); then one Enter for the first window and one before the repeat
check('FT_CONFIRM=1: the old pauses return, including the Enter before a repeat', r.code === 0 && r.out.includes('Press Enter to try signing in again') && r.out.includes('DONE!'), r.out.slice(-300));
d = setup();
r = run(d, [], { FT_CONFIRM: '1' });
check('FT_CONFIRM=1 brings the terms question back (here answered by the Enter typed for it)', r.code === 0 && r.out.includes('Press Enter if you accept'), r.code + ' ' + r.out.slice(-200));
check('FT_CONFIRM=1: the result file says the terms were accepted', rd(d, 'install-result.txt').includes('Terms: accepted (version 1)'));
d = setup();
r = run(d, [''], { FT_CONFIRM: '1', FT_LOGIN_FAILS: '0' });
check('FT_CONFIRM=1: the sign-in question comes back too', r.code === 0 && r.out.includes('Press Enter when you are ready') && r.out.includes('DONE!'), r.out.slice(-300));

console.log(failed ? ('\n' + failed + ' check(s) FAILED') : '\nall checks passed');
process.exit(failed ? 1 : 0);
