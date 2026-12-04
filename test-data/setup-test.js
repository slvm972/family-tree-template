// test-data/setup-test.js - checks of the installer flow (setup.js) without touching Cloudflare (FT_DRY=1)
// Run: node test-data/setup-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const TOML = [
  'name = "my-family-tree"', 'main = "src/index.js"', 'compatibility_date = "2024-01-01"', '',
  '[[kv_namespaces]]', 'binding = "TREE_KV"', 'id = "placeholder-kv-id"', '',
  '[vars]', 'GUEST_PASSWORD_HASH = "PLACEHOLDER_GUEST_HASH"', 'ADMIN_PASSWORD_HASH = "PLACEHOLDER_ADMIN_HASH"',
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
  // the first typed line is the Enter that accepts the terms of use (unless raw input is requested)
  const input = (raw ? lines : [''].concat(lines)).join('\n') + '\n';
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
const GOOD = ['short', 'guest-pass-12', 'guest-pass-12', 'admin-pass-123456', ''];   // too short, ok, same as guest, ok, Enter

// 1. happy path
let d = setup();
let r = run(d, GOOD);
check('happy path: exit code 0', r.code === 0, r.code + ' ' + r.out.slice(-300));
check('a short password is refused and asked again', r.out.includes('Too short'));
check('the same password for both is refused', r.out.includes('must differ'));
const toml = fs.readFileSync(path.join(d, 'wrangler.toml'), 'utf8');
check('password hashes and the storage id are written to the settings file', !/PLACEHOLDER_(GUEST|ADMIN)_HASH|placeholder-kv-id|placeholder-photos/.test(toml) && toml.includes('0123456789abcdef0123456789abcdef'), toml);
check('the passwords themselves are never written to any file',
  !fs.readdirSync(d).filter(f => fs.statSync(path.join(d, f)).isFile()).some(f => /guest-pass-12|admin-pass-123456/.test(fs.readFileSync(path.join(d, f), 'utf8'))));
const siteFiles = fs.existsSync(path.join(d, 'site')) ? fs.readdirSync(path.join(d, 'site')).sort() : [];
check('the site folder holds only the page and its own scripts', JSON.stringify(siteFiles) === JSON.stringify(['index.html', 'tree-a.js']), siteFiles.join(','));
const siteHtml = fs.existsSync(path.join(d, 'site', 'index.html')) ? fs.readFileSync(path.join(d, 'site', 'index.html'), 'utf8') : '';
check('the Worker address is written into the site copy of the page', siteHtml.includes("workerUrl:    'https://my-family-tree.test-account.workers.dev'"), siteHtml.slice(0, 200));
check('the source index.html is left untouched', fs.readFileSync(path.join(d, 'index.html'), 'utf8') === HTML);
const res = fs.existsSync(path.join(d, 'install-result.txt')) ? fs.readFileSync(path.join(d, 'install-result.txt'), 'utf8') : '';
check('the result file has the site link without the 8-character deployment prefix', /Site: https:\/\/family-tree-[0-9a-f]{6}\.pages\.dev/.test(res), res);
check('the final text tells what to do next', r.out.includes('DONE!') && r.out.includes('administrator password'));

// 2. Russian messages
d = setup();
r = run(d, GOOD, { FT_LANG: 'ru' });
check('Russian system: messages are in Russian', r.out.includes('ШАГ 1 из 5') && r.out.includes('ГОТОВО'), r.out.slice(0, 200));
d = setup();
r = run(d, GOOD, { FT_LANG: 'he' });
check('Hebrew system: the console falls back to English', r.out.includes('STEP 1 of 5'));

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
check('a finished installation is not repeated', r.code === 0 && r.out.includes('already done') && !r.out.includes('STEP 1 of 5'), r.out.slice(-200));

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
check('not signed in yet: asks for Enter, signs in, continues', r.code === 0 && r.out.includes('Signed in to Cloudflare.') && r.out.includes('wrangler login') && r.out.includes('DONE!'), r.out.slice(-250));
check('the instructions tell to create the account BEFORE pressing Enter and mention the 2 minutes', r.out.includes('create it now') && r.out.includes('2 minutes'));
const MORE = ['short', 'guest-pass-12', 'guest-pass-12', 'admin-pass-123456', '', '', ''];
d = setup();
r = run(d, MORE, { FT_LOGIN_FAILS: '2' });
check('a sign-in that fails twice is repeated and then succeeds', r.code === 0 && (r.out.match(/did not finish/g) || []).length === 2 && r.out.includes('Signed in to Cloudflare.') && r.out.includes('DONE!'), r.out.slice(-300));
d = setup();
r = run(d, MORE, { FT_LOGIN_FAILS: '9' });
check('a sign-in that never succeeds stops after three attempts and points to the log', r.code === 1 && r.out.includes('three attempts') && r.out.includes('install-log.txt'), r.out.slice(-300));
check('after a failed sign-in nothing was created or published and the settings file is untouched',
  !fs.existsSync(path.join(d, 'site')) && !fs.existsSync(path.join(d, 'install-result.txt')) && fs.readFileSync(path.join(d, 'wrangler.toml'), 'utf8').includes('PLACEHOLDER_GUEST_HASH'));

// 8. the log
d = setup();
r = run(d, GOOD);
const logTxt = fs.existsSync(path.join(d, 'install-log.txt')) ? fs.readFileSync(path.join(d, 'install-log.txt'), 'utf8') : '';
check('a log file is written', logTxt.includes('STEP 1 of 5') && logTxt.includes('DONE!'), logTxt.slice(0, 200));
check('the log never contains a password', !/guest-pass-12|admin-pass-123456/.test(logTxt));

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
check('the state file keeps only storage ids, no password', stTxt.includes('kvId') && !/guest-pass-12|admin-pass-123456/.test(stTxt), stTxt);

// 10. terms of use and the order number
d = setup();
r = run(d, GOOD);
check('the terms of use are shown before anything is asked', r.out.includes('TERMS OF USE') && r.out.indexOf('TERMS OF USE') < r.out.indexOf('STEP 1 of 5'), r.out.slice(0, 300));
check('the terms mention one tree, no resale, own data, support and the contact', ['ONE family tree', 'resell', 'belongs to you', 'Paid support', 'slvm97238@gmail.com'].every(x => r.out.includes(x)));
check('a copy of the accepted terms is saved as TERMS.txt', fs.existsSync(path.join(d, 'TERMS.txt')) && fs.readFileSync(path.join(d, 'TERMS.txt'), 'utf8').includes('TERMS OF USE'));
const res10 = fs.readFileSync(path.join(d, 'install-result.txt'), 'utf8');
check('the result file records that the terms were accepted', res10.includes('Terms: accepted (version 1)'), res10);
d = setup();
r = run(d, [], {}, true);
check('without accepting the terms nothing is done (exit 1)', r.code === 1 && !fs.existsSync(path.join(d, 'site')) && !fs.existsSync(path.join(d, 'install-state.json')) && fs.readFileSync(path.join(d, 'wrangler.toml'), 'utf8').includes('PLACEHOLDER_GUEST_HASH'), r.code + ' ' + r.out.slice(-200));
d = setup();
r = run(d, GOOD, { FT_LANG: 'ru' });
check('Russian system: the terms are in Russian', r.out.includes('УСЛОВИЯ ИСПОЛЬЗОВАНИЯ') && r.out.includes('ОДНО семейное дерево'), r.out.slice(0, 200));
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
check('at the end the finished site is opened in the browser', /^OPEN https:\/\/family-tree-[0-9a-f]{6}\.pages\.dev$/m.test(cmds11) && r.out.includes('Opening your tree'), cmds11.slice(-200));
check('the browser tab "Authorization granted" can be closed (the buyer is told)', (function () { const d2 = setup(); const r2 = run(d2, GOOD, { FT_LOGIN_FAILS: '0' }); return r2.out.includes('Authorization granted'); })());
d = setup();
r = run(d, GOOD, { FT_FAIL_PAGES: '1' });
const cmdsFail = fs.existsSync(path.join(d, 'dry-commands.log')) ? fs.readFileSync(path.join(d, 'dry-commands.log'), 'utf8') : '';
check('if publishing fails, nothing is opened', r.code === 1 && !/^OPEN /m.test(cmdsFail));

console.log(failed ? ('\n' + failed + ' check(s) FAILED') : '\nall checks passed');
process.exit(failed ? 1 : 0);
