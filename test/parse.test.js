import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// parse.js는 브라우저용 스크립트라 가짜 self에 붙여서 읽습니다.
const ctx = { self: {}, URL };
vm.runInNewContext(readFileSync(new URL('../public/parse.js', import.meta.url), 'utf8'), ctx);
const { parseStream, splitInput } = ctx.self.MV;
const p = (s) => { const r = parseStream(s); return r ? `${r.type}:${r.id}` : null; };

test('사용자가 준 두 주소', () => {
  assert.equal(p('https://chzzk.naver.com/search?query=%EC%9A%B4%ED%83%80%EB%9D%BC'), 'chzzkq:운타라');
  assert.equal(p('https://www.sooplive.com/station/leesh2148'), 'soop:leesh2148');
});

test('치지직', () => {
  const id = 'c68b8ef525fb3d2fa146344d84991753';
  assert.equal(p(`https://chzzk.naver.com/live/${id}`), `chzzk:${id}`);
  assert.equal(p(`https://chzzk.naver.com/${id}`), `chzzk:${id}`);
  assert.equal(p(`chzzk.naver.com/live/${id.toUpperCase()}`), `chzzk:${id}`);
  assert.equal(p(id), `chzzk:${id}`);
  assert.equal(p('chzzkq:운타라'), 'chzzkq:운타라');
  assert.equal(p('https://chzzk.naver.com/live/abc'), null);
});

test('SOOP', () => {
  assert.equal(p('https://play.sooplive.com/leesh2148/290012345'), 'soop:leesh2148');
  assert.equal(p('https://play.sooplive.co.kr/LeeSH2148'), 'soop:leesh2148');
  assert.equal(p('https://ch.sooplive.co.kr/leesh2148'), 'soop:leesh2148');
  assert.equal(p('https://www.sooplive.co.kr/station/leesh2148'), 'soop:leesh2148');
  assert.equal(p('https://bj.afreecatv.com/leesh2148'), 'soop:leesh2148');
  assert.equal(p('https://www.sooplive.com/'), null);
  assert.equal(p('https://vod.sooplive.co.kr/player/123'), null);
});

test('유튜브', () => {
  assert.equal(p('https://www.youtube.com/watch?v=jfKfPfyJRdk'), 'yt:jfKfPfyJRdk');
  assert.equal(p('https://youtu.be/jfKfPfyJRdk?t=3'), 'yt:jfKfPfyJRdk');
  assert.equal(p('https://www.youtube.com/live/jfKfPfyJRdk'), 'yt:jfKfPfyJRdk');
  assert.equal(p('https://m.youtube.com/watch?v=jfKfPfyJRdk&feature=share'), 'yt:jfKfPfyJRdk');
  assert.equal(p('https://www.youtube.com/channel/UCSJ4gkVC6NrvII8umztf0Ow'), 'ytc:UCSJ4gkVC6NrvII8umztf0Ow');
  assert.equal(p('https://www.youtube.com/@LofiGirl/live'), 'yth:LofiGirl');
  assert.equal(p('https://www.youtube.com/@%ED%95%9C%EA%B8%80'), 'yth:한글');
  assert.equal(p('@LofiGirl'), 'yth:LofiGirl');
});

test('트위치·킥', () => {
  assert.equal(p('https://www.twitch.tv/Zilioner'), 'twitch:zilioner');
  assert.equal(p('https://www.twitch.tv/directory'), null);
  assert.equal(p('https://kick.com/xqc'), 'kick:xqc');
});

test('알 수 없는 주소', () => {
  assert.equal(p(''), null);
  assert.equal(p('https://example.com/abc'), null);
  assert.equal(p('운타라'), null);
});

test('여러 주소 나누기', () => {
  assert.deepEqual([...splitInput('a.com/x, b.com/y  c.com/z')], ['a.com/x', 'b.com/y', 'c.com/z']);
  // 한 줄 입력칸이 줄바꿈을 지워서 주소가 붙은 경우
  assert.deepEqual([...splitInput('https://kick.com/ahttps://kick.com/b')], ['https://kick.com/a', 'https://kick.com/b']);
});
