// test-data/setup-page-test.js - the first-run screen (tree-setup.js) and its contract with the Worker, the installer and index.html.
// Run: node test-data/setup-page-test.js   (no network, no browser: pure logic and text checks)
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
// line endings are normalised: the repository files may be CRLF on Windows
const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log('PASS ' + name);
  else { failed++; console.log('FAIL ' + name + (extra ? ' (' + String(extra).slice(0, 220) + ')' : '')); }
}

const TS = require(path.join(ROOT, 'tree-setup.js'));
const src = rd('tree-setup.js');
const worker = rd('src/index.js');
const installer = rd('setup.js');
const html = rd('index.html');

// ---- texts: the same keys in the three languages, all filled, in the right script ----
const keys = l => Object.keys(TS.TEXT[l]).sort();
check('the three languages have exactly the same text keys', JSON.stringify(keys('ru')) === JSON.stringify(keys('en')) && JSON.stringify(keys('ru')) === JSON.stringify(keys('he')));
check('no text is empty', ['ru', 'en', 'he'].every(l => Object.values(TS.TEXT[l]).every(v => typeof v === 'string' && v.trim().length > 0)));
check('Russian texts contain Cyrillic, Hebrew texts contain Hebrew, English texts contain neither',
  /[\u0400-\u04FF]/.test(TS.TEXT.ru.title + TS.TEXT.ru.admin_p) && /[\u0590-\u05FF]/.test(TS.TEXT.he.title + TS.TEXT.he.admin_p) && !/[\u0400-\u04FF\u0590-\u05FF]/.test(Object.values(TS.TEXT.en).join(' ')));
check('every language explains both passwords (administrator and relatives)', ['ru', 'en', 'he'].every(l => TS.TEXT[l].admin_p.length > 60 && TS.TEXT[l].guest_p.length > 60));
check('the pending screen tells where the first-open link is (install-result.txt)', ['ru', 'en', 'he'].every(l => TS.TEXT[l].pending_p1.includes('install-result.txt')));

// ---- the key in the link ----
const K = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718';
check('a key of 48 hex characters is read from #setup=', TS.parseKey('#setup=' + K) === K);
check('a key of the wrong length or alphabet is refused', TS.parseKey('#setup=' + K.slice(1)) === null && TS.parseKey('#setup=' + K + '0') === null && TS.parseKey('#setup=' + K.toUpperCase()) === null && TS.parseKey('#setup=zz' + K.slice(2)) === null);
check('other fragments and an empty one give no key', TS.parseKey('') === null && TS.parseKey('#' + K) === null && TS.parseKey('#setup=' + K + '&x=1') === null && TS.parseKey(undefined) === null);

// ---- the live rules ----
const ok = TS.check('Admin-pass-123456', 'Admin-pass-123456', 'guest-pass-12');
check('good passwords pass every rule', ok.ok === true && ok.adminLen && ok.guestLen && ok.diff && ok.repeat && ok.simple);
check('the administrator password needs 10 characters', TS.check('abcdefghi', 'abcdefghi', 'guest-pass-12').adminLen === false && TS.check('abcdefghij', 'abcdefghij', 'guest-pass-12').adminLen === true);
check('the relatives password needs 8 characters', TS.check('Admin-pass-123456', 'Admin-pass-123456', 'abcdefg').guestLen === false && TS.check('Admin-pass-123456', 'Admin-pass-123456', 'abcdefgh').guestLen === true);
check('equal passwords are refused', TS.check('same-password-1', 'same-password-1', 'same-password-1').diff === false);
check('a different repeat is refused', TS.check('Admin-pass-123456', 'Admin-pass-1234567', 'guest-pass-12').repeat === false);
check('simple passwords are refused, in any letter case', TS.check('Admin-pass-123456', 'Admin-pass-123456', 'PassWord').simple === false && TS.check('1234567890', '1234567890', 'guest-pass-12').simple === false);
check('empty fields pass nothing', TS.check('', '', '').ok === false);

// ---- the contract with the Worker (src/index.js): same password rules, every error code has a text ----
const weakDecl = (worker.match(/const SETUP_WEAK = \[[^\]]*\];/) || [''])[0];
const fnText = (worker.match(/function checkSetupPasswords\([\s\S]*?\n\}\n/) || [''])[0];
check('the Worker has checkSetupPasswords and SETUP_WEAK', weakDecl !== '' && fnText !== '');
let wfn = null;
try { wfn = new Function(weakDecl + '\n' + fnText + '\nreturn { f: checkSetupPasswords, weak: SETUP_WEAK };')(); } catch (e) { wfn = null; }
check('the page and the Worker use the same list of simple passwords', !!wfn && JSON.stringify(wfn.weak) === JSON.stringify(TS.WEAK), wfn && wfn.weak);
if (wfn) {
  const samples = [['Admin-pass-123456', 'guest-pass-12'], ['abcdefghi', 'guest-pass-12'], ['abcdefghij', 'abcdefg'], ['abcdefghij', 'abcdefgh'], ['1234567890', 'guest-pass-12'],
    ['Admin-pass-123456', 'Password'], ['same-password-1', 'same-password-1'], ['QWERTYUIOP', 'guest-pass-12'], ['x'.repeat(10), 'y'.repeat(8)], ['', 'guest-pass-12'], ['Admin-pass-123456', '']];
  const same = samples.every(s => (wfn.f(s[0], s[1]) === null) === TS.check(s[0], s[0], s[1]).ok);
  check('for sample passwords the page accepts exactly what the Worker accepts', same, JSON.stringify(samples.filter(s => (wfn.f(s[0], s[1]) === null) !== TS.check(s[0], s[0], s[1]).ok)));
}
const routeBlock = (worker.match(/if\(path === '\/api\/setup' && method === 'POST'\) \{[\s\S]*?\n    \}\n/) || [''])[0];
const codes = [...new Set([...(routeBlock + fnText).matchAll(/code: '([a-z_]+)'/g)].map(m => m[1]))];
check('the Worker reports error codes (found: ' + codes.join(', ') + ')', codes.length >= 8, codes.join(','));
check('every error code of the Worker has a text in every language', codes.every(c => ['ru', 'en', 'he'].every(l => !!TS.TEXT[l]['e_' + c])), codes.filter(c => !TS.TEXT.ru['e_' + c]).join(','));
check('errorKey maps codes to texts, 429 to "too many attempts", the rest to a generic text', TS.errorKey(403, { code: 'bad_token' }) === 'e_bad_token' && TS.errorKey(429, null) === 'e_rate' && TS.errorKey(500, null) === 'e_generic' && TS.errorKey(400, { code: 'nope' }) === 'e_generic');
check('the Worker routes the page calls exist', worker.includes("path === '/api/setup-status'") && worker.includes("path === '/api/setup' && method === 'POST'"));

// ---- the contract with the installer (setup.js) ----
check('the installer makes a 24-byte key (48 hex characters) and puts it after #setup=', /randomBytes\(24\)\.toString\('hex'\)/.test(installer) && installer.includes("'/#setup=' + setupToken"));
check('the page sends the key, the two passwords and nothing in the address', /fetch\(base \+ '\/api\/setup', \{\s*method: 'POST'/.test(src) && /token: key, adminPassword: admin, guestPassword: guest/.test(src));

// ---- the screen never logs or leaks ----
check('the page code has no console output (nothing secret can be printed)', !/console\./.test(src));
check('the key and passwords are never put into the address (no query string building)', !/\?setup=|[?&]token=|[?&]password=/.test(src));
check('the key is removed from the address bar and forgotten after success', /history\.replaceState/.test(src) && /removeItem\(STORE_KEY\)/.test(src));
check('the passwords are not stored anywhere but as the session password after success', (src.match(/sessionStorage\.setItem\(/g) || []).length === 3 && /setItem\('tree_pwd', adminPassword\)/.test(src) && !/localStorage/.test(src));

// ---- index.html: the module is included and called first in loadTree ----
const tagCount = (html.match(/<script src="tree-setup\.js"><\/script>/g) || []).length;
check('index.html includes tree-setup.js exactly once', tagCount === 1, tagCount);
const tagPos = html.indexOf('<script src="tree-setup.js"></script>');
const fnPos = html.indexOf('async function loadTree()');
check('the module is loaded before the script that defines loadTree()', tagPos > 0 && fnPos > tagPos, tagPos + ' / ' + fnPos);
const afterFn = fnPos > 0 ? html.slice(fnPos, fnPos + 600) : '';
check('loadTree() asks TreeSetup first and stops when the setup screen takes over', /async function loadTree\(\) \{\s*\r?\n\s*\/\/[^\r\n]*\r?\n\s*if \(typeof TreeSetup !== 'undefined' && await TreeSetup\.run\(\)\) return;/.test(afterFn), afterFn.slice(0, 260));
check('the call is guarded, so a page without the module still works', /typeof TreeSetup !== 'undefined'/.test(afterFn));

// ---- the page's own globals: index.html declares "const history = []" (the navigation stack), which hides the browser's history ----
check('index.html declares its own global "history" (so a bare "history." in the module would silently fail)', /^const history\s*=\s*\[\]/m.test(html));
const srcNoComments = src.replace(/\/\/[^\n]*/g, '');
check('the module uses window.history (never the bare name, which the page shadows) to remove the key from the address bar', /window\.history\.replaceState/.test(srcNoComments) && !/(^|[^.\w$])history\./m.test(srcNoComments));

console.log(failed ? ('\n' + failed + ' check(s) FAILED') : '\nall checks passed');
process.exit(failed ? 1 : 0);
