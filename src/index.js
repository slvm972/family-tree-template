// src/index.js — Cloudflare Worker для семейного дерева (шаблон)

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Password, x-password',
};

// ── Helpers ────────────────────────────────────────────

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

function err(msg, status = 400) {
  return json({ ok: false, error: msg }, status);
}

async function sha256(str) {
  const buf  = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2,'0')).join('');
}

function isSha256Hex(v) {
  return typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
}

// Compares two strings without stopping at the first different character.
function safeEqual(a, b) {
  if(typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for(let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function checkPassword(provided, storedHash) {
  if(!provided) return false;
  // A stored value that is not a real SHA-256 hash (for example a deploy-time placeholder) never matches anything.
  if(!isSha256Hex(storedHash)) return false;
  const h = await sha256(provided);
  return safeEqual(h, storedHash);
}

function childFamilyConflict(IDX, cid, targetFamId) {
  const existingFamId = IDX.child_of && IDX.child_of[cid];
  if(existingFamId && existingFamId !== targetFamId) {
    const name = (IDX.nodes[cid] && IDX.nodes[cid].name) || cid;
    return 'Персона ' + name + ' (' + cid + ') уже состоит в семье ' + existingFamId;
  }
  return null;
}

// ── Route handler ──────────────────────────────────────

// ── Login rate limiting (brute-force protection) ──────────
// Failed password attempts are counted per client IP in KV. After
// RL_MAX_FAILS failures the IP gets HTTP 429 until RL_WINDOW_SEC seconds
// pass without a new failure. A KV problem never locks everybody out.
const RL_MAX_FAILS  = 10;
const RL_WINDOW_SEC = 900;

function rlKey(request) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  return 'rl_login_' + ip;
}

async function rlBlocked(request, env) {
  try {
    const n = parseInt(await env.TREE_KV.get(rlKey(request)) || '0', 10);
    return n >= RL_MAX_FAILS;
  } catch(e) { return false; }
}

async function rlFail(request, env) {
  try {
    const key = rlKey(request);
    const n = parseInt(await env.TREE_KV.get(key) || '0', 10) + 1;
    await env.TREE_KV.put(key, String(n), { expirationTtl: RL_WINDOW_SEC });
  } catch(e) { /* counting is best effort */ }
}

export default {
  async fetch(request, env) {
    const url    = new URL(request.url);
    const path   = url.pathname;
    const method = request.method;

    // CORS preflight
    if(method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }

    // ── R5: Subscription freeze check ────────────────────
    // If env.TREE_ACTIVE is explicitly set to 'false', block all API
    // access except a polite status message. Used for the subscription
    // support model: if payment lapses, support can freeze the tree
    // without deleting any data — reactivating just flips this back.
    if(env.TREE_ACTIVE === 'false') {
      return json({
        ok: false,
        frozen: true,
        error: 'Доступ к дереву временно приостановлен. Обратитесь в техподдержку для возобновления.'
      }, 402); // 402 Payment Required — semantically appropriate
    }

    // ── Brute-force guard: too many failed attempts from this IP ──
    const rlHasPassword = !!(request.headers.get('X-Password') || request.headers.get('Authorization'));
    if((rlHasPassword || (path === '/api/login' && method === 'POST') || (path === '/api/setup' && method === 'POST')) && await rlBlocked(request, env)) {
      return json({ ok: false, error: 'Слишком много неверных попыток. Попробуйте позже.' }, 429);
    }

    // ── POST /api/login ──────────────────────────────
    // Body: { password }
    // Returns: { ok, role: 'guest'|'admin' }
    if(path === '/api/login' && method === 'POST') {
      const { password } = await request.json().catch(() => ({}));
      if(await checkPassword(password, await getAdminHash(env))) {
        return json({ ok: true, role: 'admin' });
      }
      if(await checkPassword(password, await getGuestHash(env))) {
        return json({ ok: true, role: 'guest' });
      }
      await rlFail(request, env);
      return err('Неверный пароль', 401);
    }

    // -- GET /api/setup-status --------------------------------
    // Public. Tells the page whether the first-run setup (choosing both passwords in the browser) is still needed.
    // It reveals nothing but yes/no: the setup itself needs the one-time key that only the installer link carries.
    if(path === '/api/setup-status' && method === 'GET') {
      return json({ ok: true, needsSetup: !(await isSetupDone(env)) });
    }

    // -- POST /api/setup --------------------------------------
    // First-run setup: the owner chooses the administrator password and the relatives password in the browser.
    // Body: { token, adminPassword, guestPassword }. The token is the one-time key from the installer link; only its
    // SHA-256 hash is kept in the deploy settings (SETUP_TOKEN_HASH). Works exactly once; wrong keys are counted
    // by the same per-address limit as wrong passwords (see the guard above).
    if(path === '/api/setup' && method === 'POST') {
      if(await isSetupDone(env)) return json({ ok: false, error: 'Setup is already done', code: 'already_done' }, 409);
      const body = await request.json().catch(() => null);
      if(!body || typeof body !== 'object') return json({ ok: false, error: 'Invalid body', code: 'bad_request' }, 400);
      const tokenOk = typeof body.token === 'string' && body.token.length >= 16 && body.token.length <= 200
        && isSha256Hex(env.SETUP_TOKEN_HASH) && safeEqual(await sha256(body.token), env.SETUP_TOKEN_HASH);
      if(!tokenOk) {
        await rlFail(request, env);
        return json({ ok: false, error: 'Invalid setup key', code: 'bad_token' }, 403);
      }
      const bad = checkSetupPasswords(body.adminPassword, body.guestPassword);
      if(bad) return json({ ok: false, error: bad.message, code: bad.code }, 400);
      await env.TREE_KV.put('admin_password_hash', await sha256(body.adminPassword));
      await env.TREE_KV.put('guest_password_hash_override', await sha256(body.guestPassword));
      await env.TREE_KV.put(SETUP_DONE_KEY, '1');   // last: if anything above failed, the setup can simply be repeated
      return json({ ok: true, role: 'admin' });
    }

    // ── PATCH /api/settings/guest-password ───────────────
    // Admin only: change the guest password at runtime, without a
    // redeploy. Stores the new hash in KV; getRole()/api/login check
    // this override first, falling back to the wrangler.toml hash.
    // Body: { password: "новый пароль для родственников" }
    if(path === '/api/settings/guest-password' && method === 'PATCH') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Только для администратора', 403);

      const body = await request.json().catch(() => null);
      if(!body || !body.password || body.password.length < 8) {
        return err('Пароль должен быть не короче 8 символов');
      }
      // Guard against setting the guest password equal to the admin
      // password — would let guests silently gain admin rights since
      // /api/login checks ADMIN_PASSWORD_HASH first.
      if(await checkPassword(body.password, await getAdminHash(env))) {
        return err('Пароль гостя не должен совпадать с паролем администратора');
      }

      const newHash = await sha256(body.password);
      await env.TREE_KV.put('guest_password_hash_override', newHash);

      return json({ ok: true, message: 'Пароль для родственников обновлён' });
    }

    // ── POST /api/upload-photo ───────────────────────────
    // Admin only: upload a person's photo file into R2.
    // Body: multipart/form-data with fields "photo" (File) and "person" (id)
    // Returns: { ok, key, url } — url points to GET /api/photo/:key below,
    // and the frontend PATCHes that url onto the person's `photo` field.
    if(path === '/api/upload-photo' && method === 'POST') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Только для администратора', 403);
      if(!env.PHOTOS_BUCKET) return err('Хранилище фото не настроено (PHOTOS_BUCKET)', 500);

      const form   = await request.formData().catch(() => null);
      const file   = form && form.get('photo');
      const person = form && form.get('person');
      if(!file || typeof file === 'string') return err('Файл фото не найден в запросе');
      if(!person) return err('Не указана персона (person)');

      // Person existence verified against IDX.nodes in KV before writing
      // to R2, so an upload never creates an orphaned file for a
      // nonexistent/typo'd person id.
      const rawData = await env.TREE_KV.get('tree_data');
      if(!rawData) return err('Данные дерева не найдены', 404);
      const IDX = JSON.parse(rawData);
      if(!IDX.nodes[person]) return err('Персона не найдена: ' + person, 404);

      const MAX_SIZE = 8 * 1024 * 1024; // 8MB
      if(file.size > MAX_SIZE) return err('Файл слишком большой (максимум 8 МБ)', 413);

      const contentType = file.type || 'application/octet-stream';
      if(!contentType.startsWith('image/')) return err('Файл должен быть изображением');

      const extFromType = { 'image/jpeg':'jpg','image/png':'png','image/gif':'gif','image/webp':'webp' };
      const extFromName  = (file.name && file.name.includes('.'))
        ? file.name.split('.').pop().toLowerCase() : null;
      const ext = extFromType[contentType] || extFromName || 'jpg';

      // Random suffix (beyond person-timestamp) makes the R2 key
      // unpredictable — GET /api/photo/:key below is intentionally
      // unauthenticated, so key guessability is its only access control.
      const randomSuffix = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
      const key = `${person}-${Date.now()}-${randomSuffix}.${ext}`;
      const bytes = await file.arrayBuffer();
      await env.PHOTOS_BUCKET.put(key, bytes, { httpMetadata: { contentType } });

      // Built from the incoming request's own origin — not a hardcoded
      // domain — since every template deployment lives on its own
      // Worker subdomain.
      const origin = new URL(request.url).origin;
      return json({ ok: true, key, url: origin + '/api/photo/' + key });
    }

    // ── GET /api/photo/:key ───────────────────────────────
    // Requires a password (guest or admin): the tree is closed. The page fetches the
    // image with the X-Password header and shows it through a blob: URL, because a
    // plain <img src> cannot send headers. The R2 key stays unguessable as defence in depth.
    if(path.startsWith('/api/photo/') && method === 'GET') {
      const photoAuth = await getRole(request, env);
      if(!photoAuth) return err('Требуется авторизация', 401);
      if(!env.PHOTOS_BUCKET) return err('Хранилище фото не настроено (PHOTOS_BUCKET)', 500);
      const key = decodeURIComponent(path.replace('/api/photo/', ''));
      const obj = await env.PHOTOS_BUCKET.get(key);
      if(!obj) return err('Фото не найдено', 404);

      return new Response(obj.body, {
        headers: {
          ...CORS,
          'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream',
          'Cache-Control': 'private, max-age=3600',
        },
      });
    }

    // ── GET /api/tree ────────────────────────────────
    // Returns current IDX JSON (the family tree data)
    if(path === '/api/tree' && method === 'GET') {
      const auth = await getRole(request, env);
      if(!auth) return err('Требуется авторизация', 401);

      const data = await ensureTreeData(env);
      if(!data) return err('Данные дерева не найдены. Загрузите начальный файл.', 404);
      return new Response(data, {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      });
    }

    // ── POST /api/tree ───────────────────────────────
    // Admin only: upload full IDX JSON
    if(path === '/api/tree' && method === 'POST') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Только для администратора', 403);

      const body = await request.text();
      try { JSON.parse(body); } catch(e) { return err('Невалидный JSON'); }

      // Backup the PREVIOUS tree_data (read before overwrite), not the incoming body:
      // restoring from a backup must bring back the state that was replaced.
      const previousRawData = await env.TREE_KV.get('tree_data');
      await env.TREE_KV.put('tree_data', body);

      // Save timestamped backup (keep last 10)
      const ts = Date.now();
      if(previousRawData) await env.TREE_KV.put('backup_' + ts, previousRawData);

      // Trim old backups (keep last 10)
      const list = await env.TREE_KV.list({ prefix: 'backup_' });
      const keys = list.keys.map(k => k.name).sort();
      if(keys.length > 10) {
        for(const old of keys.slice(0, keys.length - 10)) {
          await env.TREE_KV.delete(old);
        }
      }

      return json({ ok: true, message: 'Дерево обновлено' });
    }

    // ── POST /api/proposal ───────────────────────────
    // Guest or admin: submit a change proposal
    // Body: { prompt, type, lang, author? }
    if(path === '/api/proposal' && method === 'POST') {
      const auth = await getRole(request, env);
      if(!auth) return err('Требуется авторизация', 401);

      const body = await request.json().catch(() => null);
      if(!body || !body.prompt) return err('Пустой запрос');

      const id = 'proposal_' + Date.now() + '_' + Math.random().toString(36).slice(2,6);
      const proposal = {
        id,
        prompt:    body.prompt,
        type:      body.type   || 'unknown',
        lang:      body.lang   || 'ru',
        author:    body.author || 'anonymous',
        role:      auth,
        status:    'pending',   // pending | accepted | rejected
        createdAt: new Date().toISOString(),
      };

      await env.TREE_KV.put(id, JSON.stringify(proposal));

      // Update proposals index
      const idxRaw  = await env.TREE_KV.get('proposals_index');
      const idx     = idxRaw ? JSON.parse(idxRaw) : [];
      idx.unshift(id);
      await env.TREE_KV.put('proposals_index', JSON.stringify(idx.slice(0, 200)));

      return json({ ok: true, id });
    }

    // ── GET /api/proposals ───────────────────────────
    // Admin only: list all proposals
    if(path === '/api/proposals' && method === 'GET') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Только для администратора', 403);

      const status = url.searchParams.get('status') || 'pending';
      const idxRaw = await env.TREE_KV.get('proposals_index');
      const idx    = idxRaw ? JSON.parse(idxRaw) : [];

      const proposals = [];
      for(const id of idx.slice(0, 50)) {
        const raw = await env.TREE_KV.get(id);
        if(!raw) continue;
        const p = JSON.parse(raw);
        if(status === 'all' || p.status === status) proposals.push(p);
      }

      return json({ ok: true, proposals });
    }

    // ── POST /api/proposal/:id/accept ────────────────
    // Admin only: mark proposal accepted (tree update done externally via Claude)
    if(path.match(/^\/api\/proposal\/.+\/accept$/) && method === 'POST') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Только для администратора', 403);

      const id  = path.split('/')[3];
      const raw = await env.TREE_KV.get('proposal_' + id) ||
                  await env.TREE_KV.get(id);
      if(!raw) return err('Предложение не найдено', 404);

      const proposal = JSON.parse(raw);
      proposal.status     = 'accepted';
      proposal.resolvedAt = new Date().toISOString();
      await env.TREE_KV.put(proposal.id, JSON.stringify(proposal));

      return json({ ok: true });
    }

    // ── POST /api/proposal/:id/reject ────────────────
    if(path.match(/^\/api\/proposal\/.+\/reject$/) && method === 'POST') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Только для администратора', 403);

      const id  = path.split('/')[3];
      const raw = await env.TREE_KV.get('proposal_' + id) ||
                  await env.TREE_KV.get(id);
      if(!raw) return err('Предложение не найдено', 404);

      const proposal = JSON.parse(raw);
      proposal.status     = 'rejected';
      proposal.resolvedAt = new Date().toISOString();
      await env.TREE_KV.put(proposal.id, JSON.stringify(proposal));

      return json({ ok: true });
    }

    // ── GET /api/backups ─────────────────────────────
    if(path === '/api/backups' && method === 'GET') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Только для администратора', 403);

      const list = await env.TREE_KV.list({ prefix: 'backup_' });
      const keys = list.keys.map(k => ({
        key: k.name,
        ts:  parseInt(k.name.replace('backup_','')) || 0,
        date: new Date(parseInt(k.name.replace('backup_',''))).toLocaleString('ru-RU'),
      })).sort((a,b) => b.ts - a.ts);

      return json({ ok: true, backups: keys });
    }

    // ── GET /api/backup/:key ─────────────────────────
    if(path.startsWith('/api/backup/') && method === 'GET') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Только для администратора', 403);

      const key = decodeURIComponent(path.replace('/api/backup/', ''));
      const data = await env.TREE_KV.get(key);
      if(!data) return err('Резервная копия не найдена', 404);

      return new Response(data, {
        headers: { ...CORS, 'Content-Type': 'application/json' },
      });
    }

    // ── GET /calendar.ics ────────────────────────────
    // Requires auth (guest or admin): returns ICS calendar with
    // birthdays. Was public — fixed to prevent unauthenticated
    // leakage of full names + exact birth dates (mirrors the fix
    // already applied in the original production Worker).
    if(path === '/calendar.ics' && method === 'GET') {
      env = Object.assign({}, env, await settingsAsEnv(env)); // family name, slug and domain from the settings form
      const auth = await getRole(request, env);
      if(!auth) return err('Требуется авторизация', 401);

      const data = await env.TREE_KV.get('tree_data');
      if(!data) return new Response('No tree data', { status: 404, headers: CORS });

      const IDX = JSON.parse(data);
      const nodes = IDX.nodes || {};

      // Parse date string → {month, day, year}
      function parseBirth(s) {
        if(!s) return null;
        // Formats: "9 OCT 1970", "OCT 1970", "1970", "1936"
        const MONTHS = {JAN:1,FEB:2,MAR:3,APR:4,MAY:5,JUN:6,
                        JUL:7,AUG:8,SEP:9,OCT:10,NOV:11,DEC:12};
        const parts = s.trim().split(/\s+/);
        if(parts.length === 3) {
          // D MON YYYY
          return { day: parseInt(parts[0]), month: MONTHS[parts[1]], year: parseInt(parts[2]) };
        } else if(parts.length === 2 && isNaN(parts[0])) {
          // MON YYYY
          return { day: 1, month: MONTHS[parts[0]], year: parseInt(parts[1]) };
        } else if(parts.length === 1 && !isNaN(parts[0])) {
          // YYYY only
          return { day: 1, month: 1, year: parseInt(parts[0]) };
        }
        return null;
      }

      function pad(n) { return String(n).padStart(2,'0'); }

      function icsDate(y, m, d) {
        return `${y}${pad(m)}${pad(d)}`;
      }

      // Build ICS
      const now = new Date();
      const stamp = now.toISOString().replace(/[-:]/g,'').split('.')[0] + 'Z';

      let ics = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        `PRODID:-//${env.FAMILY_NAME_RU || 'Family Tree'}//Birthday Calendar//RU`,
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        `X-WR-CALNAME:🎂 Дни рождения — ${env.FAMILY_NAME_RU || 'Family Tree'}`,
        `X-WR-CALDESC:Дни рождения семьи ${env.FAMILY_NAME_RU || 'Family Tree'}`,
        'X-WR-TIMEZONE:Asia/Jerusalem',
      ];

      for(const [id, n] of Object.entries(nodes)) {
        // Only living persons — skip if death date is set
        if(n.death && n.death.trim() !== '') continue;
        if(!n.birth) continue;
        const b = parseBirth(n.birth);
        if(!b || !b.month) continue;

        // Recurring annual event (RRULE:FREQ=YEARLY)
        const dtstart = `${b.year}${pad(b.month)}${pad(b.day)}`;
        const dtend   = `${b.year}${pad(b.month)}${pad(b.day + 1 > 28 ? b.day : b.day + 1)}`;
        const uid     = `birthday-${id}@${env.CALENDAR_UID_DOMAIN || 'family-tree'}`;
        const name    = n.name;
        const age_note = b.year ? ` (${now.getFullYear() - b.year} лет)` : '';

        ics.push('BEGIN:VEVENT');
        ics.push(`UID:${uid}`);
        ics.push(`DTSTAMP:${stamp}`);
        ics.push(`DTSTART;VALUE=DATE:${dtstart}`);
        ics.push(`DTEND;VALUE=DATE:${icsDate(b.year, b.month, b.day + 1)}`);
        ics.push(`RRULE:FREQ=YEARLY`);
        ics.push(`SUMMARY:🎂 ${name}${age_note}`);
        ics.push(`DESCRIPTION:День рождения: ${n.birth}${n.birth_he ? ' / ' + n.birth_he : ''}`);
        ics.push(`CATEGORIES:BIRTHDAY`);
        ics.push(`TRANSP:TRANSPARENT`);
        // Reminder 1 day before
        ics.push('BEGIN:VALARM');
        ics.push('TRIGGER:-P1D');
        ics.push('ACTION:DISPLAY');
        ics.push(`DESCRIPTION:Завтра день рождения: ${name}`);
        ics.push('END:VALARM');
        ics.push('END:VEVENT');
      }

      ics.push('END:VCALENDAR');

      return new Response(ics.join('\r\n'), {
        headers: {
          ...CORS,
          'Content-Type': 'text/calendar;charset=utf-8',
          'Content-Disposition': `inline; filename="${env.FAMILY_SLUG || 'family'}-birthdays.ics"`,
          'Cache-Control': 'max-age=3600',
        }
      });
    }

    // ── GET /contacts.vcf ─────────────────────────────
    // Requires auth (guest or admin): returns VCF with all living
    // persons who have contact data. Was public — fixed to prevent
    // unauthenticated leakage of phone/email/social data (mirrors
    // the fix already applied in the original production Worker).
    if(path === '/contacts.vcf' && method === 'GET') {
      env = Object.assign({}, env, await settingsAsEnv(env)); // family name, slug and domain from the settings form
      const auth = await getRole(request, env);
      if(!auth) return err('Требуется авторизация', 401);

      const data = await env.TREE_KV.get('tree_data');
      if(!data) return new Response('No tree data', { status: 404, headers: CORS });

      const IDX  = JSON.parse(data);
      const nodes = IDX.nodes || {};
      const lines = [];

      for(const [id, n] of Object.entries(nodes)){
        if(!n.phone && !n.email && !n.social) continue;
        if(n.death && n.death.trim() !== '') continue;

        const name   = n.name || '';
        const parts  = name.trim().split(/\s+/);
        const last   = parts.length > 1 ? parts[parts.length-1] : '';
        const first  = parts.length > 1 ? parts.slice(0,-1).join(' ') : parts[0]||'';
        const bYear  = n.birth ? (n.birth.match(/\d{4}/)||[''])[0] : '';

        lines.push('BEGIN:VCARD');
        lines.push('VERSION:3.0');
        lines.push('FN:' + name);
        lines.push('N:' + last + ';' + first + ';;;');
        if(n.phone)  lines.push('TEL;TYPE=CELL:' + n.phone);
        if(n.email)  lines.push('EMAIL:' + n.email);
        if(n.social) lines.push('URL:' + n.social);
        if(bYear)    lines.push('BDAY:' + bYear + '0101');
        if(n.rel)    lines.push('NOTE:' + n.rel + ' · ' + id);
        lines.push('ORG:' + (env.FAMILY_NAME_RU || 'Family'));
        lines.push('CATEGORIES:Family');
        lines.push('END:VCARD');
        lines.push('');
      }

      return new Response(lines.join('\r\n'), {
        headers: {
          ...CORS,
          'Content-Type': 'text/vcard;charset=utf-8',
          'Content-Disposition': `attachment; filename="${env.FAMILY_SLUG || 'family'}-contacts.vcf"`,
          'Cache-Control': 'max-age=3600',
        }
      });
    }

    // ── PATCH /api/person/:id ────────────────────────────
    // Admin only: update specific fields of one person
    // Body: { field: value, ... } — only listed fields are changed
    // Special: pass field value as null to clear it
    const patchMatch = path.match(/^\/api\/person\/([^/]+)$/);
    if(patchMatch && method === 'PATCH') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Только для администратора', 403);

      const personId = patchMatch[1];
      const rawData  = await env.TREE_KV.get('tree_data');
      if(!rawData) return err('Данные дерева не найдены', 404);

      const IDX = JSON.parse(rawData);
      if(!IDX.nodes[personId]) return err('Персона не найдена: ' + personId, 404);

      const updates = await request.json().catch(() => null);
      if(!updates || typeof updates !== 'object') return err('Неверный формат данных');

      // Allowed fields for direct update (guards against injecting structural fields)
      const ALLOWED = ['name','birth','death','birth_he','death_he','hebrew_name',
                       'sex','rel','phone','email','social','bio','photo','missing',
                       'name_ru','name_en','name_he','rel_en','rel_he','gen'];
      const applied = {};
      for(const [field, val] of Object.entries(updates)){
        if(!ALLOWED.includes(field)) continue;
        if(field === 'gen' && val !== null && val !== undefined && !Number.isInteger(val)) {
          return err('Поле gen должно быть целым числом', 400);
        }
        if(val === null || val === undefined) {
          delete IDX.nodes[personId][field];
        } else {
          IDX.nodes[personId][field] = val;
        }
        applied[field] = val;
      }

      if(Object.keys(applied).length === 0) return err('Нет допустимых полей для обновления');

      // Save backup + updated tree
      const ts = Date.now();
      await env.TREE_KV.put('backup_' + ts, rawData);
      await env.TREE_KV.put('tree_data', JSON.stringify(IDX));

      // Trim old backups (keep last 10)
      const list = await env.TREE_KV.list({ prefix: 'backup_' });
      const keys = list.keys.map(k => k.name).sort();
      if(keys.length > 10) {
        for(const old of keys.slice(0, keys.length - 10)) {
          await env.TREE_KV.delete(old);
        }
      }

      return json({ ok: true, personId, applied });
    }

    // ── POST /api/person ─────────────────────────────────
    // Admin only: create a new person
    // Body: { name, sex, gen, birth?, death?, rel?, phone?, email?, social?, ... }
    if(path === '/api/person' && method === 'POST') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Только для администратора', 403);

      const rawData = await ensureTreeData(env);
      if(!rawData) return err('Данные дерева не найдены', 404);

      const IDX  = JSON.parse(rawData);
      const body = await request.json().catch(() => null);
      if(!body || !body.name) return err('Поле name обязательно');

      // Generate next person ID
      const maxP = Math.max(0, ...Object.keys(IDX.nodes)
        .filter(k => k.startsWith('P'))
        .map(k => parseInt(k.slice(1))));
      const newId = 'P' + (maxP + 1);

      IDX.nodes[newId] = {
        id:      newId,
        name:    body.name,
        sex:     body.sex    || '',
        gen:     body.gen    ?? 0,
        birth:   body.birth  || '',
        death:   body.death  || '',
        rel:     body.rel    || '',
        missing: body.missing || [],
        ...(body.birth_he    ? { birth_he:    body.birth_he }    : {}),
        ...(body.death_he    ? { death_he:    body.death_he }    : {}),
        ...(body.hebrew_name ? { hebrew_name: body.hebrew_name } : {}),
        ...(body.phone       ? { phone:       body.phone }       : {}),
        ...(body.email       ? { email:       body.email }       : {}),
        ...(body.social      ? { social:      body.social }      : {}),
        ...(body.bio         ? { bio:         body.bio }         : {}),
        ...(body.photo       ? { photo:       body.photo }       : {}),
      };

      // Initialize empty relatives entry
      IDX.relatives[newId] = { parents: [], siblings: [], spouses: [], children: [] };

      const ts = Date.now();
      await env.TREE_KV.put('backup_' + ts, rawData);
      await env.TREE_KV.put('tree_data', JSON.stringify(IDX));

      return json({ ok: true, personId: newId, node: IDX.nodes[newId] });
    }

    // ── DELETE /api/person/:id ───────────────────────────
    // Admin only: delete a person (only if they have no children)
    const deleteMatch = path.match(/^\/api\/person\/([^/]+)$/);
    if(deleteMatch && method === 'DELETE') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Только для администратора', 403);

      const personId = deleteMatch[1];
      const rawData  = await env.TREE_KV.get('tree_data');
      if(!rawData) return err('Данные дерева не найдены', 404);

      const IDX = JSON.parse(rawData);
      if(!IDX.nodes[personId]) return err('Персона не найдена: ' + personId, 404);

      // Safety: refuse if this person is a parent of anyone
      const rel = IDX.relatives[personId];
      if(rel && rel.children && rel.children.length > 0) {
        return err('Нельзя удалить персону с детьми. Сначала переназначьте детей.', 409);
      }

      const name = IDX.nodes[personId].name;

      // Remove from nodes and relatives
      delete IDX.nodes[personId];
      delete IDX.relatives[personId];
      delete IDX.child_of[personId];
      delete IDX.parent_in[personId];

      // Remove from siblings lists
      for(const [id, r] of Object.entries(IDX.relatives)){
        r.siblings = (r.siblings||[]).filter(s => s !== personId);
        r.spouses  = (r.spouses ||[]).filter(s => s !== personId);
        r.parents  = (r.parents ||[]).filter(s => s !== personId);
        // children: раньше НЕ чистились — удалённый ребёнок оставался в списке
        // детей родителя и рисовался «серой карточкой-призраком»
        r.children = (r.children||[]).filter(s => s !== personId);
      }

      // grandparents-кэш: убрать запись самого человека и упоминания в чужих записях
      if(IDX.grandparents){
        delete IDX.grandparents[personId];
        for(const [gid, list] of Object.entries(IDX.grandparents)){
          IDX.grandparents[gid] = (list||[]).map(g => ({
            ...g,
            husband: g.husband === personId ? null : g.husband,
            wife:    g.wife    === personId ? null : g.wife
          })).filter(g => g.husband || g.wife);
        }
      }

      // Remove from all family references
      for(const [fid, f] of Object.entries(IDX.families)){
        f.children = (f.children||[]).filter(c => c !== personId);
        if(f.husband === personId) f.husband = null;
        if(f.wife    === personId) f.wife    = null;
      }

      const ts = Date.now();
      await env.TREE_KV.put('backup_' + ts, rawData);
      await env.TREE_KV.put('tree_data', JSON.stringify(IDX));

      return json({ ok: true, deleted: personId, name });
    }

    // ── POST /api/family ─────────────────────────────────
    // Admin only: create a new marriage/family unit
    // Body: { parent1: "P246", parent2: "P254", children?: ["P255"] }
    // Returns: { ok, familyId, family }
    if(path === '/api/family' && method === 'POST') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Только для администратора', 403);

      const rawData = await env.TREE_KV.get('tree_data');
      if(!rawData) return err('Данные дерева не найдены', 404);

      const IDX  = JSON.parse(rawData);
      const body = await request.json().catch(() => null);
      if(!body) return err('Неверный формат данных');

      const p1 = body.parent1 || null;
      const p2 = body.parent2 || null;
      const children = (body.children || []).filter(c => IDX.nodes[c]);
      if(!p1 && !p2 && children.length === 0) {
        return err('Нужен хотя бы один родитель или хотя бы один ребёнок');
      }
      if(p1 && !IDX.nodes[p1]) return err('Персона не найдена: ' + p1, 404);
      if(p2 && !IDX.nodes[p2]) return err('Персона не найдена: ' + p2, 404);
      for(const cid of children){ const conflict = childFamilyConflict(IDX, cid, null); if(conflict) return err(conflict, 409); }

      // Generate next family ID
      const maxF = Math.max(0, ...Object.keys(IDX.families)
        .filter(k => k.startsWith('F'))
        .map(k => parseInt(k.slice(1))));
      const famId = 'F' + (maxF + 1);

      // Determine husband/wife from sex field (fallback: parent1=husband, parent2=wife)
      let husband = null, wife = null;
      if(p1 && p2){
        const s1 = IDX.nodes[p1].sex;
        const s2 = IDX.nodes[p2].sex;
        if(s1 === 'M' && s2 === 'F'){ husband = p1; wife = p2; }
        else if(s1 === 'F' && s2 === 'M'){ husband = p2; wife = p1; }
        else { husband = p1; wife = p2; } // unknown sex: preserve input order
      } else {
        husband = p1 || null;
        wife    = p2 || null;
      }

      IDX.families[famId] = { id: famId, husband, wife, children };

      // Update parent_in and relatives for both parents
      for(const pid of [husband, wife].filter(Boolean)){
        if(!IDX.parent_in[pid]) IDX.parent_in[pid] = [];
        if(!IDX.parent_in[pid].includes(famId)) IDX.parent_in[pid].push(famId);

        if(!IDX.relatives[pid]) IDX.relatives[pid] = { parents:[], siblings:[], spouses:[], children:[] };
        const otherParent = pid === husband ? wife : husband;
        if(otherParent && !IDX.relatives[pid].spouses.includes(otherParent)){
          IDX.relatives[pid].spouses.push(otherParent);
        }
        for(const cid of children){
          if(!IDX.relatives[pid].children.includes(cid)) IDX.relatives[pid].children.push(cid);
        }
      }

      // Update child_of and relatives for children
      for(const cid of children){
        IDX.child_of[cid] = famId;
        if(!IDX.relatives[cid]) IDX.relatives[cid] = { parents:[], siblings:[], spouses:[], children:[] };
        for(const pid of [husband, wife].filter(Boolean)){
          if(!IDX.relatives[cid].parents.includes(pid)) IDX.relatives[cid].parents.push(pid);
        }
        // Update sibling links
        for(const sib of children){
          if(sib !== cid && !IDX.relatives[cid].siblings.includes(sib)){
            IDX.relatives[cid].siblings.push(sib);
          }
        }
      }

      const ts = Date.now();
      await env.TREE_KV.put('backup_' + ts, rawData);
      await env.TREE_KV.put('tree_data', JSON.stringify(IDX));

      return json({ ok: true, familyId: famId, family: IDX.families[famId] });
    }

    // ── PATCH /api/family/:id ────────────────────────────
    // Admin only: add a child to existing family, or update parents
    // Body: { addChild?, removeChild?, addParent?, parent1?, parent2? }
    const patchFamMatch = path.match(/^\/api\/family\/([^/]+)$/);
    if(patchFamMatch && method === 'PATCH') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Только для администратора', 403);

      const famId   = patchFamMatch[1];
      const rawData = await env.TREE_KV.get('tree_data');
      if(!rawData) return err('Данные дерева не найдены', 404);

      const IDX = JSON.parse(rawData);
      if(!IDX.families[famId]) return err('Семья не найдена: ' + famId, 404);

      const body = await request.json().catch(() => ({}));
      const fam  = IDX.families[famId];
      const changes = [];

      // Add child
      if(body.addChild){
        const cid = body.addChild;
        if(!IDX.nodes[cid]) return err('Персона не найдена: ' + cid, 404);
        const addConflict = childFamilyConflict(IDX, cid, famId);
        if(addConflict) return err(addConflict, 409);
        if(!fam.children.includes(cid)){
          fam.children.push(cid);
          IDX.child_of[cid] = famId;
          if(IDX.relatives[cid]){
            if(fam.husband && !IDX.relatives[cid].parents.includes(fam.husband))
              IDX.relatives[cid].parents.push(fam.husband);
            if(fam.wife && !IDX.relatives[cid].parents.includes(fam.wife))
              IDX.relatives[cid].parents.push(fam.wife);
          }
          if(fam.husband && IDX.relatives[fam.husband] && !IDX.relatives[fam.husband].children.includes(cid))
            IDX.relatives[fam.husband].children.push(cid);
          if(fam.wife && IDX.relatives[fam.wife] && !IDX.relatives[fam.wife].children.includes(cid))
            IDX.relatives[fam.wife].children.push(cid);
          // Update siblings
          for(const sib of fam.children.filter(id => id !== cid)){
            if(IDX.relatives[cid]  && !IDX.relatives[cid].siblings.includes(sib))
              IDX.relatives[cid].siblings.push(sib);
            if(IDX.relatives[sib]  && !IDX.relatives[sib].siblings.includes(cid))
              IDX.relatives[sib].siblings.push(cid);
          }
          changes.push('addChild:' + cid);
        }
      }

      // Remove child
      if(body.removeChild){
        const cid = body.removeChild;
        fam.children = fam.children.filter(c => c !== cid);
        if(IDX.child_of[cid] === famId) delete IDX.child_of[cid];
        if(IDX.relatives[cid]){
          IDX.relatives[cid].parents  = IDX.relatives[cid].parents.filter(p => p!==fam.husband && p!==fam.wife);
          IDX.relatives[cid].siblings = [];
        }
        if(fam.husband && IDX.relatives[fam.husband])
          IDX.relatives[fam.husband].children = IDX.relatives[fam.husband].children.filter(c=>c!==cid);
        if(fam.wife && IDX.relatives[fam.wife])
          IDX.relatives[fam.wife].children = IDX.relatives[fam.wife].children.filter(c=>c!==cid);
        changes.push('removeChild:' + cid);
      }

      // Add second parent (e.g. previously unknown parent discovered)
      if(body.addParent){
        const pid = body.addParent;
        if(!IDX.nodes[pid]) return err('Персона не найдена: ' + pid, 404);
        const sex = IDX.nodes[pid].sex;
        if(!fam.husband && sex !== 'F') fam.husband = pid;
        else if(!fam.wife && sex !== 'M') fam.wife = pid;
        else fam.husband = pid; // fallback

        if(!IDX.parent_in[pid]) IDX.parent_in[pid] = [];
        if(!IDX.parent_in[pid].includes(famId)) IDX.parent_in[pid].push(famId);
        if(!IDX.relatives[pid]) IDX.relatives[pid] = { parents:[], siblings:[], spouses:[], children:[] };
        const otherP = pid === fam.husband ? fam.wife : fam.husband;
        if(otherP && !IDX.relatives[pid].spouses.includes(otherP)) IDX.relatives[pid].spouses.push(otherP);
        if(otherP && !IDX.relatives[otherP].spouses.includes(pid)) IDX.relatives[otherP].spouses.push(pid);
        for(const cid of fam.children){
          if(!IDX.relatives[pid].children.includes(cid)) IDX.relatives[pid].children.push(cid);
          if(IDX.relatives[cid] && !IDX.relatives[cid].parents.includes(pid)) IDX.relatives[cid].parents.push(pid);
        }
        changes.push('addParent:' + pid);
      }

      // Fill a specific parent slot directly (parent1 = husband, parent2 = wife).
      // Uses the same relatives-sync logic as addParent above, with an
      // explicit target slot instead of inferring it from sex.
      if(body.parent1 !== undefined || body.parent2 !== undefined){
        const setSlot = (slotKey, pid) => {
          if(pid === null){ fam[slotKey] = null; return; }
          if(!IDX.nodes[pid]) throw new Error('Персона не найдена: ' + pid);
          fam[slotKey] = pid;

          if(!IDX.parent_in[pid]) IDX.parent_in[pid] = [];
          if(!IDX.parent_in[pid].includes(famId)) IDX.parent_in[pid].push(famId);
          if(!IDX.relatives[pid]) IDX.relatives[pid] = { parents:[], siblings:[], spouses:[], children:[] };

          const otherP = slotKey === 'husband' ? fam.wife : fam.husband;
          if(otherP){
            if(!IDX.relatives[pid].spouses.includes(otherP)) IDX.relatives[pid].spouses.push(otherP);
            if(!IDX.relatives[otherP]) IDX.relatives[otherP] = { parents:[], siblings:[], spouses:[], children:[] };
            if(!IDX.relatives[otherP].spouses.includes(pid)) IDX.relatives[otherP].spouses.push(pid);
          }
          for(const cid of fam.children){
            if(!IDX.relatives[pid].children.includes(cid)) IDX.relatives[pid].children.push(cid);
            if(IDX.relatives[cid] && !IDX.relatives[cid].parents.includes(pid)) IDX.relatives[cid].parents.push(pid);
          }
        };
        try {
          if(body.parent1 !== undefined){ setSlot('husband', body.parent1); changes.push('parent1:' + body.parent1); }
          if(body.parent2 !== undefined){ setSlot('wife',    body.parent2); changes.push('parent2:' + body.parent2); }
        } catch(e){ return err(e.message, 404); }
      }

      if(changes.length === 0) return err('Нечего обновлять');

      const ts = Date.now();
      await env.TREE_KV.put('backup_' + ts, rawData);
      await env.TREE_KV.put('tree_data', JSON.stringify(IDX));

      return json({ ok: true, familyId: famId, changes, family: IDX.families[famId] });
    }

    // ── DELETE /api/family/:id ───────────────────────────
    // Admin only: delete a family (only if it has no children)
    const famDeleteMatch = path.match(/^\/api\/family\/([^/]+)$/);
    if(famDeleteMatch && method === 'DELETE') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Только для администратора', 403);

      const famId   = famDeleteMatch[1];
      const rawData = await env.TREE_KV.get('tree_data');
      if(!rawData) return err('Данные дерева не найдены', 404);

      const IDX = JSON.parse(rawData);
      if(!IDX.families[famId]) return err('Семья не найдена: ' + famId, 404);

      const fam = IDX.families[famId];
      if(fam.children && fam.children.length > 0) {
        return err('Нельзя удалить семью с детьми. Сначала переназначьте детей.', 409);
      }

      const parents = [fam.husband, fam.wife].filter(Boolean);
      delete IDX.families[famId];

      // Remove from parent_in; only clear the spouse link if no OTHER
      // family record still connects the same two people (e.g. duplicate
      // marriage entries, or remarriage after a recorded divorce).
      const stillMarried = (pid1, pid2) =>
        Object.values(IDX.families).some(f =>
          (f.husband === pid1 && f.wife === pid2) ||
          (f.husband === pid2 && f.wife === pid1));

      for(const pid of parents){
        if(IDX.parent_in[pid]) IDX.parent_in[pid] = IDX.parent_in[pid].filter(f => f !== famId);
        if(IDX.relatives[pid]){
          const otherP = parents.find(p => p !== pid);
          if(otherP && !stillMarried(pid, otherP)){
            IDX.relatives[pid].spouses = IDX.relatives[pid].spouses.filter(s => s !== otherP);
          }
        }
      }

      const ts = Date.now();
      await env.TREE_KV.put('backup_' + ts, rawData);
      await env.TREE_KV.put('tree_data', JSON.stringify(IDX));

      return json({ ok: true, deleted: famId });
    }

    // ── POST /api/rebuild-cache ───────────────────────────
    // Admin only: rebuild relatives, child_of, parent_in, and
    // grandparents entirely from scratch, using ONLY families+nodes
    // (the source of truth) as input. Fixes "ghost" cards in the tree
    // (a card rendered for an ID that no longer has valid data) caused
    // by derived caches drifting out of sync after edits/merges/deletes.
    // Also drops any dangling references in families (husband/wife/child
    // IDs that no longer exist in nodes) before rebuilding, and reports
    // how many such references were dropped. Person/family records
    // themselves are never modified — only the derived link caches.
    // Mirrors the same endpoint already deployed in the original
    // production Worker.
    if(path === '/api/rebuild-cache' && method === 'POST') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Только для администратора', 403);

      const rawData = await env.TREE_KV.get('tree_data');
      if(!rawData) return err('Данные дерева не найдены', 404);

      const IDX = JSON.parse(rawData);
      const nodeIds = new Set(Object.keys(IDX.nodes));
      let droppedFamilyRefs = 0;

      // 1. Clean dangling references inside families before rebuilding —
      //    a family pointing at a deleted person would otherwise poison
      //    every derived cache built from it.
      for(const fam of Object.values(IDX.families)){
        if(fam.husband && !nodeIds.has(fam.husband)){ fam.husband = null; droppedFamilyRefs++; }
        if(fam.wife    && !nodeIds.has(fam.wife))   { fam.wife    = null; droppedFamilyRefs++; }
        const before = (fam.children || []).length;
        fam.children = (fam.children || []).filter(cid => nodeIds.has(cid));
        droppedFamilyRefs += before - fam.children.length;
      }

      // 2. Rebuild relatives / child_of / parent_in from scratch
      const relatives = {};
      const child_of  = {};
      const parent_in = {};
      for(const id of nodeIds) relatives[id] = { parents: [], siblings: [], spouses: [], children: [] };

      for(const [fid, fam] of Object.entries(IDX.families)){
        const parents = [fam.husband, fam.wife].filter(Boolean);

        // Spouses — mutual link between both parents of this family
        if(parents.length === 2){
          const [p1, p2] = parents;
          if(!relatives[p1].spouses.includes(p2)) relatives[p1].spouses.push(p2);
          if(!relatives[p2].spouses.includes(p1)) relatives[p2].spouses.push(p1);
        }

        for(const pid of parents){
          if(!parent_in[pid]) parent_in[pid] = [];
          if(!parent_in[pid].includes(fid)) parent_in[pid].push(fid);
        }

        for(const cid of fam.children){
          // A child should belong to exactly one family. If the data has
          // the same child listed under two families (a pre-existing
          // inconsistency), keep the first assignment encountered rather
          // than silently overwriting — avoids masking a data problem
          // that deserves manual review.
          if(!(cid in child_of)) child_of[cid] = fid;

          for(const pid of parents){
            if(!relatives[cid].parents.includes(pid)) relatives[cid].parents.push(pid);
            if(!relatives[pid].children.includes(cid)) relatives[pid].children.push(cid);
          }
        }

        // Siblings — mutual link between every pair of children in this family
        for(const cid of fam.children){
          for(const sib of fam.children){
            if(sib !== cid && !relatives[cid].siblings.includes(sib)){
              relatives[cid].siblings.push(sib);
            }
          }
        }
      }

      // 3. Rebuild grandparents cache from the freshly-built child_of
      const grandparents = {};
      for(const id of nodeIds){
        grandparents[id] = [];
        const famId = child_of[id];
        if(!famId) continue;
        const fam = IDX.families[famId];
        if(!fam) continue;
        const parents = [fam.husband, fam.wife].filter(Boolean);
        const seenGpFam = new Set();
        for(const pid of parents){
          const gpFamId = child_of[pid];
          if(!gpFamId || seenGpFam.has(gpFamId)) continue;
          seenGpFam.add(gpFamId);
          const gpFam = IDX.families[gpFamId];
          if(!gpFam) continue;
          grandparents[id].push({ family: gpFamId, husband: gpFam.husband, wife: gpFam.wife });
        }
      }

      IDX.relatives    = relatives;
      IDX.child_of     = child_of;
      IDX.parent_in    = parent_in;
      IDX.grandparents = grandparents;

      const ts = Date.now();
      await env.TREE_KV.put('backup_' + ts, rawData);
      await env.TREE_KV.put('tree_data', JSON.stringify(IDX));

      const list = await env.TREE_KV.list({ prefix: 'backup_' });
      const keys = list.keys.map(k => k.name).sort();
      if(keys.length > 10){
        for(const old of keys.slice(0, keys.length - 10)) await env.TREE_KV.delete(old);
      }

      return json({
        ok: true,
        message: 'Кэш связей пересчитан',
        persons: nodeIds.size,
        families: Object.keys(IDX.families).length,
        droppedFamilyRefs
      });
    }


    // -- GET /api/settings --------------------------------------
    // Project settings (family name, owner e-mail, file names). Any logged-in role may read them:
    // the page needs the name and the e-mail of the owner for everybody.
    if(path === '/api/settings' && method === 'GET') {
      const auth = await getRole(request, env);
      if(!auth) return err('Authorization required', 401);
      return json({ ok: true, settings: await getSettings(env) });
    }

    // -- PUT /api/settings --------------------------------------
    // Administrator only. Body: { familyNameRu, familyNameEn, familyNameHe, ownerEmail, fileSlug? }
    // Errors carry a "code" (need_name, need_email, bad_email, too_long) that the page turns into its own language.
    if(path === '/api/settings' && method === 'PUT') {
      const auth = await getRole(request, env);
      if(auth !== 'admin') return err('Administrator only', 403);
      const body = await request.json().catch(() => null);
      if(!body || typeof body !== 'object') return err('Invalid body', 400);
      const res = cleanSettings(body, await getSettings(env));
      if(res.error) return json({ ok: false, error: res.error.message, code: res.error.code }, 400);
      await env.TREE_KV.put(SETTINGS_KEY, JSON.stringify(res.settings));
      return json({ ok: true, settings: res.settings });
    }

    // ── 404 ──────────────────────────────────────────
    return err('Не найдено', 404);
  }
};

// ── Auth helper ────────────────────────────────────────
// Guest password can be overridden at runtime (stored in KV) without
// requiring a redeploy — see PATCH /api/settings/guest-password.
// Falls back to the deploy-time hash in wrangler_template.toml if no override exists.
async function getGuestHash(env) {
  const override = await env.TREE_KV.get('guest_password_hash_override');
  return override || env.GUEST_PASSWORD_HASH;
}

// -- First-run setup (passwords chosen in the browser) --
// A new installation is published without passwords: the deploy settings hold placeholders only, and the installer opens
// the browser on a link with a one-time key. The page sends the key and both passwords to POST /api/setup (see above).
// The administrator password is then kept as a hash in the KV storage (like the relatives password override) and checked first;
// a hash in the deploy settings is the fallback, so installations made the old way and the demo work unchanged.
const SETUP_DONE_KEY = 'setup_done';
const SETUP_WEAK = ['12345678', '123456789', '1234567890', 'password', 'qwertyui', '11111111', 'qwertyuiop', 'password1'];

async function getAdminHash(env) {
  try {
    const override = await env.TREE_KV.get('admin_password_hash');
    if(isSha256Hex(override)) return override;
  } catch(e) { /* fall back to the deploy-time hash */ }
  return env.ADMIN_PASSWORD_HASH;
}

async function isSetupDone(env) {
  if(isSha256Hex(env.ADMIN_PASSWORD_HASH)) return true;   // passwords were set at deploy time (old installer, demo)
  try { return (await env.TREE_KV.get(SETUP_DONE_KEY)) === '1'; }
  catch(e) { return true; }                               // on a storage problem the setup is never offered
}

// Same rules as the installer used to apply in the console. Returns null when both passwords are fine.
function checkSetupPasswords(admin, guest) {
  if(typeof admin !== 'string' || typeof guest !== 'string' || !admin || !guest) {
    return { code: 'need_both', message: 'Both passwords are required' };
  }
  if(admin.length > 200 || guest.length > 200) return { code: 'too_long', message: 'A password is too long' };
  if(guest.length < 8)  return { code: 'guest_short', message: 'The relatives password must be at least 8 characters' };
  if(admin.length < 10) return { code: 'admin_short', message: 'The administrator password must be at least 10 characters' };
  if(SETUP_WEAK.includes(guest.toLowerCase())) return { code: 'guest_weak', message: 'The relatives password is too simple' };
  if(SETUP_WEAK.includes(admin.toLowerCase())) return { code: 'admin_weak', message: 'The administrator password is too simple' };
  if(admin === guest) return { code: 'same', message: 'The two passwords must differ' };
  return null;
}

async function getRole(request, env) {
  // Accept password via Authorization header: "Bearer <password>"
  // or via X-Password header
  const auth   = request.headers.get('Authorization') || '';
  const xpass  = request.headers.get('X-Password')    || '';
  const pass   = xpass || auth.replace('Bearer ', '');

  if(!pass) return null;
  if(await checkPassword(pass, await getAdminHash(env))) return 'admin';
  if(await checkPassword(pass, await getGuestHash(env))) return 'guest';
  await rlFail(request, env);
  return null;
}
// -- Project settings (family name, owner e-mail, file names) --
// Stored in KV under "project_settings"; filled in by the administrator in the page (tab "Settings").
// Values that are still deploy-time placeholders (PLACEHOLDER_...) are treated as empty.
const SETTINGS_KEY = 'project_settings';

function settingsValue(v) {
  return (typeof v === 'string' && v.trim() !== '' && !/^PLACEHOLDER/i.test(v)) ? v : '';
}

async function getSettings(env) {
  let saved = {};
  try {
    const raw = await env.TREE_KV.get(SETTINGS_KEY);
    if(raw) { const p = JSON.parse(raw); if(p && typeof p === 'object') saved = p; }
  } catch(e) {}
  return {
    familyNameRu:      settingsValue(saved.familyNameRu) || settingsValue(env.FAMILY_NAME_RU),
    familyNameEn:      settingsValue(saved.familyNameEn),
    familyNameHe:      settingsValue(saved.familyNameHe),
    ownerEmail:        settingsValue(saved.ownerEmail),
    fileSlug:          settingsValue(saved.fileSlug) || settingsValue(env.FAMILY_SLUG),
    calendarUidDomain: settingsValue(saved.calendarUidDomain) || settingsValue(env.CALENDAR_UID_DOMAIN),
    configured:        saved.configured === true,
  };
}

function cleanSettings(body, cur) {
  const text = v => (typeof v === 'string' ? v.replace(/[\u0000-\u001F\u007F]/g, ' ').trim() : '');
  const out = {
    familyNameRu: text(body.familyNameRu),
    familyNameEn: text(body.familyNameEn),
    familyNameHe: text(body.familyNameHe),
    ownerEmail:   text(body.ownerEmail),
  };
  for(const k of ['familyNameRu', 'familyNameEn', 'familyNameHe']) {
    if(out[k].length > 80) return { error: { code: 'too_long', message: 'Field is too long: ' + k } };
  }
  if(!out.familyNameRu && !out.familyNameEn && !out.familyNameHe) {
    return { error: { code: 'need_name', message: 'Family name is required in at least one language' } };
  }
  if(!out.ownerEmail) return { error: { code: 'need_email', message: 'E-mail is required' } };
  if(out.ownerEmail.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.ownerEmail)) {
    return { error: { code: 'bad_email', message: 'E-mail address looks wrong' } };
  }
  // The slug (used in downloaded file names) is chosen once and then kept stable.
  const slugOk = s => typeof s === 'string' && s.length <= 40 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s);
  out.fileSlug = slugOk(cur.fileSlug) ? cur.fileSlug : (slugOk(body.fileSlug) ? body.fileSlug : 'family');
  out.calendarUidDomain = /^[a-z0-9.-]{1,60}$/.test(cur.calendarUidDomain || '') ? cur.calendarUidDomain : (out.fileSlug + '.family-tree');
  out.configured = true;
  out.updatedAt = new Date().toISOString();
  return { settings: out };
}

// The calendar and contacts files read FAMILY_NAME_RU / FAMILY_SLUG / CALENDAR_UID_DOMAIN from env:
// this gives them the values saved in the settings form instead of the deploy-time placeholders.
async function settingsAsEnv(env) {
  const s = await getSettings(env);
  const out = {};
  const name = s.familyNameRu || s.familyNameEn || s.familyNameHe;
  if(name) out.FAMILY_NAME_RU = name;
  if(s.fileSlug) out.FAMILY_SLUG = s.fileSlug;
  if(s.calendarUidDomain) out.CALENDAR_UID_DOMAIN = s.calendarUidDomain;
  return out;
}

// -- First start: an empty tree --
// A fresh installation has no "tree_data" in the storage. The tree request (always the first call after a login) makes sure
// an empty tree exists, so the page opens an empty tree (with the "add the first person" hint) instead of a 404 error.
// An existing tree is never touched. The login itself never writes (the login rate-limit test requires it).
const EMPTY_TREE = JSON.stringify({ nodes: {}, families: {}, child_of: {}, parent_in: {}, relatives: {}, grandparents: {} });
async function ensureTreeData(env) {
  const data = await env.TREE_KV.get('tree_data');
  if(data) return data;
  await env.TREE_KV.put('tree_data', EMPTY_TREE);
  return EMPTY_TREE;
}
