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

test('치지직 다시보기 목록', async () => {
  routes['/videos?sortType=LATEST'] = () => j({ code: 200, content: { data: [
    { videoNo: 101, videoTitle: '어제 방송', thumbnailImageUrl: 'https://img.example/{type}.jpg', duration: 3600, publishDateAt: Date.UTC(2026, 10, 29), videoType: 'REPLAY', adult: false },
    { videoNo: 102, videoTitle: '연령 제한', adult: true },
  ] } });
  const r = await call(`/api/vods/chzzk/${ID}`);
  assert.deepEqual(r.body, { videos: [{ id: '101', title: '어제 방송', thumb: 'https://img.example/480.jpg', duration: 3600, date: '2026-11-29T00:00:00.000Z', replay: true }] });
});

test('치지직 다시보기 재생 주소: 최근 다시보기는 HLS', async () => {
  routes['/service/v3/videos/101'] = () => j({ content: { videoTitle: 'A', duration: 10, liveRewindPlaybackJson: JSON.stringify({ media: [{ mediaId: 'HLS', path: 'https://vod.example/a.m3u8' }] }) } });
  const r = await call('/api/chzzk-vod/101');
  assert.deepEqual(r.body, { title: 'A', duration: 10, kind: 'hls', src: 'https://vod.example/a.m3u8' });
});

test('치지직 다시보기 재생 주소: 오래된 건 VOD 플레이어에서', async () => {
  routes['/service/v3/videos/'] = () => j({ content: { videoTitle: 'B', videoId: 'VID', inKey: 'KEY', vodStatus: 'ABR_HLS' } });
  routes['neonplayer/vodplay'] = (url) => {
    assert.match(String(url), /playback\/VID\?key=KEY/);
    return new Response('<MPD><Period><AdaptationSet mimeType="video/mp4">' +
      '<Representation height="1080" mimeType="video/mp4"><BaseURL>https://v.example/1080.mp4?a=1&amp;b=2</BaseURL></Representation>' +
      '<Representation height="720" mimeType="video/mp4"><BaseURL>https://v.example/720.mp4?a=1&amp;b=2</BaseURL></Representation>' +
      '</AdaptationSet></Period></MPD>');
  };
  let r = await call('/api/chzzk-vod/7');
  assert.deepEqual(r.body, { title: 'B', duration: null, kind: 'mp4', src: 'https://v.example/720.mp4?a=1&b=2', height: 720 });
  routes['neonplayer/vodplay'] = () => new Response('<MPD><nvod:m3u>https://v.example/m.m3u8?x=1&amp;y=2</nvod:m3u></MPD>');
  r = await call('/api/chzzk-vod/7');
  assert.equal(r.body.kind, 'hls');
  assert.equal(r.body.src, 'https://v.example/m.m3u8?x=1&y=2');
});

test('아프리카 다시보기 목록: 구독자 전용 표시, 다시보기가 없으면 전체 VOD', async () => {
  routes['/vods/review'] = () => j({ data: [] });
  routes['/vods/all'] = () => j({ data: [
    { title_no: 1, title_name: '누구나', reg_date: '2026-11-30 02:35:19', auth_no: 101, ucc: { thumb: '//img.example/1.jpg', total_file_duration: 10439734, grade: 0 } },
    { title_no: 2, title_name: '구독자', auth_no: 107, ucc: { thumb: 'http://bad', total_file_duration: 0 } },
    { title_no: 3, title_name: '19금', auth_no: 101, ucc: { grade: 19 } },
  ] });
  const r = await call('/api/vods/soop/leesh2148');
  assert.deepEqual(r.body.videos, [
    { id: '1', title: '누구나', thumb: 'https://img.example/1.jpg', duration: 10440, date: '2026-11-30 02:35:19', locked: false },
    { id: '2', title: '구독자', thumb: null, duration: null, date: null, locked: true },
  ]);
});

test('유튜브 채널 이름 검색', async () => {
  const data = { contents: { a: [{ channelRenderer: { channelId: 'UCsRiYH-VrZ2mYsohk7GhLdQ', title: { simpleText: 'Untara' }, subscriberCountText: { simpleText: '@untara5383' }, videoCountText: { simpleText: '구독자 29.4만명' }, thumbnail: { thumbnails: [{ url: '//yt3.example/s88' }, { url: '//yt3.example/s176' }] } } }, { channelRenderer: { channelId: 'bad' } }] } };
  routes['youtube.com/results'] = (url) => {
    assert.match(String(url), /search_query=%EC%9A%B4%ED%83%80%EB%9D%BC/);
    return new Response(`<script>var ytInitialData = ${JSON.stringify(data)};</script>`);
  };
  const r = await call('/api/youtube/search?q=' + encodeURIComponent('운타라'));
  assert.deepEqual(r.body.channels, [{ id: 'UCsRiYH-VrZ2mYsohk7GhLdQ', name: 'Untara', handle: '@untara5383', subs: '구독자 29.4만명', thumb: 'https://yt3.example/s176' }]);
});

test('유튜브 채널 최신 영상 (RSS)', async () => {
  routes['feeds/videos.xml'] = () => new Response('<feed><entry><yt:videoId>y_o--Mnr9MM</yt:videoId><title>티모 &amp; 친구</title><published>2026-11-28T09:00:24+00:00</published></entry><entry><yt:videoId>bad</yt:videoId></entry></feed>');
  const r = await call('/api/youtube/videos?channel=UCsRiYH-VrZ2mYsohk7GhLdQ');
  assert.deepEqual(r.body, { videos: [{ id: 'y_o--Mnr9MM', title: '티모 & 친구', date: '2026-11-28T09:00:24+00:00', thumb: 'https://i.ytimg.com/vi/y_o--Mnr9MM/mqdefault.jpg' }] });
  const bad = await call('/api/youtube/videos?channel=nope');
  assert.equal(bad.body.error, 'bad_channel');
});

test('아프리카 인기 생방송: 연령 제한·비밀번호 방송은 빼기', async () => {
  routes['main_broad_list_api.php'] = () => new Response(JSON.stringify({ broad: [
    { user_id: 'Devil0108', user_nick: '감스트', broad_title: '오늘 방송', total_view_cnt: '12345', broad_grade: '0', is_password: 'N' },
    { user_id: 'adult1', user_nick: '19', broad_grade: '19' },
    { user_id: 'pw1', user_nick: '비번', is_password: 'Y' },
    { user_id: '../bad', user_nick: 'x' },
  ] }), { headers: { 'content-type': 'text/html' } });
  const r = await call('/api/soop-lives');
  assert.deepEqual(r.body.channels, [
    { id: 'devil0108', name: '감스트', image: 'https://profile.img.sooplive.com/LOGO/de/devil0108/devil0108.jpg', verified: false, live: true, title: '오늘 방송', viewers: 12345 },
  ]);
});
