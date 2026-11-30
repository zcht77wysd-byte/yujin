/*
 * 계정: 회원가입 · 메일 인증 · 로그인 · 비밀번호 찾기 · 탈퇴, 그리고 계정에 저장하는 내 방송 데이터.
 *
 * - 저장소: Cloudflare D1 (wrangler.jsonc 의 DB). 표는 처음 쓸 때 저절로 만들어요.
 * - 비밀번호: 브라우저에서 PBKDF2로 20만 번 늘린 값(64자리 16진수)을 받고, 여기서 사람마다 다른 소금으로
 *   1만 번 더 늘려서 저장해요. 무료 요금제는 요청 하나에 CPU 10ms까지라 무거운 부분은 브라우저가 맡아요.
 *   원래 비밀번호는 서버에 오지도, 남지도 않아요.
 * - 로그인 유지: 30일짜리 쿠키(HttpOnly). DB에는 쿠키 값의 해시만 저장해요.
 * - 메일 코드: 6자리, 10분, 다섯 번 틀리면 새로 받아야 해요. 같은 메일로는 1분에 1통, 1시간에 6통까지.
 */
import { sendMail, mailReady } from './mail.js';

const RE = {
  user: /^[a-z0-9_]{4,20}$/,
  email: /^[^\s@<>()",;:\\[\]]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}$/,
  pw: /^[0-9a-f]{64}$/,
  code: /^\d{6}$/,
  token: /^[A-Za-z0-9_-]{43}$/,
};
const ITER = 10000;
const SESSION_SEC = 30 * 86400;
const CODE_SEC = 600;
const MAX_TRIES = 5;
const LOCK_AFTER = 8;
const COOKIE = 'mv_s';
const DATA_MAX = 100000;
const MAIL_DAY_MAX = 450; // Gmail 하루 한도보다 조금 적게

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL UNIQUE,
    verified INTEGER NOT NULL DEFAULT 0,
    salt TEXT NOT NULL,
    hash TEXT NOT NULL,
    created INTEGER NOT NULL,
    fails INTEGER NOT NULL DEFAULT 0,
    lock_until INTEGER NOT NULL DEFAULT 0)`,
  'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)',
  `CREATE TABLE IF NOT EXISTS codes (
    user_id INTEGER NOT NULL, purpose TEXT NOT NULL, hash TEXT NOT NULL,
    expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL,
    PRIMARY KEY (user_id, purpose))`,
  'CREATE TABLE IF NOT EXISTS user_data (user_id INTEGER PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS limits (k TEXT PRIMARY KEY, n INTEGER NOT NULL, exp INTEGER NOT NULL)',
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
    p = env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
    ready.set(env.DB, p);
    p.catch(() => ready.delete(env.DB));
  }
  await p;
  return env.DB;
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
    else if (p === '/api/auth/verify' && m === 'POST') out = await verify(ctx, await body(req));
    else if (p === '/api/auth/resend' && m === 'POST') out = await resend(ctx, await body(req));
    else if (p === '/api/auth/login' && m === 'POST') out = await login(ctx, await body(req));
    else if (p === '/api/auth/logout' && m === 'POST') out = await logout(ctx);
    else if (p === '/api/auth/forgot' && m === 'POST') out = await forgot(ctx, await body(req));
    else if (p === '/api/auth/reset-check' && m === 'POST') out = await resetCheck(ctx, await body(req));
    else if (p === '/api/auth/reset' && m === 'POST') out = await reset(ctx, await body(req));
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
export function maskEmail(e) {
  const [a, d] = String(e).split('@');
  const shown = a.length <= 2 ? a.slice(0, 1) : a.slice(0, 2);
  return shown + '*'.repeat(Math.max(1, Math.min(6, a.length - shown.length))) + '@' + d;
}
const sixDigits = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
const pub = (u) => ({ username: u.username, email: u.email });

const cleanUser = (v) => String(v || '').trim().toLowerCase();
const cleanEmail = (v) => String(v || '').trim().toLowerCase();
function needUser(v) { const u = cleanUser(v); if (!RE.user.test(u)) fail(400, 'bad_username'); return u; }
function needEmail(v) { const e = cleanEmail(v); if (e.length > 254 || !RE.email.test(e)) fail(400, 'bad_email'); return e; }
function needPw(v) { const p = String(v || ''); if (!RE.pw.test(p)) fail(400, 'bad_pw'); return p; }
function needCode(v) { const c = String(v || '').replace(/\D/g, ''); if (!RE.code.test(c)) fail(400, 'bad_code', { left: null }); return c; }

// 횟수 제한: key마다 sec초 동안 limit번까지
async function hit(DB, key, limit, sec) {
  const t = now();
  const r = await DB.prepare(
    'INSERT INTO limits (k, n, exp) VALUES (?1, 1, ?2) ON CONFLICT(k) DO UPDATE SET '
    + 'n = CASE WHEN exp <= ?3 THEN 1 ELSE n + 1 END, exp = CASE WHEN exp <= ?3 THEN ?2 ELSE exp END RETURNING n, exp',
  ).bind(key, t + sec, t).first();
  return { ok: r.n <= limit, wait: Math.max(1, r.exp - t) };
}
async function limitOr429(DB, key, limit, sec, code = 'slow_down') {
  const h = await hit(DB, key, limit, sec);
  if (!h.ok) fail(429, code, { wait: h.wait });
}

// 가끔 오래된 기록 청소(만료된 로그인·제한, 하루 넘게 인증 안 한 가입 신청)
async function sweep(DB) {
  if (Math.random() > 0.02) return;
  const t = now();
  const old = (await DB.prepare('SELECT id FROM users WHERE verified = 0 AND created < ?1 LIMIT 20').bind(t - 86400).all()).results || [];
  await DB.batch([
    DB.prepare('DELETE FROM limits WHERE exp <= ?1').bind(t),
    DB.prepare('DELETE FROM sessions WHERE expires <= ?1').bind(t),
    DB.prepare('DELETE FROM codes WHERE expires <= ?1').bind(t - 86400),
  ]);
  for (const r of old) await removeUser(DB, r.id);
}

async function removeUser(DB, id) {
  await DB.batch([
    DB.prepare('DELETE FROM codes WHERE user_id = ?1').bind(id),
    DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(id),
    DB.prepare('DELETE FROM user_data WHERE user_id = ?1').bind(id),
    DB.prepare('DELETE FROM users WHERE id = ?1').bind(id),
  ]);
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
    'SELECT u.id, u.username, u.email, u.salt, u.hash, s.expires FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?1 AND u.verified = 1',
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

/* ---------- 메일 코드 ---------- */

// 메일을 보내도 되는지 먼저 확인(같은 메일 1분 1통·1시간 6통, 사이트 전체 하루 한도)
async function mailGate(DB, env, email) {
  if (!mailReady(env)) fail(503, 'mail_off');
  await limitOr429(DB, 'mail1:' + email, 1, 60, 'mail_wait');
  await limitOr429(DB, 'mailh:' + email, 6, 3600, 'mail_hour');
  const day = new Date().toISOString().slice(0, 10);
  await limitOr429(DB, 'maild:' + day, MAIL_DAY_MAX, 90000, 'mail_day');
}

async function sendCode(ctx, DB, user, purpose) {
  const code = sixDigits();
  const t = now();
  await DB.prepare(
    'INSERT INTO codes (user_id, purpose, hash, expires, tries, sent) VALUES (?1, ?2, ?3, ?4, 0, ?5) '
    + 'ON CONFLICT(user_id, purpose) DO UPDATE SET hash = ?3, expires = ?4, tries = 0, sent = ?5',
  ).bind(user.id, purpose, await sha256(`${user.id}:${purpose}:${code}`), t + CODE_SEC, t).run();
  const m = mailText(purpose, user.username, code, ctx.url.origin);
  try {
    await sendMail(ctx.env, { to: user.email, subject: m.subject, text: m.text });
  } catch (e) {
    console.log('mail error', String(e && e.message || e));
    await DB.prepare('DELETE FROM codes WHERE user_id = ?1 AND purpose = ?2').bind(user.id, purpose).run();
    fail(502, 'mail_failed');
  }
}

export function mailText(purpose, username, code, origin) {
  if (purpose === 'reset') {
    return {
      subject: `[나만의 멀티뷰] 비밀번호 재설정 코드 ${code}`,
      text: [
        '나만의 멀티뷰 비밀번호 재설정 코드예요.',
        '',
        `재설정 코드: ${code}`,
        `아이디: ${username}`,
        '',
        '10분 안에 사이트의 "새 비밀번호" 칸에 코드를 넣어 주세요.',
        origin,
        '',
        '직접 요청하지 않았다면 이 메일은 무시해 주세요. 비밀번호는 바뀌지 않아요.',
      ].join('\n'),
    };
  }
  return {
    subject: `[나만의 멀티뷰] 인증 코드 ${code}`,
    text: [
      '나만의 멀티뷰 회원가입 인증 코드예요.',
      '',
      `인증 코드: ${code}`,
      `아이디: ${username}`,
      '',
      '10분 안에 사이트의 인증 칸에 넣어 주세요.',
      origin,
      '',
      '직접 가입하지 않았다면 이 메일은 무시해 주세요. 인증하지 않은 가입 신청은 하루 뒤에 지워져요.',
    ].join('\n'),
  };
}

async function checkCode(DB, userId, purpose, code, consume) {
  const row = await DB.prepare('SELECT hash, expires, tries FROM codes WHERE user_id = ?1 AND purpose = ?2').bind(userId, purpose).first();
  if (!row) fail(400, 'no_code');
  if (row.expires <= now()) fail(400, 'code_expired');
  if (row.tries >= MAX_TRIES) fail(429, 'too_many_tries');
  if (!same(row.hash, await sha256(`${userId}:${purpose}:${code}`))) {
    await DB.prepare('UPDATE codes SET tries = tries + 1 WHERE user_id = ?1 AND purpose = ?2').bind(userId, purpose).run();
    const left = MAX_TRIES - row.tries - 1;
    if (left <= 0) fail(429, 'too_many_tries');
    fail(400, 'bad_code', { left });
  }
  if (consume) await DB.prepare('DELETE FROM codes WHERE user_id = ?1 AND purpose = ?2').bind(userId, purpose).run();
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
  if (!u) return { user: null, mail: mailReady(ctx.env) };
  return { user: pub(u), mail: mailReady(ctx.env), ...(await loadData(DB, u.id)) };
}

async function signup(ctx, b) {
  const username = needUser(b.username);
  const email = needEmail(b.email);
  const pw = needPw(b.pw);
  if (!mailReady(ctx.env)) fail(503, 'mail_off');
  const DB = await open(ctx.env);
  await limitOr429(DB, 'signup:' + ctx.ip, 10, 3600);
  const rows = (await DB.prepare('SELECT id, username, email, verified, created FROM users WHERE username = ?1 OR email = ?2').bind(username, email).all()).results || [];
  const stale = [];
  for (const r of rows) {
    // 인증 안 한 신청은: 같은 아이디+메일로 다시 하거나, 1시간이 지났으면 새로 받아 줘요
    if (!r.verified && ((r.username === username && r.email === email) || r.created < now() - 3600)) { stale.push(r.id); continue; }
    fail(409, r.username === username ? 'username_taken' : 'email_taken');
  }
  await mailGate(DB, ctx.env, email);
  for (const id of stale) await removeUser(DB, id);
  const salt = hex(rand(16));
  const r = await DB.prepare('INSERT INTO users (username, email, verified, salt, hash, created) VALUES (?1, ?2, 0, ?3, ?4, ?5) RETURNING id')
    .bind(username, email, salt, await hashPw(pw, salt), now()).first();
  const user = { id: r.id, username, email };
  try {
    await sendCode(ctx, DB, user, 'verify');
  } catch (e) {
    await removeUser(DB, user.id);
    throw e;
  }
  return { ok: true, step: 'verify', username, email: maskEmail(email) };
}

async function verify(ctx, b) {
  const username = needUser(b.username);
  const code = needCode(b.code);
  const DB = await open(ctx.env);
  const u = await DB.prepare('SELECT id, username, email, verified FROM users WHERE username = ?1').bind(username).first();
  if (!u) fail(400, 'no_code');
  if (u.verified) fail(409, 'already_verified');
  await checkCode(DB, u.id, 'verify', code, true);
  await DB.prepare('UPDATE users SET verified = 1 WHERE id = ?1').bind(u.id).run();
  await startSession(ctx, DB, u);
  return { ok: true, user: pub(u), data: null, updated: 0 };
}

async function resend(ctx, b) {
  const username = needUser(b.username);
  const DB = await open(ctx.env);
  const u = await DB.prepare('SELECT id, username, email, verified FROM users WHERE username = ?1').bind(username).first();
  if (!u) fail(400, 'no_code');
  if (u.verified) fail(409, 'already_verified');
  await mailGate(DB, ctx.env, u.email);
  await sendCode(ctx, DB, u, 'verify');
  return { ok: true, email: maskEmail(u.email) };
}

async function login(ctx, b) {
  const username = cleanUser(b.username);
  const pw = needPw(b.pw);
  const DB = await open(ctx.env);
  await limitOr429(DB, 'login:' + ctx.ip, 30, 600);
  const u = RE.user.test(username) ? await DB.prepare('SELECT * FROM users WHERE username = ?1').bind(username).first() : null;
  if (!u) {
    await hashPw(pw, '0'.repeat(32)); // 없는 아이디도 같은 시간이 걸리게
    fail(401, 'bad_login');
  }
  const t = now();
  if (u.lock_until > t) fail(429, 'locked', { wait: u.lock_until - t });
  if (!same(u.hash, await hashPw(pw, u.salt))) {
    const fails = u.fails + 1;
    if (fails >= LOCK_AFTER) await DB.prepare('UPDATE users SET fails = 0, lock_until = ?1 WHERE id = ?2').bind(t + 900, u.id).run();
    else await DB.prepare('UPDATE users SET fails = ?1 WHERE id = ?2').bind(fails, u.id).run();
    fail(401, 'bad_login');
  }
  if (u.fails) await DB.prepare('UPDATE users SET fails = 0 WHERE id = ?1').bind(u.id).run();
  if (!u.verified) {
    // 비밀번호는 맞는데 메일 인증을 안 했으면 코드를 다시 보내고 인증 화면으로
    let sent = false;
    try {
      await mailGate(DB, ctx.env, u.email);
      await sendCode(ctx, DB, u, 'verify');
      sent = true;
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
    }
    fail(403, 'not_verified', { username: u.username, email: maskEmail(u.email), sent });
  }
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

async function forgot(ctx, b) {
  const email = needEmail(b.email);
  if (!mailReady(ctx.env)) fail(503, 'mail_off');
  const DB = await open(ctx.env);
  await limitOr429(DB, 'forgot:' + ctx.ip, 10, 3600);
  const u = await DB.prepare('SELECT id, username, email FROM users WHERE email = ?1 AND verified = 1').bind(email).first();
  // 가입된 메일인지 아닌지는 알려 주지 않아요(남의 가입 여부를 알아내지 못하게)
  if (u) {
    await mailGate(DB, ctx.env, email);
    await sendCode(ctx, DB, u, 'reset');
  }
  return { ok: true, email: maskEmail(email) };
}

async function resetUser(DB, b) {
  const email = needEmail(b.email);
  const code = needCode(b.code);
  const u = await DB.prepare('SELECT id, username, email FROM users WHERE email = ?1 AND verified = 1').bind(email).first();
  if (!u) fail(400, 'no_code');
  return { u, code };
}

async function resetCheck(ctx, b) {
  const DB = await open(ctx.env);
  const { u, code } = await resetUser(DB, b);
  await checkCode(DB, u.id, 'reset', code, false);
  return { ok: true, username: u.username };
}

async function reset(ctx, b) {
  const pw = needPw(b.pw);
  const DB = await open(ctx.env);
  const { u, code } = await resetUser(DB, b);
  await checkCode(DB, u.id, 'reset', code, true);
  const salt = hex(rand(16));
  await DB.batch([
    DB.prepare('UPDATE users SET salt = ?1, hash = ?2, fails = 0, lock_until = 0 WHERE id = ?3').bind(salt, await hashPw(pw, salt), u.id),
    DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(u.id), // 다른 곳의 로그인은 모두 끊어요
  ]);
  await startSession(ctx, DB, u);
  return { ok: true, user: pub(u), ...(await loadData(DB, u.id)) };
}

async function removeAccount(ctx, b) {
  const pw = needPw(b.pw);
  const DB = await open(ctx.env);
  const u = await needLogin(ctx, DB);
  await limitOr429(DB, 'del:' + u.id, 10, 600);
  if (!same(u.hash, await hashPw(pw, u.salt))) fail(401, 'bad_pw');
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
