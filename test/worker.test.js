import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';

// 바깥 API는 가짜 응답으로 바꿔서 서버 로직만 확인합니다.
const ID = 'c68b8ef525fb3d2fa146344d84991753';
let routes = {};
let calls = [];
beforeEach(() => {
  routes = {};
  calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    for (const [k, fn] of Object.entries(routes)) if (String(url).includes(k)) return fn(url, init);
    return new Response('nope', { status: 404 });
  };
});
const j = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });
const env = { ASSETS: { fetch: async () => new Response('<html>', { headers: { 'content-type': 'text/html' } }) } };
const call = async (path) => {
  const r = await worker.fetch(new Request('http://localhost' + path), env);
  return { status: r.status, type: r.headers.get('content-type'), body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() };
};

test('치지직 방송 중: HLS 주소와 이름', async () => {
  routes['live-detail'] = () => j({
    code: 200,
    content: {
      status: 'OPEN', liveTitle: '오늘 방송', adult: false, chatChannelId: 'N1abcD', concurrentUserCount: 1234,
      channel: { channelName: '운타라' },
      livePlaybackJson: JSON.stringify({ media: [{ mediaId: 'LLHLS', path: 'https://ll.example/x.m3u8' }, { mediaId: 'HLS', path: 'https://hls.example/x.m3u8' }] }),
    },
  });
  const r = await call(`/api/chzzk/${ID}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { live: true, name: '운타라', title: '오늘 방송', adult: false, viewers: 1234, hls: 'https://hls.example/x.m3u8', status: 'OPEN', playback: true });
  assert.match(calls[0].init.headers['User-Agent'], /Mozilla/);
});

test('치지직 오프라인·연령 제한', async () => {
  routes['live-detail'] = () => j({ code: 200, content: { status: 'CLOSE', livePlaybackJson: null, channel: { channelName: 'A' } } });
  assert.deepEqual((await call(`/api/chzzk/${ID}`)).body.live, false);
  routes['live-detail'] = () => j({ code: 200, content: { status: 'OPEN', adult: true, livePlaybackJson: null, channel: { channelName: 'A' } } });
  const r = await call(`/api/chzzk/${ID}`);
  assert.equal(r.body.live, true);
  assert.equal(r.body.adult, true);
  assert.equal(r.body.hls, null);
});

test('치지직 잘못된 ID는 404', async () => {
  const r = await call('/api/chzzk/not-an-id');
  assert.equal(r.status, 404);
  assert.equal(calls.length, 0);
});

test('치지직 채팅 토큰', async () => {
  routes['live-detail'] = () => j({ content: { status: 'OPEN', chatChannelId: 'N1abcD' } });
  routes['access-token'] = () => j({ code: 200, content: { accessToken: 'TKN', extraToken: 'x' } });
  const r = await call(`/api/chzzk/${ID}/chat-token`);
  assert.deepEqual(r.body, { chatChannelId: 'N1abcD', accessToken: 'TKN' });
  assert.match(calls[1].url, /comm-api\.game\.naver\.com\/nng_main\/v1\/chats\/access-token\?channelId=N1abcD&chatType=STREAMING/);
  routes['access-token'] = () => j({ code: 42601, content: null });
  assert.deepEqual((await call(`/api/chzzk/${ID}/chat-token`)).body, { error: 'adult' });
});

test('치지직 이름 검색', async () => {
  routes['search/channels'] = (url) => {
    assert.match(String(url), /keyword=%EC%9A%B4%ED%83%80%EB%9D%BC/);
    return j({ content: { data: [
      { channel: { channelId: ID, channelName: '운타라', channelImageUrl: 'https://img.example/a.png', verifiedMark: true, followerCount: 50000, openLive: true } },
      { channel: { channelId: 'bad', channelName: '이상한 데이터' } },
    ] } });
  };
  const r = await call('/api/chzzk-search?q=' + encodeURIComponent('운타라'));
  assert.deepEqual(r.body.channels, [{ id: ID, name: '운타라', image: 'https://img.example/a.png', verified: true, followers: 50000, live: true }]);
});

test('SOOP 방송 상태: .com이 실패하면 .co.kr로', async () => {
  routes['live.sooplive.com'] = () => new Response('err', { status: 500 });
  routes['live.sooplive.co.kr'] = (url, init) => {
    assert.equal(init.method, 'POST');
    assert.match(init.body, /bid=leesh2148/);
    return j({ CHANNEL: { RESULT: 1, BJNICK: '이상호', TITLE: '방송 제목' } });
  };
  const r = await call('/api/soop/LeeSH2148');
  assert.deepEqual(r.body, { live: true, name: '이상호', title: '방송 제목' });
});

test('유튜브 핸들 → 채널 → 라이브 영상', async () => {
  routes['youtube.com/@'] = () => new Response('<link rel="canonical" href="https://www.youtube.com/channel/UCSJ4gkVC6NrvII8umztf0Ow">');
  routes['/live'] = () => new Response('<link rel="canonical" href="https://www.youtube.com/watch?v=jfKfPfyJRdk">');
  const r = await call('/api/youtube/resolve?handle=LofiGirl&live=1');
  assert.deepEqual(r.body, { channelId: 'UCSJ4gkVC6NrvII8umztf0Ow', videoId: 'jfKfPfyJRdk' });
});

test('바깥 API 오류는 502 JSON', async () => {
  routes['live-detail'] = () => new Response('down', { status: 503 });
  const r = await call(`/api/chzzk/${ID}`);
  assert.equal(r.status, 502);
  assert.equal(r.body.error, 'upstream');
});

test('API가 아닌 주소는 정적 파일', async () => {
  const r = await call('/');
  assert.equal(r.body, '<html>');
});

test('치지직 인기 방송: 연령 제한은 빼고', async () => {
  routes['service/v1/lives'] = () => j({ content: { data: [
    { liveTitle: '방송 A', concurrentUserCount: 5000, adult: false, channel: { channelId: ID, channelName: 'A', verifiedMark: true } },
    { liveTitle: '성인', concurrentUserCount: 9, adult: true, channel: { channelId: 'b'.repeat(32), channelName: 'B' } },
  ] } });
  const r = await call('/api/chzzk-lives');
  assert.deepEqual(r.body.channels, [{ id: ID, name: 'A', image: null, verified: true, live: true, title: '방송 A', viewers: 5000 }]);
});

test('아프리카(SOOP) 이름 검색', async () => {
  routes['sch.sooplive.co.kr'] = (url) => {
    assert.match(String(url), /m=bjSearch/);
    assert.match(String(url), /szKeyword=%EA%B3%A0%EC%A0%84%ED%8C%8C/);
    return new Response(JSON.stringify({ RESULT: 1, DATA: [
      { user_id: 'leesh2148', user_nick: '고전파0', station_logo: 'https://profile.img.sooplive.com/LOGO/le/leesh2148/leesh2148.jpg', favorite_cnt: '373049', broad_no: '' },
      { user_id: 'live1', user_nick: '방송중', station_logo: 'http://x', favorite_cnt: 'x', broad_no: '290000000' },
      { user_id: '../bad', user_nick: '이상함' },
    ] }), { headers: { 'content-type': 'text/html' } });
  };
  const r = await call('/api/soop-search?q=' + encodeURIComponent('고전파'));
  assert.deepEqual(r.body.channels, [
    { id: 'leesh2148', name: '고전파0', image: 'https://profile.img.sooplive.com/LOGO/le/leesh2148/leesh2148.jpg', verified: false, followers: 373049, live: false },
    { id: 'live1', name: '방송중', image: null, verified: false, followers: null, live: true },
  ]);
});
