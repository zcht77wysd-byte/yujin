import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { makeD1 } from './d1-mock.mjs';

// 비밀번호는 브라우저에서 PBKDF2로 늘린 64자리 16진수로 와요.
const PW = 'a'.repeat(64);
const PW2 = 'b'.repeat(64);

function setup(extra = {}) {
  const env = { DB: makeD1(), ASSETS: { fetch: async () => new Response('') }, ...extra };
  const call = async (method, path, body, cookie, headers = {}) => {
    const init = { method, headers: { ...headers } };
    if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] ??= 'application/json'; }
    if (cookie) init.headers.cookie = cookie;
    const r = await worker.fetch(new Request('https://mv.test' + path, init), env);
    const sc = r.headers.getSetCookie();
    return { status: r.status, body: await r.json(), setCookie: sc, cookie: sc.length ? sc[sc.length - 1].split(';')[0] : null };
  };
  const join = async (username = 'tester_1', pw = PW) => {
    const r = await call('POST', '/api/auth/signup', { username, pw });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.cookie;
  };
  return { env, call, join };
}

test('회원가입하면 바로 로그인(메일·인증번호 없음)', async () => {
  const { call } = setup();
  const r = await call('POST', '/api/auth/signup', { username: 'Tester_1', pw: PW });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, user: { username: 'tester_1', nickname: null }, data: null, updated: 0 });
  assert.match(r.setCookie[0], /^mv_s=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
  const me = await call('GET', '/api/auth/me', undefined, r.cookie);
  assert.deepEqual(me.body, { user: { username: 'tester_1', nickname: null }, data: null, updated: 0 });
  assert.deepEqual((await call('GET', '/api/auth/me')).body, { user: null });
});

test('아이디 중복, 잘못된 입력', async () => {
  const { call, join } = setup();
  await join();
  assert.equal((await call('POST', '/api/auth/signup', { username: 'TESTER_1', pw: PW2 })).body.error, 'username_taken');
  assert.equal((await call('POST', '/api/auth/signup', { username: 'ab', pw: PW })).body.error, 'bad_username');
  assert.equal((await call('POST', '/api/auth/signup', { username: '한글아이디', pw: PW })).body.error, 'bad_username');
  assert.equal((await call('POST', '/api/auth/signup', { username: 'other', pw: 'plain-password' })).body.error, 'bad_pw');
});

test('같은 곳에서 가입은 1시간에 10번까지', async () => {
  const { call } = setup();
  for (let i = 0; i < 10; i++) assert.equal((await call('POST', '/api/auth/signup', { username: 'user_' + i, pw: PW })).status, 200);
  const r = await call('POST', '/api/auth/signup', { username: 'user_x', pw: PW });
  assert.equal(r.status, 429);
  assert.equal(r.body.error, 'slow_down');
});

test('로그인: 틀리면 401, 맞으면 쿠키와 저장된 데이터, 여러 번 틀리면 잠김', async () => {
  const { call, join } = setup();
  const c = await join();
  await call('PUT', '/api/me/data', { data: { v: 1, st: { channels: [{ type: 'soop', id: 'leesh2148', on: true }] } } }, c);

  const bad = await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW2 });
  assert.equal(bad.status, 401);
  assert.equal(bad.body.error, 'bad_login');
  assert.equal((await call('POST', '/api/auth/login', { username: 'nobody', pw: PW })).body.error, 'bad_login');

  const ok = await call('POST', '/api/auth/login', { username: 'TESTER_1', pw: PW });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.username, 'tester_1');
  assert.equal(ok.body.data.st.channels[0].id, 'leesh2148');
  assert.ok(ok.body.updated > 0);
  assert.ok(ok.cookie.startsWith('mv_s='));

  for (let i = 0; i < 8; i++) assert.equal((await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW2 })).status, 401);
  const locked = await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW });
  assert.equal(locked.status, 429);
  assert.equal(locked.body.error, 'locked');
  assert.ok(locked.body.wait > 800);
});

test('비밀번호 바꾸기: 지금 비밀번호 확인, 다른 곳 로그인은 끊김', async () => {
  const { call, join } = setup();
  const c1 = await join();
  const c2 = (await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW })).cookie;
  assert.equal((await call('POST', '/api/auth/password', { pw: PW2, next: PW2 }, c2)).body.error, 'bad_pw');
  assert.equal((await call('POST', '/api/auth/password', { pw: PW, next: PW2 })).status, 401);
  const r = await call('POST', '/api/auth/password', { pw: PW, next: PW2 }, c2);
  assert.equal(r.status, 200);
  assert.ok(r.cookie);
  assert.equal((await call('GET', '/api/auth/me', undefined, c1)).body.user, null);
  assert.equal((await call('GET', '/api/auth/me', undefined, r.cookie)).body.user.username, 'tester_1');
  assert.equal((await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW2 })).status, 200);
});

test('계정 데이터 저장·불러오기, 로그인 없이는 401, 너무 크면 413', async () => {
  const { call, join } = setup();
  const c = await join();
  assert.equal((await call('PUT', '/api/me/data', { data: { a: 1 } })).status, 401);
  const put = await call('PUT', '/api/me/data', { data: { v: 1, prefs: { favs: [{ type: 'chzzk', id: 'x' }] } } }, c);
  assert.equal(put.status, 200);
  const got = await call('GET', '/api/me/data', undefined, c);
  assert.deepEqual(got.body.data, { v: 1, prefs: { favs: [{ type: 'chzzk', id: 'x' }] } });
  assert.equal(got.body.updated, put.body.updated);
  assert.equal((await call('PUT', '/api/me/data', { data: { big: 'x'.repeat(100001) } }, c)).status, 413);
  assert.equal((await call('PUT', '/api/me/data', { data: [1, 2] }, c)).body.error, 'bad_data');
});

test('로그아웃, 탈퇴', async () => {
  const { call, join } = setup();
  const c = await join();
  const out = await call('POST', '/api/auth/logout', {}, c);
  assert.match(out.setCookie[0], /^mv_s=; .*Max-Age=0/);
  assert.equal((await call('GET', '/api/auth/me', undefined, c)).body.user, null);

  const c2 = (await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW })).cookie;
  await call('PUT', '/api/me/data', { data: { v: 1 } }, c2);
  assert.equal((await call('POST', '/api/auth/delete', { pw: PW2 }, c2)).body.error, 'bad_pw');
  assert.equal((await call('POST', '/api/auth/delete', { pw: PW }, c2)).status, 200);
  assert.equal((await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW })).body.error, 'bad_login');
  // 같은 아이디로 다시 가입하면 예전 데이터 없이 새로 시작
  const again = await call('POST', '/api/auth/signup', { username: 'tester_1', pw: PW2 });
  assert.equal(again.status, 200);
  assert.equal((await call('GET', '/api/me/data', undefined, again.cookie)).body.data, null);
});

test('다른 사이트에서 보낸 요청과 JSON이 아닌 요청은 막아요', async () => {
  const { call } = setup();
  assert.equal((await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW }, null, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW }, null, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW }, null, { origin: 'https://mv.test' })).status, 401);
});

test('DB가 없으면 503, 예전 메일 인증 표는 정리', async () => {
  const noDb = setup({ DB: undefined });
  const m = await noDb.call('GET', '/api/auth/me');
  assert.equal(m.status, 503);
  assert.equal(m.body.error, 'db_off');
  const { env, call } = setup();
  env.DB._db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL); CREATE TABLE codes (user_id INTEGER)');
  await call('GET', '/api/auth/me');
  const names = env.DB._db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  assert.ok(names.includes('accounts') && !names.includes('users') && !names.includes('codes'), names.join());
});

test('닉네임: 가입할 때 정하고, 내 정보에서 바꾸고, 비우면 아이디', async () => {
  const { call } = setup();
  const r = await call('POST', '/api/auth/signup', { username: 'nick_user', pw: PW, nickname: '  유진의   멀티뷰 ' });
  assert.deepEqual(r.body.user, { username: 'nick_user', nickname: '유진의 멀티뷰' });
  const c = r.cookie;
  assert.equal((await call('GET', '/api/auth/me', undefined, c)).body.user.nickname, '유진의 멀티뷰');
  assert.equal((await call('POST', '/api/auth/login', { username: 'nick_user', pw: PW })).body.user.nickname, '유진의 멀티뷰');

  const ch = await call('POST', '/api/auth/profile', { nickname: '티뷰의 🎮' }, c);
  assert.equal(ch.status, 200);
  assert.deepEqual(ch.body, { ok: true, user: { username: 'nick_user', nickname: '티뷰의 🎮' } });
  assert.equal((await call('GET', '/api/auth/me', undefined, c)).body.user.nickname, '티뷰의 🎮');

  assert.equal((await call('POST', '/api/auth/profile', { nickname: '가'.repeat(17) }, c)).body.error, 'bad_nickname');
  assert.equal((await call('POST', '/api/auth/profile', { nickname: '가'.repeat(16) }, c)).status, 200);
  assert.equal((await call('POST', '/api/auth/profile', { nickname: 'a​\u0007b' }, c)).body.user.nickname, 'ab');
  assert.equal((await call('POST', '/api/auth/profile', { nickname: '   ' }, c)).body.user.nickname, null);
  assert.equal((await call('POST', '/api/auth/profile', { nickname: 'x' })).status, 401);
  // 닉네임은 겹쳐도 돼요
  assert.equal((await call('POST', '/api/auth/signup', { username: 'nick_two', pw: PW, nickname: '가'.repeat(16) })).status, 200);
  assert.equal((await call('POST', '/api/auth/signup', { username: 'nick_three', pw: PW, nickname: '가'.repeat(17) })).body.error, 'bad_nickname');
});

test('닉네임 칸이 없던 예전 표에도 칸을 더해요', async () => {
  const { env, call } = setup();
  env.DB._db.exec(`CREATE TABLE accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, hash TEXT NOT NULL,
    created INTEGER NOT NULL, fails INTEGER NOT NULL DEFAULT 0, lock_until INTEGER NOT NULL DEFAULT 0)`);
  env.DB._db.exec("INSERT INTO accounts (username, salt, hash, created) VALUES ('old_user', 's', 'h', 1)");
  await call('GET', '/api/auth/me');
  const cols = env.DB._db.prepare('PRAGMA table_info(accounts)').all().map((r) => r.name);
  assert.ok(cols.includes('nickname'), cols.join());
  assert.equal(env.DB._db.prepare("SELECT nickname FROM accounts WHERE username = 'old_user'").get().nickname, null);
  const r = await call('POST', '/api/auth/signup', { username: 'new_user', pw: PW, nickname: '새 사람' });
  assert.equal(r.body.user.nickname, '새 사람');
});
