import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { buildMessage } from '../src/mail.js';
import { makeD1 } from './d1-mock.mjs';

// 비밀번호는 브라우저에서 PBKDF2로 늘린 64자리 16진수로 와요.
const PW = 'a'.repeat(64);
const PW2 = 'b'.repeat(64);

function setup(extra = {}) {
  const mails = [];
  const env = { DB: makeD1(), MAILER: async (m) => { mails.push(m); }, ASSETS: { fetch: async () => new Response('') }, ...extra };
  const call = async (method, path, body, cookie, headers = {}) => {
    const init = { method, headers: { ...headers } };
    if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] ??= 'application/json'; }
    if (cookie) init.headers.cookie = cookie;
    const r = await worker.fetch(new Request('https://mv.test' + path, init), env);
    const sc = r.headers.getSetCookie();
    return { status: r.status, body: await r.json(), setCookie: sc, cookie: sc.length ? sc[sc.length - 1].split(';')[0] : null };
  };
  const lastCode = () => mails[mails.length - 1].text.match(/코드: (\d{6})/)[1];
  const join = async (username = 'tester_1', email = 'Tester@Example.com') => {
    const r = await call('POST', '/api/auth/signup', { username, email, pw: PW });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const v = await call('POST', '/api/auth/verify', { username, code: lastCode() });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    return v.cookie;
  };
  return { env, mails, call, lastCode, join };
}

test('회원가입 → 메일 코드 → 인증하면 로그인 상태', async () => {
  const { call, mails, lastCode } = setup();
  const r = await call('POST', '/api/auth/signup', { username: 'Tester_1', email: ' Tester@Example.com ', pw: PW });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, step: 'verify', username: 'tester_1', email: 'te****@example.com' });
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'tester@example.com');
  assert.match(mails[0].subject, /^\[나만의 멀티뷰\] 인증 코드 \d{6}$/);
  assert.match(mails[0].text, /아이디: tester_1/);
  assert.match(mails[0].text, /https:\/\/mv\.test/);

  const code = lastCode();
  const wrong = code === '000000' ? '111111' : '000000';
  const bad = await call('POST', '/api/auth/verify', { username: 'tester_1', code: wrong });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.body, { error: 'bad_code', left: 4 });

  const ok = await call('POST', '/api/auth/verify', { username: 'tester_1', code });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.user, { username: 'tester_1', email: 'tester@example.com' });
  assert.match(ok.setCookie[0], /^mv_s=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);

  const me = await call('GET', '/api/auth/me', undefined, ok.cookie);
  assert.deepEqual(me.body, { user: { username: 'tester_1', email: 'tester@example.com' }, mail: true, data: null, updated: 0 });
  const anon = await call('GET', '/api/auth/me');
  assert.deepEqual(anon.body, { user: null, mail: true });

  // 같은 코드를 두 번 쓸 수 없어요
  const again = await call('POST', '/api/auth/verify', { username: 'tester_1', code });
  assert.equal(again.body.error, 'already_verified');
});

test('아이디·메일 중복, 잘못된 입력', async () => {
  const { call, join } = setup();
  await join();
  assert.equal((await call('POST', '/api/auth/signup', { username: 'tester_1', email: 'x@example.com', pw: PW })).body.error, 'username_taken');
  assert.equal((await call('POST', '/api/auth/signup', { username: 'other', email: 'TESTER@example.com', pw: PW })).body.error, 'email_taken');
  assert.equal((await call('POST', '/api/auth/signup', { username: 'ab', email: 'x@example.com', pw: PW })).body.error, 'bad_username');
  assert.equal((await call('POST', '/api/auth/signup', { username: '한글아이디', email: 'x@example.com', pw: PW })).body.error, 'bad_username');
  assert.equal((await call('POST', '/api/auth/signup', { username: 'other', email: 'not-mail', pw: PW })).body.error, 'bad_email');
  assert.equal((await call('POST', '/api/auth/signup', { username: 'other', email: 'x@example.com', pw: 'plain-password' })).body.error, 'bad_pw');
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

  for (let i = 0; i < 7; i++) assert.equal((await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW2 })).status, 401);
  const eighth = await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW2 });
  assert.equal(eighth.status, 401);
  const locked = await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW });
  assert.equal(locked.status, 429);
  assert.equal(locked.body.error, 'locked');
  assert.ok(locked.body.wait > 800);
});

test('인증 안 한 계정으로 로그인하면 코드를 다시 보내고 인증 화면으로', async () => {
  const { call, mails, env } = setup();
  await call('POST', '/api/auth/signup', { username: 'late_one', email: 'late@example.com', pw: PW });
  // 1분 제한을 지난 것처럼
  env.DB._db.exec("UPDATE limits SET exp = 0 WHERE k LIKE 'mail1:%'");
  const r = await call('POST', '/api/auth/login', { username: 'late_one', pw: PW });
  assert.equal(r.status, 403);
  assert.deepEqual(r.body, { error: 'not_verified', username: 'late_one', email: 'la**@example.com', sent: true });
  assert.equal(mails.length, 2);
  assert.equal(r.cookie, null);
  // 1분 안에 또 하면 메일은 안 보내지만 인증 화면 안내는 그대로
  const r2 = await call('POST', '/api/auth/login', { username: 'late_one', pw: PW });
  assert.equal(r2.body.sent, false);
  assert.equal(mails.length, 2);
});

test('메일 보내기 횟수 제한: 같은 메일 1분에 1통', async () => {
  const { call, mails } = setup();
  await call('POST', '/api/auth/signup', { username: 'quick', email: 'q@example.com', pw: PW });
  const r = await call('POST', '/api/auth/resend', { username: 'quick' });
  assert.equal(r.status, 429);
  assert.equal(r.body.error, 'mail_wait');
  assert.ok(r.body.wait > 50 && r.body.wait <= 60);
  assert.equal(mails.length, 1);
});

test('같은 아이디·메일로 다시 가입하면 이전 신청을 지우고 새 코드', async () => {
  const { call, env, mails, lastCode } = setup();
  await call('POST', '/api/auth/signup', { username: 'again', email: 'a@example.com', pw: PW });
  env.DB._db.exec("UPDATE limits SET exp = 0 WHERE k LIKE 'mail1:%'");
  const r = await call('POST', '/api/auth/signup', { username: 'again', email: 'a@example.com', pw: PW2 });
  assert.equal(r.status, 200);
  assert.equal(mails.length, 2);
  const v = await call('POST', '/api/auth/verify', { username: 'again', code: lastCode() });
  assert.equal(v.status, 200);
  assert.equal((await call('POST', '/api/auth/login', { username: 'again', pw: PW2 })).status, 200);
});

test('코드 시간 초과와 다섯 번 틀림', async () => {
  const { call, env, lastCode } = setup();
  await call('POST', '/api/auth/signup', { username: 'slowpoke', email: 's@example.com', pw: PW });
  const code = lastCode();
  const wrong = code === '000000' ? '111111' : '000000';
  for (const left of [4, 3, 2, 1]) assert.equal((await call('POST', '/api/auth/verify', { username: 'slowpoke', code: wrong })).body.left, left);
  const fifth = await call('POST', '/api/auth/verify', { username: 'slowpoke', code: wrong });
  assert.equal(fifth.body.error, 'too_many_tries');
  assert.equal((await call('POST', '/api/auth/verify', { username: 'slowpoke', code })).body.error, 'too_many_tries');
  env.DB._db.exec('UPDATE codes SET tries = 0, expires = 1');
  assert.equal((await call('POST', '/api/auth/verify', { username: 'slowpoke', code })).body.error, 'code_expired');
});

test('비밀번호 찾기: 코드 → 아이디 확인 → 새 비밀번호, 다른 로그인은 끊김', async () => {
  const { call, mails, lastCode, join, env } = setup();
  const oldCookie = await join();
  env.DB._db.exec('DELETE FROM limits');
  // 없는 메일이어도 똑같이 답하고 메일은 안 보내요
  const none = await call('POST', '/api/auth/forgot', { email: 'ghost@example.com' });
  assert.deepEqual(none.body, { ok: true, email: 'gh***@example.com' });
  assert.equal(mails.length, 1);

  const f = await call('POST', '/api/auth/forgot', { email: 'TESTER@example.com' });
  assert.equal(f.status, 200);
  assert.equal(mails.length, 2);
  assert.match(mails[1].subject, /비밀번호 재설정 코드/);
  assert.match(mails[1].text, /아이디: tester_1/);
  const code = lastCode();

  const chk = await call('POST', '/api/auth/reset-check', { email: 'tester@example.com', code });
  assert.deepEqual(chk.body, { ok: true, username: 'tester_1' });
  const r = await call('POST', '/api/auth/reset', { email: 'tester@example.com', code, pw: PW2 });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.username, 'tester_1');
  assert.ok(r.cookie);

  assert.equal((await call('GET', '/api/auth/me', undefined, oldCookie)).body.user, null);
  assert.equal((await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW2 })).status, 200);
  assert.equal((await call('POST', '/api/auth/reset', { email: 'tester@example.com', code, pw: PW })).body.error, 'no_code');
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
  assert.equal((await call('POST', '/api/auth/delete', { pw: PW2 }, c2)).body.error, 'bad_pw');
  const del = await call('POST', '/api/auth/delete', { pw: PW }, c2);
  assert.equal(del.status, 200);
  assert.equal((await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW })).body.error, 'bad_login');
  // 같은 아이디로 다시 가입할 수 있어요
  assert.equal((await call('POST', '/api/auth/signup', { username: 'tester_1', email: 'tester@example.com', pw: PW })).status, 429); // 메일 1분 제한
});

test('다른 사이트에서 보낸 요청과 JSON이 아닌 요청은 막아요', async () => {
  const { call } = setup();
  const r = await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW }, null, { origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  const t = await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW }, null, { 'content-type': 'text/plain' });
  assert.equal(t.status, 415);
  const same = await call('POST', '/api/auth/login', { username: 'tester_1', pw: PW }, null, { origin: 'https://mv.test' });
  assert.equal(same.status, 401);
});

test('메일 설정 전에는 가입을 받지 않고, DB가 없으면 503', async () => {
  const { call } = setup({ MAILER: undefined });
  const r = await call('POST', '/api/auth/signup', { username: 'tester_1', email: 'tester@example.com', pw: PW });
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'mail_off');
  assert.equal((await call('GET', '/api/auth/me')).body.mail, false);
  const noDb = setup({ DB: undefined });
  const m = await noDb.call('GET', '/api/auth/me');
  assert.equal(m.status, 503);
  assert.equal(m.body.error, 'db_off');
});

test('메일 보내기에 실패하면 가입 신청을 되돌려요', async () => {
  const { call } = setup({ MAILER: async () => { throw new Error('535 bad credentials'); } });
  const r = await call('POST', '/api/auth/signup', { username: 'tester_1', email: 'tester@example.com', pw: PW });
  assert.equal(r.status, 502);
  assert.equal(r.body.error, 'mail_failed');
  assert.equal((await call('POST', '/api/auth/verify', { username: 'tester_1', code: '123456' })).body.error, 'no_code');
});

test('메일 본문: 한글 제목과 본문이 깨지지 않게 인코딩', () => {
  const m = buildMessage('site@gmail.com', 'you@example.com', '[나만의 멀티뷰] 비밀번호 재설정 코드 123456', '안녕하세요\n코드: 123456');
  const [head, bodyB64] = m.split('\r\n\r\n');
  assert.match(head, /^From: =\?UTF-8\?B\?[^?]+\?= <site@gmail\.com>\r\n/);
  assert.match(head, /\r\nTo: <you@example\.com>\r\n/);
  assert.match(head, /Content-Transfer-Encoding: base64/);
  const subj = head.match(/Subject: ([\s\S]*?)\r\nDate:/)[1];
  const words = [...subj.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)].map((x) => Buffer.from(x[1], 'base64').toString('utf8')).join('');
  assert.equal(words, '[나만의 멀티뷰] 비밀번호 재설정 코드 123456');
  for (const line of subj.split('\r\n')) assert.ok(line.length <= 78, line);
  assert.equal(Buffer.from(bodyB64.replace(/\r\n/g, ''), 'base64').toString('utf8'), '안녕하세요\n코드: 123456');
  assert.ok(!/\r\n\./.test(m));
});
