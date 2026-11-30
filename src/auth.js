/*
 * 계정: 아이디·비밀번호로 회원가입 · 로그인 · 비밀번호 바꾸기 · 탈퇴, 그리고 계정에 저장하는 내 방송 데이터.
 *
 * - 저장소: Cloudflare D1 (wrangler.jsonc 의 DB). 표는 처음 쓸 때 저절로 만들어요.
 * - 메일·인증번호 없음. 가입하면 바로 로그인돼요. 대신 비밀번호를 잊으면 찾을 방법이 없어요.
 * - 닉네임: 화면에 보이는 이름(1–16자, 한글 가능, 겹쳐도 됨). 비워 두면 아이디가 보여요. '내 정보'에서 바꿀 수 있어요.
 * - 비밀번호: 브라우저에서 PBKDF2로 20만 번 늘린 값(64자리 16진수)을 받고, 여기서 사람마다 다른 소금으로
 *   1만 번 더 늘려서 저장해요. 무료 요금제는 요청 하나에 CPU 10ms까지라 무거운 부분은 브라우저가 맡아요.
 *   원래 비밀번호는 서버에 오지도, 남지도 않아요.
 * - 로그인 유지: 30일짜리 쿠키(HttpOnly). DB에는 쿠키 값의 해시만 저장해요.
 * - 막기: 같은 인터넷 주소에서 가입은 1시간에 10번, 로그인 시도는 10분에 30번. 한 계정에서 비밀번호를 8번 틀리면 15분 잠금.
 */

const RE = {
  user: /^[a-z0-9_]{4,20}$/,
  pw: /^[0-9a-f]{64}$/,
  token: /^[A-Za-z0-9_-]{43}$/,
};
const ITER = 10000;
const SESSION_SEC = 30 * 86400;
const LOCK_AFTER = 8;
const COOKIE = 'mv_s';
const DATA_MAX = 100000;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    nickname TEXT,
    salt TEXT NOT NULL,
    hash TEXT NOT NULL,
    created INTEGER NOT NULL,
    fails INTEGER NOT NULL DEFAULT 0,
    lock_until INTEGER NOT NULL DEFAULT 0)`,
  'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)',
  'CREATE TABLE IF NOT EXISTS user_data (user_id INTEGER PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS limits (k TEXT PRIMARY KEY, n INTEGER NOT NULL, exp INTEGER NOT NULL)',
  // 메일 인증을 쓰던 잠깐 동안의 표(가입자 없음) 정리
  'DROP TABLE IF EXISTS codes',
  'DROP TABLE IF EXISTS users',
];

class HttpError extends Error {
  constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra || {}; }
}
const fail = (status, code, extra) => { throw new HttpError(status, code, extra); };

const ready = new WeakMap();
async function open(env) {
  if (!env.DB) fail(503, 'db_off');
  let p = ready.get(env.DB);
  if (!p) {
    p = prepareTables(env.DB);
    ready.set(env.DB, p);
    p.catch(() => ready.delete(env.DB));
  }
  await p;
  return env.DB;
}

async function prepareTables(DB) {
  await DB.batch(SCHEMA.map((s) => DB.prepare(s)));
  // 닉네임 칸이 생기기 전에 만든 표에는 칸을 더해요
  let has = false;
  try {
    has = ((await DB.prepare('PRAGMA table_info(accounts)').all()).results || []).some((c) => c.name === 'nickname');
  } catch (e) { /* 확인이 안 되면 그냥 더해 보고, 이미 있으면 넘어가요 */ }
  if (!has) {
    try {
      await DB.prepare('ALTER TABLE accounts ADD COLUMN nickname TEXT').run();
    } catch (e) {
      if (!/duplicate column/i.test(String(e && e.message))) throw e;
    }
  }
}

/* ---------- 입구 ---------- */

export async function handleAuth(req, env, url) {
  const ctx = { req, env, url, cookies: [], ip: req.headers.get('cf-connecting-ip') || 'local' };
  try {
    const p = url.pathname;
    const m = req.method;
    if (m !== 'GET') {
      // 다른 사이트에서 몰래 보내는 요청 막기
      const origin = req.headers.get('origin');
      if (origin && origin !== url.origin) fail(403, 'bad_origin');
      if (!(req.headers.get('content-type') || '').includes('application/json')) fail(415, 'bad_type');
    }
    let out;
    if (p === '/api/auth/me' && m === 'GET') out = await me(ctx);
    else if (p === '/api/auth/signup' && m === 'POST') out = await signup(ctx, await body(req));
    else if (p === '/api/auth/login' && m === 'POST') out = await login(ctx, await body(req));
    else if (p === '/api/auth/logout' && m === 'POST') out = await logout(ctx);
    else if (p === '/api/auth/password' && m === 'POST') out = await changePassword(ctx, await body(req));
    else if (p === '/api/auth/profile' && m === 'POST') out = await changeProfile(ctx, await body(req));
    else if (p === '/api/auth/delete' && m === 'POST') out = await removeAccount(ctx, await body(req));
    else if (p === '/api/me/data' && m === 'GET') out = await getData(ctx);
    else if (p === '/api/me/data' && m === 'PUT') out = await putData(ctx, await body(req));
    else fail(404, 'not_found');
    return reply(out, 200, ctx.cookies);
  } catch (e) {
    if (e instanceof HttpError) return reply({ error: e.code, ...e.extra }, e.status, ctx.cookies);
    if (/UNIQUE/i.test(String(e && e.message))) return reply({ error: 'username_taken' }, 409);
    console.log('auth error', e && e.stack || e);
    return reply({ error: 'server' }, 500);
  }
}

function reply(data, status, cookies = []) {
  const h = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  for (const c of cookies) h.append('set-cookie', c);
  return new Response(JSON.stringify(data), { status, headers: h });
}

async function body(req) {
  const t = await req.text();
  if (t.length > DATA_MAX + 2000) fail(413, 'too_big');
  try {
    const o = JSON.parse(t || '{}');
    if (o && typeof o === 'object' && !Array.isArray(o)) return o;
  } catch (e) { /* 아래로 */ }
  return fail(400, 'bad_json');
}

/* ---------- 작은 도구 ---------- */

const now = () => Math.floor(Date.now() / 1000);
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const b64url = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

async function hashPw(pw, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: ITER }, key, 256));
}
function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const pub = (u) => ({ username: u.username, nickname: u.nickname || null });
const cleanUser = (v) => String(v || '').trim().toLowerCase();
function needUser(v) { const u = cleanUser(v); if (!RE.user.test(u)) fail(400, 'bad_username'); return u; }
// 닉네임: 보이지 않는 글자는 빼고, 띄어쓰기는 한 칸으로. 비우면 null(아이디가 보여요)
function needNick(v) {
  const s = String(v == null ? '' : v)
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if ([...s].length > 16) fail(400, 'bad_nickname');
  return s || null;
}
function needPw(v) { const p = String(v || ''); if (!RE.pw.test(p)) fail(400, 'bad_pw'); return p; }

// 횟수 제한: key마다 sec초 동안 limit번까지
async function limitOr429(DB, key, limit, sec) {
  const t = now();
  const r = await DB.prepare(
    'INSERT INTO limits (k, n, exp) VALUES (?1, 1, ?2) ON CONFLICT(k) DO UPDATE SET '
    + 'n = CASE WHEN exp <= ?3 THEN 1 ELSE n + 1 END, exp = CASE WHEN exp <= ?3 THEN ?2 ELSE exp END RETURNING n, exp',
  ).bind(key, t + sec, t).first();
  if (r.n > limit) fail(429, 'slow_down', { wait: Math.max(1, r.exp - t) });
}

// 가끔 오래된 기록 청소(만료된 로그인·횟수 제한)
async function sweep(DB) {
  if (Math.random() > 0.02) return;
  const t = now();
  await DB.batch([
    DB.prepare('DELETE FROM limits WHERE exp <= ?1').bind(t),
    DB.prepare('DELETE FROM sessions WHERE expires <= ?1').bind(t),
  ]);
}

async function removeUser(DB, id) {
  await DB.batch([
    DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(id),
    DB.prepare('DELETE FROM user_data WHERE user_id = ?1').bind(id),
    DB.prepare('DELETE FROM accounts WHERE id = ?1').bind(id),
  ]);
}

// 비밀번호 확인(틀리면 횟수를 세고, 8번 틀리면 15분 잠금)
async function checkPw(DB, u, pw) {
  const t = now();
  if (u.lock_until > t) fail(429, 'locked', { wait: u.lock_until - t });
  if (!same(u.hash, await hashPw(pw, u.salt))) {
    const fails = u.fails + 1;
    if (fails >= LOCK_AFTER) await DB.prepare('UPDATE accounts SET fails = 0, lock_until = ?1 WHERE id = ?2').bind(t + 900, u.id).run();
    else await DB.prepare('UPDATE accounts SET fails = ?1 WHERE id = ?2').bind(fails, u.id).run();
    return false;
  }
  if (u.fails) await DB.prepare('UPDATE accounts SET fails = 0 WHERE id = ?1').bind(u.id).run();
  return true;
}

/* ---------- 로그인 쿠키 ---------- */

function cookie(ctx, val, age) {
  return `${COOKIE}=${val}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${ctx.url.protocol === 'https:' ? '; Secure' : ''}`;
}
function readToken(req) {
  const m = (req.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m && RE.token.test(m[1]) ? m[1] : null;
}
async function startSession(ctx, DB, user) {
  const token = b64url(rand(32));
  await DB.prepare('INSERT INTO sessions (id, user_id, expires) VALUES (?1, ?2, ?3)').bind(await sha256(token), user.id, now() + SESSION_SEC).run();
  ctx.cookies.push(cookie(ctx, token, SESSION_SEC));
}
async function currentUser(ctx, DB) {
  const token = readToken(ctx.req);
  if (!token) return null;
  const sid = await sha256(token);
  const row = await DB.prepare(
    'SELECT a.id, a.username, a.nickname, a.salt, a.hash, a.fails, a.lock_until, s.expires FROM sessions s JOIN accounts a ON a.id = s.user_id WHERE s.id = ?1',
  ).bind(sid).first();
  const t = now();
  if (!row || row.expires <= t) {
    ctx.cookies.push(cookie(ctx, '', 0));
    return null;
  }
  // 반 넘게 지났으면 30일 연장
  if (row.expires - t < SESSION_SEC / 2) {
    await DB.prepare('UPDATE sessions SET expires = ?1 WHERE id = ?2').bind(t + SESSION_SEC, sid).run();
    ctx.cookies.push(cookie(ctx, token, SESSION_SEC));
  }
  return { ...row, sid };
}
async function needLogin(ctx, DB) {
  const u = await currentUser(ctx, DB);
  if (!u) fail(401, 'login_needed');
  return u;
}

/* ---------- 계정에 저장한 데이터 ---------- */

async function loadData(DB, id) {
  const row = await DB.prepare('SELECT data, updated FROM user_data WHERE user_id = ?1').bind(id).first();
  if (!row) return { data: null, updated: 0 };
  let data = null;
  try { data = JSON.parse(row.data); } catch (e) { data = null; }
  return { data, updated: row.updated };
}

/* ---------- 요청별 ---------- */

async function me(ctx) {
  const DB = await open(ctx.env);
  await sweep(DB);
  const u = await currentUser(ctx, DB);
  if (!u) return { user: null };
  return { user: pub(u), ...(await loadData(DB, u.id)) };
}

async function signup(ctx, b) {
  const username = needUser(b.username);
  const pw = needPw(b.pw);
  const nickname = needNick(b.nickname);
  const DB = await open(ctx.env);
  await limitOr429(DB, 'signup:' + ctx.ip, 10, 3600);
  if (await DB.prepare('SELECT id FROM accounts WHERE username = ?1').bind(username).first()) fail(409, 'username_taken');
  const salt = hex(rand(16));
  const r = await DB.prepare('INSERT INTO accounts (username, nickname, salt, hash, created) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING id')
    .bind(username, nickname, salt, await hashPw(pw, salt), now()).first();
  const user = { id: r.id, username, nickname };
  await startSession(ctx, DB, user);
  return { ok: true, user: pub(user), data: null, updated: 0 };
}

async function login(ctx, b) {
  const username = cleanUser(b.username);
  const pw = needPw(b.pw);
  const DB = await open(ctx.env);
  await limitOr429(DB, 'login:' + ctx.ip, 30, 600);
  const u = RE.user.test(username) ? await DB.prepare('SELECT * FROM accounts WHERE username = ?1').bind(username).first() : null;
  if (!u) {
    await hashPw(pw, '0'.repeat(32)); // 없는 아이디도 같은 시간이 걸리게
    fail(401, 'bad_login');
  }
  if (!(await checkPw(DB, u, pw))) fail(401, 'bad_login');
  await startSession(ctx, DB, u);
  return { ok: true, user: pub(u), ...(await loadData(DB, u.id)) };
}

async function logout(ctx) {
  const token = readToken(ctx.req);
  if (token && ctx.env.DB) {
    const DB = await open(ctx.env);
    await DB.prepare('DELETE FROM sessions WHERE id = ?1').bind(await sha256(token)).run();
  }
  ctx.cookies.push(cookie(ctx, '', 0));
  return { ok: true };
}

async function changePassword(ctx, b) {
  const pw = needPw(b.pw);
  const next = needPw(b.next);
  const DB = await open(ctx.env);
  const u = await needLogin(ctx, DB);
  if (!(await checkPw(DB, u, pw))) fail(401, 'bad_pw');
  const salt = hex(rand(16));
  await DB.batch([
    DB.prepare('UPDATE accounts SET salt = ?1, hash = ?2, fails = 0, lock_until = 0 WHERE id = ?3').bind(salt, await hashPw(next, salt), u.id),
    DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(u.id), // 다른 곳의 로그인은 모두 끊어요
  ]);
  await startSession(ctx, DB, u);
  return { ok: true };
}

async function changeProfile(ctx, b) {
  const nickname = needNick(b.nickname);
  const DB = await open(ctx.env);
  const u = await needLogin(ctx, DB);
  await limitOr429(DB, 'profile:' + u.id, 30, 600);
  await DB.prepare('UPDATE accounts SET nickname = ?1 WHERE id = ?2').bind(nickname, u.id).run();
  return { ok: true, user: pub({ ...u, nickname }) };
}

async function removeAccount(ctx, b) {
  const pw = needPw(b.pw);
  const DB = await open(ctx.env);
  const u = await needLogin(ctx, DB);
  if (!(await checkPw(DB, u, pw))) fail(401, 'bad_pw');
  await removeUser(DB, u.id);
  ctx.cookies.push(cookie(ctx, '', 0));
  return { ok: true };
}

async function getData(ctx) {
  const DB = await open(ctx.env);
  const u = await needLogin(ctx, DB);
  return loadData(DB, u.id);
}

async function putData(ctx, b) {
  if (!b.data || typeof b.data !== 'object' || Array.isArray(b.data)) fail(400, 'bad_data');
  const s = JSON.stringify(b.data);
  if (s.length > DATA_MAX) fail(413, 'too_big');
  const DB = await open(ctx.env);
  const u = await needLogin(ctx, DB);
  await limitOr429(DB, 'put:' + u.id, 120, 600);
  const updated = Date.now();
  await DB.prepare('INSERT INTO user_data (user_id, data, updated) VALUES (?1, ?2, ?3) ON CONFLICT(user_id) DO UPDATE SET data = ?2, updated = ?3')
    .bind(u.id, s, updated).run();
  return { ok: true, updated };
}
