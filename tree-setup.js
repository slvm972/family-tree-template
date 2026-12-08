// tree-setup.js - the first-run screen: the owner chooses the two passwords in the browser.
//
// How it fits together (see also setup.js and the Worker routes /api/setup-status and /api/setup):
//  - the installer publishes the site WITHOUT passwords and opens it on  https://<site>/#setup=<one-time key>
//  - loadTree() (index.html) calls TreeSetup.run() first. It asks the Worker whether the setup is still needed:
//      * needed + the key is in the link  -> this screen (two passwords, with explanations);
//      * needed + no key (a plain address) -> a short "setup is not finished" screen: nobody can log in yet;
//      * not needed                        -> nothing happens, the normal login wall follows.
//  - the key is read from the address bar, remembered for this tab only (so a page reload does not lose it)
//    and removed from the address bar at once. After a successful setup it is forgotten.
//  - the texts are kept here (ru / en / he) and not in tree-i18n.js: this screen exists before any tree data does.
//  - the password rules are the same as in the Worker (checkSetupPasswords); the Worker is the one that really enforces them.
var TreeSetup = (function () {
  'use strict';

  var KEY_RE = /^#setup=([0-9a-f]{48})$/;
  var STORE_KEY = 'tree_setup_key';
  // the same list as SETUP_WEAK in src/index.js (test-data/setup-page-test.js compares them)
  var WEAK = ['12345678', '123456789', '1234567890', 'password', 'qwertyui', '11111111', 'qwertyuiop', 'password1'];
  var MIN_ADMIN = 10, MIN_GUEST = 8, MAX_LEN = 200;

  var TEXT = {
    ru: {
      title: 'Добро пожаловать!',
      sub: 'Осталось придумать два пароля. Это делается один раз.',
      admin_h: 'Пароль администратора',
      admin_p: 'Только для вас. С ним вы меняете дерево и настройки, загружаете и скачиваете данные и восстанавливаете копии. Никому его не сообщайте.',
      admin_ph: 'Придумайте пароль',
      admin2_ph: 'Повторите пароль',
      guest_h: 'Пароль для родственников',
      guest_p: 'Его вы дадите семье. С ним родные смотрят дерево и могут предложить поправки, но ничего не могут изменить или удалить. Придумайте такой, который легко сказать по телефону. Позже его можно заменить в «Настройках».',
      guest_ph: 'Придумайте пароль',
      show: 'Показать пароли',
      rules_h: 'Что нужно:',
      r_admin_len: 'пароль администратора: не короче 10 знаков',
      r_guest_len: 'пароль для родственников: не короче 8 знаков',
      r_diff: 'эти два пароля разные',
      r_repeat: 'пароль администратора введён одинаково дважды',
      r_simple: 'пароли не из списка самых простых («12345678», «password» и т. п.)',
      note: 'Пароль можно заменить, но нельзя посмотреть: на вашем сервере хранится не сам пароль, а его необратимый «отпечаток». Запишите пароль администратора в надёжном месте.',
      submit: 'Сохранить пароли и открыть дерево',
      saving: 'Сохраняю...',
      done: 'Пароли сохранены. Добро пожаловать!',
      e_bad_token: 'Ключ в ссылке не подошёл. Откройте ссылку для первого входа из файла install-result.txt заново и целиком (вместе с частью после знака #).',
      e_already_done: 'Пароли уже выбраны. Войдите с вашим паролем.',
      e_need_both: 'Нужно ввести оба пароля.',
      e_too_long: 'Пароль слишком длинный.',
      e_guest_short: 'Пароль для родственников слишком короткий: нужно не меньше 8 знаков.',
      e_admin_short: 'Пароль администратора слишком короткий: нужно не меньше 10 знаков.',
      e_guest_weak: 'Пароль для родственников слишком простой. Придумайте другой.',
      e_admin_weak: 'Пароль администратора слишком простой. Придумайте другой.',
      e_same: 'Пароли должны быть разными.',
      e_bad_request: 'Не удалось отправить пароли. Обновите страницу и попробуйте ещё раз.',
      e_rate: 'Слишком много неверных попыток. Подождите 15 минут и попробуйте снова.',
      e_network: 'Не удалось связаться с сервером. Проверьте интернет и попробуйте ещё раз.',
      e_generic: 'Не удалось сохранить пароли. Попробуйте ещё раз.',
      pending_h: 'Установка ещё не завершена',
      pending_p1: 'Чтобы выбрать пароли, откройте «ссылку для первого входа» из файла install-result.txt (он лежит в папке установки, на компьютере, где вы запускали установщик). Она выглядит как адрес этого сайта с «#setup=…» на конце.',
      pending_p2: 'Пока пароли не выбраны, войти в дерево нельзя.'
    },
    en: {
      title: 'Welcome!',
      sub: 'Just two passwords to choose. You only do this once.',
      admin_h: 'Administrator password',
      admin_p: 'For you only. With it you change the tree and its settings, upload and download data and restore backups. Do not tell it to anyone.',
      admin_ph: 'Choose a password',
      admin2_ph: 'Repeat the password',
      guest_h: 'Password for relatives',
      guest_p: 'You give this one to your family. With it relatives view the tree and can suggest corrections, but cannot change or delete anything. Choose one that is easy to say over the phone. You can replace it later in "Settings".',
      guest_ph: 'Choose a password',
      show: 'Show passwords',
      rules_h: 'What is needed:',
      r_admin_len: 'administrator password: at least 10 characters',
      r_guest_len: 'password for relatives: at least 8 characters',
      r_diff: 'the two passwords are different',
      r_repeat: 'the administrator password is typed the same twice',
      r_simple: 'neither password is among the simplest ones ("12345678", "password" and the like)',
      note: 'A password can be replaced but never viewed: your server keeps not the password itself but an irreversible "fingerprint" of it. Write the administrator password down in a safe place.',
      submit: 'Save the passwords and open the tree',
      saving: 'Saving...',
      done: 'Passwords saved. Welcome!',
      e_bad_token: 'The key in the link did not fit. Open the first-open link from the file install-result.txt again, the whole of it (including the part after the # sign).',
      e_already_done: 'The passwords are already chosen. Log in with your password.',
      e_need_both: 'Both passwords are required.',
      e_too_long: 'A password is too long.',
      e_guest_short: 'The password for relatives is too short: at least 8 characters are needed.',
      e_admin_short: 'The administrator password is too short: at least 10 characters are needed.',
      e_guest_weak: 'The password for relatives is too simple. Choose another one.',
      e_admin_weak: 'The administrator password is too simple. Choose another one.',
      e_same: 'The two passwords must be different.',
      e_bad_request: 'The passwords could not be sent. Refresh the page and try again.',
      e_rate: 'Too many wrong attempts. Wait 15 minutes and try again.',
      e_network: 'Could not reach the server. Check your internet connection and try again.',
      e_generic: 'The passwords could not be saved. Please try again.',
      pending_h: 'The setup is not finished yet',
      pending_p1: 'To choose the passwords, open the "first-open link" from the file install-result.txt (it is in the installation folder, on the computer where you ran the installer). It looks like the address of this site with "#setup=..." at the end.',
      pending_p2: 'Until the passwords are chosen, nobody can log in to the tree.'
    },
    he: {
      title: 'ברוכים הבאים!',
      sub: 'נשאר לבחור שתי סיסמאות. זה נעשה פעם אחת בלבד.',
      admin_h: 'סיסמת מנהל',
      admin_p: 'רק בשבילכם. בעזרתה אתם משנים את העץ ואת ההגדרות, מעלים ומורידים נתונים ומשחזרים גיבויים. אל תמסרו אותה לאיש.',
      admin_ph: 'בחרו סיסמה',
      admin2_ph: 'הקלידו שוב את הסיסמה',
      guest_h: 'סיסמה לבני המשפחה',
      guest_p: 'את הסיסמה הזו תתנו למשפחה. בעזרתה בני המשפחה צופים בעץ ויכולים להציע תיקונים, אבל לא יכולים לשנות או למחוק דבר. בחרו סיסמה שקל להגיד בטלפון. אפשר להחליף אותה אחר כך ב״הגדרות״.',
      guest_ph: 'בחרו סיסמה',
      show: 'הצגת הסיסמאות',
      rules_h: 'מה נדרש:',
      r_admin_len: 'סיסמת המנהל: לפחות 10 תווים',
      r_guest_len: 'סיסמת בני המשפחה: לפחות 8 תווים',
      r_diff: 'שתי הסיסמאות שונות זו מזו',
      r_repeat: 'סיסמת המנהל הוקלדה פעמיים באותו אופן',
      r_simple: 'אף סיסמה אינה מהפשוטות ביותר (״12345678״, ״password״ וכדומה)',
      note: 'אפשר להחליף סיסמה אבל אי אפשר לראות אותה: בשרת שלכם נשמרת לא הסיסמה עצמה אלא ״טביעת אצבע״ בלתי הפיכה שלה. רשמו את סיסמת המנהל במקום בטוח.',
      submit: 'שמירת הסיסמאות ופתיחת העץ',
      saving: 'שומר...',
      done: 'הסיסמאות נשמרו. ברוכים הבאים!',
      e_bad_token: 'המפתח שבקישור לא מתאים. פתחו שוב את קישור הכניסה הראשונה מהקובץ install-result.txt, כולו (כולל החלק שאחרי סימן #).',
      e_already_done: 'הסיסמאות כבר נבחרו. היכנסו עם הסיסמה שלכם.',
      e_need_both: 'יש להזין את שתי הסיסמאות.',
      e_too_long: 'הסיסמה ארוכה מדי.',
      e_guest_short: 'סיסמת בני המשפחה קצרה מדי: נדרשים לפחות 8 תווים.',
      e_admin_short: 'סיסמת המנהל קצרה מדי: נדרשים לפחות 10 תווים.',
      e_guest_weak: 'סיסמת בני המשפחה פשוטה מדי. בחרו סיסמה אחרת.',
      e_admin_weak: 'סיסמת המנהל פשוטה מדי. בחרו סיסמה אחרת.',
      e_same: 'שתי הסיסמאות חייבות להיות שונות.',
      e_bad_request: 'לא ניתן היה לשלוח את הסיסמאות. רעננו את הדף ונסו שוב.',
      e_rate: 'יותר מדי ניסיונות שגויים. המתינו 15 דקות ונסו שוב.',
      e_network: 'אין קשר עם השרת. בדקו את החיבור לאינטרנט ונסו שוב.',
      e_generic: 'לא ניתן היה לשמור את הסיסמאות. נסו שוב.',
      pending_h: 'ההתקנה עדיין לא הסתיימה',
      pending_p1: 'כדי לבחור את הסיסמאות, פתחו את ״קישור הכניסה הראשונה״ מהקובץ install-result.txt (הוא נמצא בתיקיית ההתקנה, במחשב שבו הפעלתם את תוכנית ההתקנה). הוא נראה ככתובת האתר הזה עם ״#setup=…״ בסופה.',
      pending_p2: 'כל עוד לא נבחרו סיסמאות, אי אפשר להיכנס לעץ.'
    }
  };

  // ---------- pure helpers (also used by test-data/setup-page-test.js) ----------
  function parseKey(hash) {
    var m = KEY_RE.exec(hash || '');
    return m ? m[1] : null;
  }

  function check(admin, admin2, guest) {
    admin = admin || ''; admin2 = admin2 || ''; guest = guest || '';
    var r = {
      adminLen: admin.length >= MIN_ADMIN,
      guestLen: guest.length >= MIN_GUEST,
      diff: !!admin && !!guest && admin !== guest,
      repeat: !!admin && admin === admin2,
      simple: !!admin && !!guest && WEAK.indexOf(admin.toLowerCase()) < 0 && WEAK.indexOf(guest.toLowerCase()) < 0
    };
    r.ok = r.adminLen && r.guestLen && r.diff && r.repeat && r.simple;
    return r;
  }

  // which text key explains a failed request (status + the JSON the Worker answered with)
  function errorKey(status, data) {
    if (status === 429) return 'e_rate';
    var code = data && data.code;
    if (code && TEXT.en['e_' + code]) return 'e_' + code;
    return 'e_generic';
  }

  // ---------- the screen ----------
  var lang = 'ru';
  var root = null;
  var busy = false;

  function t(k) { return (TEXT[lang] && TEXT[lang][k]) || TEXT.ru[k] || k; }

  function startLang() {
    var l = '';
    try { if (typeof currentLang !== 'undefined' && currentLang) l = String(currentLang); } catch (e) {}
    return TEXT[l] ? l : 'ru';
  }

  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    var k;
    if (attrs) for (k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, attrs[k]);
    (kids || []).forEach(function (c) { e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function tx(tag, key, attrs) {   // an element whose text comes from the dictionary
    var a = attrs || {};
    a['data-k'] = key;
    return el(tag, a);
  }

  var CSS = [
    '#ts-root{position:fixed;inset:0;z-index:20000;overflow:auto;background:#0f1a25;color:#dfe5ec;font-family:"Segoe UI",system-ui,-apple-system,sans-serif;-webkit-overflow-scrolling:touch}',
    '#ts-root *{box-sizing:border-box}',
    '#ts-root .ts-wrap{min-height:100%;display:flex;align-items:flex-start;justify-content:center;padding:24px 12px}',
    '#ts-root .ts-card{width:100%;max-width:540px;background:#1a2535;border-radius:12px;padding:24px 22px 26px;box-shadow:0 8px 32px rgba(0,0,0,.5)}',
    '#ts-root .ts-langs{display:flex;gap:6px;justify-content:flex-end;margin-bottom:6px}',
    '#ts-root .ts-lang{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.18);color:#b9c4d0;padding:3px 10px;border-radius:4px;cursor:pointer;font:inherit;font-size:.78rem}',
    '#ts-root .ts-lang.active{background:rgba(192,152,40,.45);border-color:#c09828;color:#f3e6b0}',
    '#ts-root .ts-tree{font-size:30px;text-align:center;line-height:1.2}',
    '#ts-root h1{margin:6px 0 4px;font-size:1.35rem;font-weight:600;text-align:center;color:#e8d890}',
    '#ts-root .ts-sub{margin:0 0 18px;text-align:center;color:#b9c4d0;font-size:.95rem}',
    '#ts-root .ts-sec{margin:0 0 16px;padding:14px 14px 14px;border:1px solid rgba(255,255,255,.1);border-radius:8px;background:rgba(0,0,0,.14)}',
    '#ts-root h2{margin:0 0 6px;font-size:1.02rem;font-weight:600;color:#e8d890}',
    '#ts-root .ts-sec p{margin:0 0 10px;font-size:.88rem;line-height:1.5;color:#c8d1db}',
    '#ts-root input[type=password],#ts-root input[type=text]{display:block;width:100%;margin:0 0 8px;padding:10px 12px;border-radius:8px;border:1px solid #3a4a5a;background:#0f1a25;color:#fff;font-size:15px;outline:none;direction:ltr;text-align:start}',
    '#ts-root input:focus{border-color:#c09828;box-shadow:0 0 0 2px rgba(192,152,40,.35)}',
    '#ts-root .ts-show{display:flex;align-items:center;gap:8px;margin:2px 0 14px;font-size:.88rem;color:#c8d1db;cursor:pointer}',
    '#ts-root .ts-rules{margin:0 0 14px;padding:0;list-style:none;font-size:.86rem;color:#b9c4d0}',
    '#ts-root .ts-rules h3{margin:0 0 6px;font-size:.86rem;font-weight:600;color:#c8d1db}',
    '#ts-root .ts-rules li{position:relative;margin:3px 0;padding-inline-start:22px;line-height:1.4}',
    '#ts-root .ts-rules li::before{content:"\\25CB";position:absolute;inset-inline-start:0;top:0;color:#6c7b8b}',
    '#ts-root .ts-rules li.ok{color:#c9e8c9}',
    '#ts-root .ts-rules li.ok::before{content:"\\2713";color:#5db85d;font-weight:700}',
    '#ts-root .ts-note{margin:0 0 14px;padding:10px 12px;border-radius:8px;background:rgba(192,152,40,.12);border:1px solid rgba(192,152,40,.35);font-size:.84rem;line-height:1.5;color:#e9dca6}',
    '#ts-root .ts-err{min-height:20px;margin:0 0 10px;color:#f87171;font-size:.88rem;line-height:1.4}',
    '#ts-root .ts-go{display:block;width:100%;padding:12px;border-radius:8px;border:none;background:#2a6496;color:#fff;font:inherit;font-size:15px;font-weight:600;cursor:pointer}',
    '#ts-root .ts-go:disabled{background:#33465a;color:#8b99a8;cursor:not-allowed}',
    '#ts-root .ts-go:focus-visible,#ts-root .ts-lang:focus-visible{outline:2px solid #c09828;outline-offset:2px}',
    '#ts-root .ts-pend p{margin:0 0 12px;font-size:.95rem;line-height:1.6;color:#c8d1db}',
    '@media (max-width:420px){#ts-root .ts-card{padding:18px 14px 20px}#ts-root .ts-wrap{padding:12px 8px}}'
  ].join('\n');

  function ensureStyle() {
    if (document.getElementById('ts-style')) return;
    var s = el('style', { id: 'ts-style' });
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function langBar() {
    var bar = el('div', { 'class': 'ts-langs' });
    [['ru', 'РУС'], ['en', 'ENG'], ['he', 'עב']].forEach(function (p) {
      var b = el('button', { type: 'button', 'class': 'ts-lang', 'data-lang': p[0] }, [p[1]]);
      b.addEventListener('click', function () { setLang(p[0]); });
      bar.appendChild(b);
    });
    return bar;
  }

  function refreshTexts() {
    if (!root) return;
    root.setAttribute('dir', lang === 'he' ? 'rtl' : 'ltr');
    root.setAttribute('lang', lang);
    var nodes = root.querySelectorAll('[data-k]');
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = t(nodes[i].getAttribute('data-k'));
    var phs = root.querySelectorAll('[data-ph]');
    for (var j = 0; j < phs.length; j++) phs[j].setAttribute('placeholder', t(phs[j].getAttribute('data-ph')));
    var btns = root.querySelectorAll('.ts-lang');
    for (var q = 0; q < btns.length; q++) btns[q].classList.toggle('active', btns[q].getAttribute('data-lang') === lang);
    var go = root.querySelector('.ts-go');
    if (go) go.textContent = t(busy ? 'saving' : 'submit');
    var err = root.querySelector('.ts-err');
    if (err && err.getAttribute('data-ek')) err.textContent = t(err.getAttribute('data-ek'));
  }

  function setLang(l) {
    if (!TEXT[l]) return;
    lang = l;
    // keep the rest of the page in the same language (the language buttons of the bottom bar do the work)
    try { var b = document.querySelector('.lbtn[data-lang="' + l + '"]'); if (b) b.click(); } catch (e) {}
    refreshTexts();
  }

  function mount(inner) {
    ensureStyle();
    removeScreen();
    root = el('div', { id: 'ts-root' }, [el('div', { 'class': 'ts-wrap' }, [el('div', { 'class': 'ts-card' }, [langBar()].concat(inner))])]);
    document.body.appendChild(root);
    refreshTexts();
  }

  function removeScreen() {
    if (root && root.parentNode) root.parentNode.removeChild(root);
    root = null;
  }

  function showError(key) {
    var err = root && root.querySelector('.ts-err');
    if (!err) return;
    err.setAttribute('data-ek', key || '');
    err.textContent = key ? t(key) : '';
  }

  function pwField(id, ph, auto) {
    return el('input', { id: id, type: 'password', 'data-ph': ph, autocomplete: auto || 'new-password', maxlength: String(MAX_LEN), spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off' });
  }

  function showSetup(base, key) {
    var a1 = pwField('ts-admin', 'admin_ph');
    var a2 = pwField('ts-admin2', 'admin2_ph');
    var g1 = pwField('ts-guest', 'guest_ph');
    var show = el('input', { type: 'checkbox', id: 'ts-show' });
    var rules = el('ul', { 'class': 'ts-rules' }, [
      tx('h3', 'rules_h'),
      tx('li', 'r_admin_len', { 'data-rule': 'adminLen' }),
      tx('li', 'r_guest_len', { 'data-rule': 'guestLen' }),
      tx('li', 'r_diff', { 'data-rule': 'diff' }),
      tx('li', 'r_repeat', { 'data-rule': 'repeat' }),
      tx('li', 'r_simple', { 'data-rule': 'simple' })
    ]);
    var go = el('button', { type: 'button', 'class': 'ts-go' });
    mount([
      el('div', { 'class': 'ts-tree', 'aria-hidden': 'true' }, ['\uD83C\uDF33']),
      tx('h1', 'title'),
      tx('p', 'sub', { 'class': 'ts-sub' }),
      el('div', { 'class': 'ts-sec' }, [tx('h2', 'admin_h'), tx('p', 'admin_p'), a1, a2]),
      el('div', { 'class': 'ts-sec' }, [tx('h2', 'guest_h'), tx('p', 'guest_p'), g1]),
      el('label', { 'class': 'ts-show', 'for': 'ts-show' }, [show, tx('span', 'show')]),
      rules,
      tx('div', 'note', { 'class': 'ts-note' }),
      el('div', { 'class': 'ts-err', role: 'alert', 'aria-live': 'polite' }),
      go
    ]);

    function refresh() {
      var c = check(a1.value, a2.value, g1.value);
      var items = rules.querySelectorAll('li');
      for (var i = 0; i < items.length; i++) items[i].classList.toggle('ok', !!c[items[i].getAttribute('data-rule')]);
      go.disabled = busy || !c.ok;
    }
    [a1, a2, g1].forEach(function (inp) {
      inp.addEventListener('input', function () { showError(''); refresh(); });
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') submit(); });
    });
    show.addEventListener('change', function () {
      [a1, a2, g1].forEach(function (inp) { inp.type = show.checked ? 'text' : 'password'; });
    });
    go.addEventListener('click', submit);
    refresh();
    setTimeout(function () { try { a1.focus(); } catch (e) {} }, 30);

    function setBusy(v) { busy = v; go.textContent = t(v ? 'saving' : 'submit'); refresh(); }

    async function submit() {
      var admin = a1.value, guest = g1.value;
      if (busy || !check(admin, a2.value, guest).ok) return;
      setBusy(true);
      showError('');
      try {
        var res = await fetch(base + '/api/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: key, adminPassword: admin, guestPassword: guest })
        });
        var data = null;
        try { data = await res.json(); } catch (e) {}
        if (res.ok && data && data.ok) { finish(admin); return; }
        if (res.status === 409) { forgetKey(); showError('e_already_done'); setTimeout(leave, 1800); return; }
        showError(errorKey(res.status, data));
      } catch (e) {
        showError('e_network');
      }
      setBusy(false);
    }
  }

  function showPending() {
    mount([
      el('div', { 'class': 'ts-tree', 'aria-hidden': 'true' }, ['\uD83C\uDF33']),
      tx('h1', 'pending_h'),
      el('div', { 'class': 'ts-pend' }, [tx('p', 'pending_p1'), tx('p', 'pending_p2')])
    ]);
  }

  // ---------- flow ----------
  function readStored() { try { return sessionStorage.getItem(STORE_KEY) || null; } catch (e) { return null; } }
  function storeKey(k) { try { sessionStorage.setItem(STORE_KEY, k); } catch (e) {} }
  function forgetKey() { try { sessionStorage.removeItem(STORE_KEY); } catch (e) {} }
  function cleanUrl() {
    // window.history, not the bare name: index.html declares its own global "const history = []" (the navigation stack), which hides the browser's one
    try { window.history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
  }

  function finish(adminPassword) {
    forgetKey();
    try { sessionStorage.setItem('tree_pwd', adminPassword); sessionStorage.setItem('tree_role', 'admin'); } catch (e) {}
    removeScreen();
    if (typeof showToast === 'function') showToast(t('done'), false);
    if (typeof loadTree === 'function') loadTree();   // now it finds the saved password and opens the tree (and the Settings form)
  }

  function leave() {   // somebody else already finished the setup: continue to the normal login wall
    removeScreen();
    if (typeof loadTree === 'function') loadTree();
  }

  async function status(base) {
    try {
      var r = await fetch(base + '/api/setup-status');
      if (!r.ok) return null;                // frozen (402), an older Worker without this route (404), ...
      var d = await r.json();
      return (d && d.ok) ? !!d.needsSetup : null;
    } catch (e) { return null; }
  }

  // Resolves to true when a setup screen took over the page (the caller must stop), otherwise false.
  async function run() {
    try {
      if (typeof TREE_CONFIG === 'undefined' || TREE_CONFIG.startPage) return false;   // the demo with a start page is already set up
      var base = TREE_CONFIG.workerUrl || '';
      if (!base || /REPLACE_AFTER_DEPLOY/.test(base)) return false;                  // not published yet (a local file)
      try { if (sessionStorage.getItem('tree_pwd')) return false; } catch (e) {}      // already logged in

      var fromLink = parseKey(location.hash);
      if (fromLink) { storeKey(fromLink); cleanUrl(); }
      var key = fromLink || readStored();

      var needs = await status(base);
      if (needs === null && key) needs = true;   // the server did not answer but we hold a key: let the owner try
      if (!needs) {
        forgetKey();
        if (fromLink) { lang = startLang(); if (typeof showToast === 'function') showToast(t('e_already_done'), false); }
        return false;
      }
      lang = startLang();
      if (key) showSetup(base, key); else showPending();
      return true;
    } catch (e) {
      return false;
    }
  }

  return { run: run, parseKey: parseKey, check: check, errorKey: errorKey, TEXT: TEXT, WEAK: WEAK, MIN_ADMIN: MIN_ADMIN, MIN_GUEST: MIN_GUEST };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TreeSetup;
