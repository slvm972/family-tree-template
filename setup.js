// setup.js - one-time installer of the family tree: node setup.js
// What it does, step by step: asks for two passwords, signs in to Cloudflare, creates the storages,
// publishes the Worker (the "server" of the tree) and the site, and prints the link to the finished tree.
// The family name, e-mail and other details are NOT asked here: the administrator fills them in
// inside the tree itself (tab "Settings"), on the first start.
// Messages are in the language of the operating system (Russian, otherwise English). FT_LANG=ru|en overrides it.
// FT_DRY=1 runs the whole flow without calling Cloudflare (used by test-data/setup-test.js).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execSync } = require('child_process');

const DRY = process.env.FT_DRY === '1';
const ROOT = __dirname;

function detectLang() {
  let l = (process.env.FT_LANG || '').toLowerCase();
  if (!l) { try { l = (Intl.DateTimeFormat().resolvedOptions().locale || '').toLowerCase(); } catch (e) { l = ''; } }
  // The Windows console cannot show right-to-left text correctly, so Hebrew systems get English here.
  if (l.startsWith('ru') || l.startsWith('uk')) return 'ru';
  return 'en';
}
const LANG = detectLang();

const M = {
  ru: {
    title: '\u{1F333} Установка вашего семейного дерева',
    intro: [
      'Сейчас мы по шагам установим ваше семейное дерево. Это займёт 5-10 минут.',
      'Ничего сложного делать не нужно: отвечайте на вопросы и нажимайте Enter.',
      'Не закрывайте это окно, пока не увидите слово «ГОТОВО».',
      '',
      'Что будет: 1) два пароля, 2) вход в Cloudflare, 3) хранилища, 4) сервер дерева, 5) сам сайт.'
    ],
    terms_title: 'УСЛОВИЯ ИСПОЛЬЗОВАНИЯ',
    terms: [
      '1. Вы получаете право установить ОДНО семейное дерево для личного семейного использования.',
      '2. Нельзя перепродавать, передавать другим лицам и публиковать установочный файл и исходный код.',
      '3. Данные, которые вы вносите, принадлежат вам и хранятся в вашем аккаунте Cloudflare. Мы к ним доступа не имеем. Установщик не отправляет нам ни пароли, ни данные.',
      '4. Дерево предоставляется «как есть». Платная поддержка (обновления и помощь) по желанию: если её не продлевать, дерево продолжает работать.',
      '5. Как владелец аккаунта Cloudflare вы также принимаете условия самого Cloudflare.',
      '6. Вопросы: slvm97238@gmail.com'
    ],
    terms_prompt: 'Нажмите Enter, если принимаете эти условия и хотите продолжить. Если не согласны, просто закройте это окно.',
    order_line: 'Номер заказа: ',
    already: 'Похоже, установка уже была выполнена в этой папке (пароли в настройках уже записаны). Повторять её не нужно. Если что-то не работает, напишите нам.',
    s1: 'ШАГ 1 из 5. Два пароля',
    s1_text: [
      'Пароль для родственников: по нему родные заходят в дерево и смотрят его. Придумайте такой, который легко сказать по телефону.',
      'Пароль администратора: только для вас. По нему вы меняете дерево и настройки.',
      'Пароли должны отличаться. Запишите их в надёжном месте: позже пароль можно заменить, но нельзя посмотреть.'
    ],
    q_guest: 'Пароль для родственников (не короче 8 знаков): ',
    q_admin: 'Пароль администратора (не короче 10 знаков): ',
    e_empty: 'Пароль не может быть пустым. Попробуйте ещё раз.',
    e_guest_short: 'Слишком короткий: для родственников нужно не меньше 8 знаков. Попробуйте ещё раз.',
    e_admin_short: 'Слишком короткий: для администратора нужно не меньше 10 знаков. Попробуйте ещё раз.',
    e_same: 'Пароль администратора должен отличаться от пароля для родственников. Попробуйте ещё раз.',
    e_weak: 'Слишком простой пароль. Придумайте другой.',
    pw_ok: 'Пароли приняты.',
    s2: 'ШАГ 2 из 5. Вход в Cloudflare',
    s2_text: [
      'Cloudflare - бесплатный сервис, на котором будет жить ваше дерево.',
      'Если у вас ещё нет аккаунта, создайте его сейчас: откройте cloudflare.com, нажмите Sign up, введите почту и пароль и подтвердите почту по письму.',
      'Когда аккаунт готов, вернитесь сюда и нажмите Enter. Откроется окно браузера: войдите в аккаунт и нажмите кнопку разрешения (Allow).',
      'На вход даётся 2 минуты, поэтому сначала создайте аккаунт, а потом нажимайте Enter. Если не успеете, ничего страшного: можно будет повторить.'
    ],
    q_enter: 'Нажмите Enter, когда будете готовы...',
    logged_in: 'Похоже, вы уже вошли в Cloudflare. Продолжаем.',
    login_ok: 'Вход в Cloudflare выполнен. Вкладку браузера «Authorization granted» можно закрыть.',
    login_fail: 'Вход в Cloudflare не завершился (на него даётся 2 минуты). Ничего страшного: попробуем ещё раз.',
    login_unsure: 'Не удалось проверить вход в Cloudflare. Продолжаем; если дальше появится ошибка, запустите установку ещё раз.',
    login_giveup: 'Не удалось войти в Cloudflare за три попытки. Проверьте, что вы можете войти на dash.cloudflare.com, и запустите установку ещё раз.',
    log_hint: 'Подробности записаны в файл install-log.txt (в папке установки). Если не получается, пришлите нам этот файл. Пароли в него не записываются.',
    s3: 'ШАГ 3 из 5. Хранилища',
    s3_text: 'Создаём два хранилища: для данных дерева и для фотографий.',
    kv_ok: 'Хранилище данных создано.',
    kv_reuse: 'Хранилище данных уже создано при прошлом запуске, используем его.',
    kv_fail: 'Не удалось создать хранилище данных. Причина: ',
    kv_fail2: 'Запустите установку ещё раз. Если повторится, напишите нам и пришлите этот текст.',
    r2_ok: 'Хранилище фотографий создано.',
    r2_reuse: 'Хранилище фотографий уже создано при прошлом запуске, используем его.',
    r2_skip: 'Хранилище фотографий создать не удалось (возможно, Cloudflare просит сначала включить эту услугу в аккаунте). Это не страшно: дерево будет работать, загрузку фотографий можно включить позже.',
    s4: 'ШАГ 4 из 5. Сервер дерева',
    s4_text: 'Публикуем «сервер»: он хранит данные и проверяет пароли.',
    conf: 'Записываем настройки...',
    conf_bad: 'Не удалось записать пароли в настройки. Ничего не опубликовано. Напишите нам.',
    worker_ok: 'Сервер опубликован: ',
    worker_fail: 'Не удалось опубликовать сервер. Причина: ',
    worker_fail2: 'Запустите установку ещё раз. Если повторится, напишите нам и пришлите этот текст.',
    worker_nourl: 'Сервер опубликован, но адрес не удалось определить автоматически. Напишите нам.',
    s5: 'ШАГ 5 из 5. Сайт дерева',
    s5_text: 'Публикуем сам сайт, который откроют ваши родные.',
    site_bad: 'Не удалось подготовить файлы сайта: ',
    site_fail: 'Не удалось опубликовать сайт. Причина: ',
    site_fail2: 'Сервер уже опубликован, повторите установку позже или напишите нам.',
    done: 'ГОТОВО! Ваше семейное дерево:',
    next: [
      'Что делать дальше:',
      '  1. Откройте ссылку выше в браузере.',
      '  2. Войдите по паролю администратора (тому, что вы придумали в шаге 1).',
      '  3. Дерево само предложит заполнить форму: название семьи и вашу почту. Это займёт минуту.',
      '  4. Отправьте родным ссылку и пароль для родственников.'
    ],
    saved_in: 'Ссылка сохранена в файле install-result.txt (пароли в него не записываются).',
    opening: 'Открываю ваше дерево в браузере. Если страница не открылась сразу, подождите минуту и обновите её (новый сайт иногда появляется с задержкой).',
  },
  en: {
    title: '\u{1F333} Installing your family tree',
    intro: [
      'We will now install your family tree step by step. It takes 5-10 minutes.',
      'Nothing difficult is needed: answer the questions and press Enter.',
      'Do not close this window until you see the word "DONE".',
      '',
      'What will happen: 1) two passwords, 2) sign in to Cloudflare, 3) storages, 4) the tree server, 5) the site itself.'
    ],
    terms_title: 'TERMS OF USE',
    terms: [
      '1. You receive the right to install ONE family tree for your own personal family use.',
      '2. You may not resell, pass to other people or publish the installation file and the source code.',
      '3. The data you enter belongs to you and is stored in your own Cloudflare account. We have no access to it. The installer does not send us your passwords or data.',
      '4. The tree is provided "as is". Paid support (updates and help) is optional: if you do not renew it, the tree keeps working.',
      '5. As the owner of the Cloudflare account you also accept the terms of Cloudflare itself.',
      '6. Questions: slvm97238@gmail.com'
    ],
    terms_prompt: 'Press Enter if you accept these terms and want to continue. If you do not agree, just close this window.',
    order_line: 'Order number: ',
    already: 'It looks like the installation was already done in this folder (the passwords are already in the settings). There is no need to repeat it. If something does not work, contact us.',
    s1: 'STEP 1 of 5. Two passwords',
    s1_text: [
      'Password for relatives: relatives use it to enter and view the tree. Choose one that is easy to say over the phone.',
      'Administrator password: for you only. You use it to change the tree and its settings.',
      'The two passwords must be different. Write them down in a safe place: a password can be replaced later, but never viewed.'
    ],
    q_guest: 'Password for relatives (at least 8 characters): ',
    q_admin: 'Administrator password (at least 10 characters): ',
    e_empty: 'The password cannot be empty. Try again.',
    e_guest_short: 'Too short: the password for relatives needs at least 8 characters. Try again.',
    e_admin_short: 'Too short: the administrator password needs at least 10 characters. Try again.',
    e_same: 'The administrator password must differ from the password for relatives. Try again.',
    e_weak: 'This password is too simple. Choose another one.',
    pw_ok: 'Passwords accepted.',
    s2: 'STEP 2 of 5. Sign in to Cloudflare',
    s2_text: [
      'Cloudflare is a free service where your tree will live.',
      'If you do not have an account yet, create it now: open cloudflare.com, click Sign up, enter your e-mail and a password, and confirm the e-mail from the letter.',
      'When the account is ready, come back here and press Enter. A browser window will open: sign in and click the permission button (Allow).',
      'You get 2 minutes to sign in, so create the account first and press Enter afterwards. If you run out of time, no problem: you can try again.'
    ],
    q_enter: 'Press Enter when you are ready...',
    logged_in: 'It looks like you are already signed in to Cloudflare. Continuing.',
    login_ok: 'Signed in to Cloudflare. You can close the browser tab "Authorization granted".',
    login_fail: 'The sign-in to Cloudflare did not finish (you get 2 minutes for it). No problem: we will try again.',
    login_unsure: 'Could not check the Cloudflare sign-in. Continuing; if an error appears next, run the installation again.',
    login_giveup: 'Could not sign in to Cloudflare in three attempts. Check that you can sign in at dash.cloudflare.com, and run the installation again.',
    log_hint: 'Details are saved in the file install-log.txt (in the installation folder). If you cannot solve it, send us this file. Passwords are never written to it.',
    s3: 'STEP 3 of 5. Storages',
    s3_text: 'Creating two storages: one for the tree data and one for photos.',
    kv_ok: 'The data storage was created.',
    kv_reuse: 'The data storage was created earlier (in a previous run), using it.',
    kv_fail: 'Could not create the data storage. Reason: ',
    kv_fail2: 'Run the installation again. If it repeats, contact us and send this text.',
    r2_ok: 'The photo storage was created.',
    r2_reuse: 'The photo storage was created earlier (in a previous run), using it.',
    r2_skip: 'The photo storage could not be created (Cloudflare may ask you to enable this service in your account first). This is fine: the tree will work, and photo upload can be enabled later.',
    s4: 'STEP 4 of 5. The tree server',
    s4_text: 'Publishing the "server": it stores the data and checks the passwords.',
    conf: 'Saving the settings...',
    conf_bad: 'Could not write the passwords into the settings. Nothing was published. Contact us.',
    worker_ok: 'The server is published: ',
    worker_fail: 'Could not publish the server. Reason: ',
    worker_fail2: 'Run the installation again. If it repeats, contact us and send this text.',
    worker_nourl: 'The server is published, but its address could not be found automatically. Contact us.',
    s5: 'STEP 5 of 5. The tree site',
    s5_text: 'Publishing the site itself, which your relatives will open.',
    site_bad: 'Could not prepare the site files: ',
    site_fail: 'Could not publish the site. Reason: ',
    site_fail2: 'The server is already published; repeat the installation later or contact us.',
    done: 'DONE! Your family tree:',
    next: [
      'What to do next:',
      '  1. Open the link above in your browser.',
      '  2. Sign in with the administrator password (the one you chose in step 1).',
      '  3. The tree will offer a short form: the family name and your e-mail. It takes a minute.',
      '  4. Send your relatives the link and the password for relatives.'
    ],
    saved_in: 'The link is saved in the file install-result.txt (passwords are never written to it).',
    opening: 'Opening your tree in the browser. If the page does not open at once, wait a minute and refresh it (a new site sometimes appears with a delay).',
  }
};
const T = M[LANG];
const LOG_FILE = path.join(ROOT, 'install-log.txt');
// The log helps to find a problem afterwards. It never contains passwords (only the questions are logged, not the answers).
function log(s) { try { fs.appendFileSync(LOG_FILE, String(s) + '\r\n'); } catch (e) { /* the log is only a convenience */ } }
const say = s => { console.log(s); log(s); };
// What was already created in the Cloudflare account (ids only, no secrets), so a repeated run reuses it instead of failing on a name clash.
const STATE_FILE = path.join(ROOT, 'install-state.json');
function loadState() { try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) || {}; } catch (e) { return {}; } }
function saveState(o) { try { fs.writeFileSync(STATE_FILE, JSON.stringify(o)); } catch (e) { /* not critical */ } }
const sayAll = a => a.forEach(x => say(x));

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
// Typed lines are kept in a queue, so nothing is lost when several answers arrive at once (pasted text, tests).
const lineQueue = [];
let lineWaiter = null;
let inputClosed = false;
rl.on('line', l => { if (lineWaiter) { const w = lineWaiter; lineWaiter = null; w(l); } else lineQueue.push(l); });
rl.on('close', () => { inputClosed = true; if (lineWaiter) { const w = lineWaiter; lineWaiter = null; w(null); } });
const ask = q => new Promise(res => {
  log('? ' + q.trim());
  rl.setPrompt(q);
  rl.prompt();
  const got = v => { if (v === null) { console.log(''); process.exit(1); } res(v); };   // input closed: stop instead of looping forever
  if (lineQueue.length) got(lineQueue.shift());
  else if (inputClosed) got(null);
  else lineWaiter = got;
});
const TERMS_VERSION = '1';
// order.txt is put into the package by the builder (one line "Order: <number>"); it lets a lost or leaked file be traced to an order
function readOrder() {
  try { const m = fs.readFileSync(path.join(ROOT, 'order.txt'), 'utf8').match(/^Order:\s*(\S+)/m); return m ? m[1] : null; } catch (e) { return null; }
}
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

function why(e) {
  const raw = String((e && (e.stderr || e.stdout)) || (e && e.message) || e || '').trim();
  const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  log('error details: ' + lines.slice(-15).join(' | ').replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>'));
  const shown = lines.filter(l => !/Logs were written|^\uD83E\uDEB5/.test(l));
  return shown.slice(-4).join(' | ') || 'unknown';
}
let dryLogins = 0;
function dryOut(cmd) {
  if (/wrangler whoami/.test(cmd)) { const need = process.env.FT_LOGIN_FAILS; if (need === undefined) return 'You are logged in with an OAuth Token'; return dryLogins > Number(need) ? 'You are logged in with an OAuth Token' : 'You are not authenticated. Please run `wrangler login`.'; }
  if (/kv namespace create/.test(cmd)) { if (process.env.FT_FAIL_KV === '1') throw new Error('simulated KV failure'); return 'id = "0123456789abcdef0123456789abcdef"'; }
  if (/r2 bucket create/.test(cmd)) { if (process.env.FT_FAIL_R2 === '1') throw new Error('simulated R2 failure'); return ''; }
  if (/pages project create/.test(cmd)) return '';
  if (/pages deploy/.test(cmd)) { if (process.env.FT_FAIL_PAGES === '1') throw new Error('simulated Pages failure'); return 'Deployment complete! Take a peek over at https://a1b2c3d4.' + (cmd.match(/--project-name (\S+)/) || [])[1] + '.pages.dev'; }
  if (/wrangler deploy/.test(cmd)) { if (process.env.FT_FAIL_WORKER === '1') throw new Error('simulated Worker failure'); return 'Deployed my-family-tree\n  https://my-family-tree.test-account.workers.dev'; }
  return '';
}
function runStream(cmd) {
  say('   > ' + cmd);
  if (DRY) { if (/wrangler login/.test(cmd)) dryLogins++; return ''; }
  return execSync(cmd, { cwd: ROOT, encoding: 'utf8', stdio: 'inherit' });
}
function runCapture(cmd) {
  if (DRY) { try { fs.appendFileSync(P('dry-commands.log'), cmd + '\n'); } catch (e) {} return dryOut(cmd); }
  return execSync(cmd, { cwd: ROOT, encoding: 'utf8', stdio: ['inherit', 'pipe', 'pipe'] });
}
const P = f => path.join(ROOT, f);
// Opens the finished tree in the default browser (the address is built by this installer: only safe characters).
function openBrowser(url) {
  if (DRY) { try { fs.appendFileSync(P('dry-commands.log'), 'OPEN ' + url + '\n'); } catch (e) {} return; }
  try {
    if (process.platform === 'win32') execSync('start "" "' + url + '"', { shell: 'cmd.exe', stdio: 'ignore' });
    else if (process.platform === 'darwin') execSync('open "' + url + '"', { stdio: 'ignore' });
    else execSync('xdg-open "' + url + '"', { stdio: 'ignore' });
  } catch (e) { log('could not open the browser: ' + why(e)); }
}
const WEAK = ['12345678', '123456789', '1234567890', 'password', 'qwertyui', '11111111', 'qwertyuiop', 'password1'];

function die() { say(T.log_hint); rl.close(); process.exit(1); }

function whoami() {
  let out = '';
  try { out = runCapture('npx --yes wrangler whoami'); }
  catch (e) { out = String((e && e.stdout) || '') + String((e && e.stderr) || '') + String((e && e.message) || ''); }
  log('whoami: ' + String(out).replace(/\s+/g, ' ').replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>').slice(0, 300));
  if (/not authenticated/i.test(out)) return false;
  if (/you are logged in|associated with the email|account name/i.test(out)) return true;
  return null;
}
// Signing in is the step that most often fails for a newcomer (wrangler waits only 2 minutes for the browser), so it can be repeated.
async function ensureLogin() {
  if (whoami() === true) { say(T.logged_in); return; }
  for (let attempt = 1; attempt <= 3; attempt++) {
    await ask('   ' + T.q_enter);
    try { runStream('npx --yes wrangler login'); } catch (e) { log('login error: ' + why(e)); }
    const st = whoami();
    if (st === true) { say(T.login_ok); return; }
    if (st === null) { say(T.login_unsure); return; }
    if (attempt < 3) say(T.login_fail);
  }
  say(T.login_giveup);
  die();
}

async function askPassword(q, minLen, shortMsg, other) {
  for (;;) {
    const v = await ask(q);
    if (!v) { say(T.e_empty); continue; }
    if (v.length < minLen) { say(shortMsg); continue; }
    if (WEAK.includes(v.toLowerCase())) { say(T.e_weak); continue; }
    if (other !== undefined && v === other) { say(T.e_same); continue; }
    return v;
  }
}

(async () => {
  say('');
  say(T.title);
  say('');
  sayAll(T.intro);

  const tomlPath = P('wrangler.toml');
  const origPath = P('wrangler.toml.original');   // pristine copy: lets a failed run be repeated from the start
  let toml = fs.readFileSync(tomlPath, 'utf8');
  const fresh = toml.includes('PLACEHOLDER_GUEST_HASH') && toml.includes('PLACEHOLDER_ADMIN_HASH');
  if (fresh) {
    if (!fs.existsSync(origPath)) fs.writeFileSync(origPath, toml);
  } else if (!fs.existsSync(P('install-result.txt')) && fs.existsSync(origPath)) {
    toml = fs.readFileSync(origPath, 'utf8');       // an earlier run stopped half-way: start again from the pristine file
  } else {
    say(''); say(T.already); rl.close(); return;
  }

  // ---- terms of use (must be accepted before anything is done) ----
  const order = readOrder();
  if (order) { say(''); say(T.order_line + order); }
  say(''); say(T.terms_title); sayAll(T.terms); say('');
  await ask('   ' + T.terms_prompt);
  try { fs.writeFileSync(P('TERMS.txt'), [T.terms_title].concat(T.terms).join('\r\n') + '\r\n'); } catch (e) { /* the copy is a convenience */ }
  log('terms accepted (version ' + TERMS_VERSION + ')');

  // ---- step 1: passwords ----
  say(''); say(T.s1); sayAll(T.s1_text); say('');
  const guest = await askPassword(T.q_guest, 8, T.e_guest_short);
  const admin = await askPassword(T.q_admin, 10, T.e_admin_short, guest);
  const gHash = sha256(guest);
  const aHash = sha256(admin);
  say(T.pw_ok);

  // ---- step 2: Cloudflare sign-in ----
  say(''); say(T.s2); sayAll(T.s2_text); say('');
  await ensureLogin();

  // ---- step 3: storages ----
  say(''); say(T.s3); say(T.s3_text);
  const state = loadState();
  let kvId = state.kvId || null;
  if (kvId) {
    say(T.kv_reuse);
  } else {
    try {
      // a unique title: a namespace with the same title may already exist in the account (an earlier attempt, another project)
      const title = 'family_tree_' + crypto.randomBytes(3).toString('hex');
      const out = runCapture('npx --yes wrangler kv namespace create ' + title);
      const m = out.match(/id\s*=\s*"([a-f0-9]+)"/i) || out.match(/"id":\s*"([a-f0-9]+)"/i) || out.match(/\b([a-f0-9]{32})\b/i);
      if (!m) throw new Error('namespace id not found in the wrangler output');
      kvId = m[1];
      state.kvId = kvId; saveState(state);
      say(T.kv_ok);
    } catch (e) {
      say(T.kv_fail + why(e)); say(T.kv_fail2); die();
    }
  }
  let bucket = state.bucket || null;
  if (bucket) {
    say(T.r2_reuse);
  } else {
    try {
      bucket = 'family-tree-photos-' + Date.now().toString(36);
      runCapture('npx --yes wrangler r2 bucket create ' + bucket);
      state.bucket = bucket; saveState(state);
      say(T.r2_ok);
    } catch (e) {
      bucket = null;
      say(T.r2_skip);
    }
  }

  // ---- settings file ----
  say(''); say(T.s4); say(T.s4_text); say(T.conf);
  toml = toml.replace('PLACEHOLDER_GUEST_HASH', gHash).replace('PLACEHOLDER_ADMIN_HASH', aHash).replace('placeholder-kv-id', kvId);
  if (bucket) toml = toml.replace('placeholder-photos-bucket-name', bucket);
  else toml = toml.replace(/\r?\n?\[\[r2_buckets\]\][\s\S]*?(?=\r?\n\[|$)/, '');   // no photo storage: leave its block out, or the publish would fail
  if (toml.includes('PLACEHOLDER_GUEST_HASH') || toml.includes('PLACEHOLDER_ADMIN_HASH') || toml.includes('placeholder-kv-id')) {
    say(T.conf_bad); die();
  }
  fs.writeFileSync(tomlPath, toml);

  // ---- step 4: Worker ----
  let workerUrl = null;
  try {
    const out = runCapture('npx --yes wrangler deploy');
    const m = out.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/i);
    if (m) workerUrl = m[0];
  } catch (e) {
    say(T.worker_fail + why(e)); say(T.worker_fail2); die();
  }
  if (!workerUrl) { say(T.worker_nourl); die(); }
  say(T.worker_ok + workerUrl);

  // ---- step 5: the site (only public files go into the "site" folder) ----
  say(''); say(T.s5); say(T.s5_text);
  const siteDir = P('site');
  try {
    fs.rmSync(siteDir, { recursive: true, force: true });
    fs.mkdirSync(siteDir, { recursive: true });
    let html = fs.readFileSync(P('index.html'), 'utf8');
    const srcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/gi)].map(m => m[1]).filter(s => !/^(https?:)?\/\//i.test(s));
    for (const s of srcs) {
      const from = P(s);
      if (!fs.existsSync(from)) throw new Error('file ' + s + ' is missing');
      fs.copyFileSync(from, path.join(siteDir, path.basename(s)));
    }
    const before = html;
    html = html.replace(/workerUrl:\s*'https?:\/\/[^']*'/, "workerUrl:    '" + workerUrl + "'");
    if (html === before) throw new Error('workerUrl line not found in index.html');
    fs.writeFileSync(path.join(siteDir, 'index.html'), html);
  } catch (e) {
    say(T.site_bad + why(e)); die();
  }
  const projectName = 'family-tree-' + crypto.randomBytes(3).toString('hex');
  let siteUrl = null;
  try {
    try { runCapture('npx --yes wrangler pages project create ' + projectName + ' --production-branch main'); } catch (e) { /* may already exist: deploy below will tell */ }
    const out = runCapture('npx --yes wrangler pages deploy site --project-name ' + projectName + ' --branch main');
    const urls = out.match(/https:\/\/[a-z0-9.-]+\.pages\.dev/gi) || [];
    siteUrl = urls.length ? urls[urls.length - 1] : ('https://' + projectName + '.pages.dev');
    siteUrl = siteUrl.replace(/^https:\/\/[a-f0-9]{8}\./i, 'https://');
  } catch (e) {
    say(T.site_fail + why(e)); say(T.site_fail2); die();
  }

  // ---- result ----
  fs.writeFileSync(P('install-result.txt'), 'Site: ' + siteUrl + '\r\nServer: ' + workerUrl + '\r\nDate: ' + new Date().toISOString() + '\r\n' + (order ? 'Order: ' + order + '\r\n' : '') + 'Terms: accepted (version ' + TERMS_VERSION + ')\r\n');
  say(''); say(T.done); say('   ' + siteUrl); say('');
  sayAll(T.next); say(''); say(T.saved_in); say('');
  say(T.opening);
  openBrowser(siteUrl);
  rl.close();
})();
