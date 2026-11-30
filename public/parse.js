/* 방송 주소 → { type, id } 해석기. 브라우저와 Node(테스트) 양쪽에서 씁니다. */
(function (root) {
  'use strict';

  // type: 화면에 띄우는 방식이 다르면 종류도 다르게 둡니다.
  //   yt    유튜브 영상(라이브 영상 ID)
  //   ytc   유튜브 채널(UC… ID, 지금 하는 라이브를 자동으로 띄움)
  //   yth   유튜브 @핸들(서버가 채널 ID로 바꿔 줌)
  //   soop  SOOP 방송인 ID
  //   chzzk 치지직 채널 ID(32자리)
  //   chzzkq 치지직 채널 이름(서버가 검색해서 채널 ID로 바꿔 줌)
  //   twitch, kick  방송인 ID
  const PLATFORM = {
    yt: { label: '유튜브', color: '#ff2d2d' },
    ytc: { label: '유튜브', color: '#ff2d2d' },
    yth: { label: '유튜브', color: '#ff2d2d' },
    soop: { label: 'SOOP', color: '#3d7bff' },
    chzzk: { label: '치지직', color: '#00e59b' },
    chzzkq: { label: '치지직', color: '#00e59b' },
    twitch: { label: '트위치', color: '#a970ff' },
    kick: { label: '킥', color: '#53fc18' },
  };

  const RE = {
    ytVideo: /^[\w-]{11}$/,
    ytChannel: /^UC[\w-]{22}$/,
    ytHandle: /^[\p{L}\p{N}._-]{1,100}$/u,
    soop: /^[a-z0-9_]{2,40}$/i,
    chzzk: /^[0-9a-f]{32}$/i,
    chzzkq: /^[^,~&#]{1,40}$/u,
    twitch: /^[a-z0-9_]{2,25}$/i,
    kick: /^[a-z0-9_-]{2,40}$/i,
  };

  // 트위치·킥 주소에서 방송인 ID가 아닌 첫 경로
  const RESERVED = new Set(['directory', 'videos', 'settings', 'search', 'downloads', 'p', 'categories', 'browse', 'following', 'subscriptions', 'inventory', 'wallet', 'drops', 'turbo', 'jobs', 'login', 'signup']);

  function make(type, id) {
    if (!type || !id || !RE[keyOf(type)].test(id)) return null;
    if (type === 'soop' || type === 'chzzk' || type === 'twitch' || type === 'kick') id = id.toLowerCase();
    return { type, id };
  }

  function keyOf(type) {
    return { yt: 'ytVideo', ytc: 'ytChannel', yth: 'ytHandle' }[type] || type;
  }

  function parseStream(input) {
    let s = String(input || '').trim();
    if (!s) return null;

    // 줄임 표기: yt:ID, soop:ID, chzzk:ID …
    const pre = s.match(/^(yt|ytc|yth|soop|chzzkq|chzzk|twitch|kick):(.+)$/i);
    if (pre && !/^https?:/i.test(s)) return make(pre[1].toLowerCase(), pre[2].replace(/^@/, '').trim());

    if (RE.chzzk.test(s)) return make('chzzk', s);
    if (RE.ytChannel.test(s)) return make('ytc', s);
    if (/^@/.test(s)) return make('yth', s.slice(1));

    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    let u;
    try { u = new URL(s); } catch (e) { return null; }
    const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
    const parts = u.pathname.split('/').filter(Boolean).map(safeDecode);
    const p0 = parts[0] || '';

    // 유튜브
    if (host === 'youtu.be') return make('yt', p0);
    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      const v = u.searchParams.get('v');
      if (v) return make('yt', v);
      if (p0 === 'embed' && parts[1] === 'live_stream') return make('ytc', u.searchParams.get('channel'));
      if (['live', 'shorts', 'embed', 'v'].includes(p0) && parts[1]) return make('yt', parts[1]);
      if (p0 === 'channel') return make('ytc', parts[1]);
      if (p0.startsWith('@')) return make('yth', p0.slice(1));
      return null;
    }

    // SOOP (예전 아프리카TV 주소 포함)
    if (/(^|\.)sooplive\.(com|co\.kr)$/.test(host) || /(^|\.)afreecatv\.com$/.test(host)) {
      const sub = host.split('.')[0];
      if (sub === 'vod') return null; // 다시보기는 아직 지원하지 않음
      let id = '';
      if (p0 === 'station') id = parts[1];
      else if (['play', 'ch', 'bj'].includes(sub)) id = p0;
      return make('soop', id);
    }

    // 치지직
    if (host === 'chzzk.naver.com') {
      if (p0 === 'search') return make('chzzkq', (u.searchParams.get('query') || '').trim());
      return make('chzzk', p0 === 'live' ? parts[1] : p0);
    }

    // 트위치
    if (host === 'twitch.tv' || host === 'player.twitch.tv') {
      const id = host === 'player.twitch.tv' ? u.searchParams.get('channel') : p0;
      if (!id || RESERVED.has(id.toLowerCase())) return null;
      return make('twitch', id);
    }

    // 킥
    if (host === 'kick.com' || host === 'player.kick.com') {
      if (!p0 || RESERVED.has(p0.toLowerCase())) return null;
      return make('kick', p0);
    }

    return null;
  }

  // 붙여넣은 글을 주소 여러 개로 나눕니다. 한 줄 입력칸은 줄바꿈을 지워서
  // 주소가 붙어 들어오므로 "https://" 앞에서도 끊습니다.
  function splitInput(text) {
    return String(text || '')
      .split(/[\s,]+|(?=https?:\/\/)/i)
      .map((x) => x.trim())
      .filter(Boolean);
  }

  function safeDecode(x) {
    try { return decodeURIComponent(x); } catch (e) { return x; }
  }

  const api = { parseStream, splitInput, PLATFORM };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MV = api;
})(typeof self !== 'undefined' ? self : this);
