/*
 * 멀티뷰 서버 (Cloudflare Worker)
 * - /api/... 는 아래에서 처리하고, 나머지 주소는 public/ 폴더의 파일을 그대로 돌려줍니다.
 * - 브라우저가 치지직·SOOP·유튜브 API를 직접 부르면 CORS에 막히므로 여기서 대신 불러 줍니다.
 * - 영상 자체는 여기를 거치지 않고 각 시청자의 브라우저가 플랫폼에서 직접 받습니다.
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const RE = {
  chzzk: /^[0-9a-f]{32}$/,
  chatCid: /^[A-Za-z0-9_-]{2,40}$/,
  soop: /^[a-z0-9_]{2,40}$/,
  ytChannel: /^UC[\w-]{22}$/,
  ytHandle: /^[\p{L}\p{N}._-]{1,100}$/u,
};

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (!p.startsWith('/api/')) return env.ASSETS.fetch(req);

    try {
      let m;
      if (p === '/api/health') return json({ ok: true });
      if ((m = p.match(/^\/api\/chzzk\/([0-9a-f]{32})$/))) return json(await chzzkLive(m[1]));
      if ((m = p.match(/^\/api\/chzzk\/([0-9a-f]{32})\/chat-token$/))) return json(await chzzkChatToken(m[1]));
      if (p === '/api/chzzk-search') return json(await chzzkSearch(url.searchParams.get('q')), 200, 60);
      if (p === '/api/chzzk-lives') return json(await chzzkLives(), 200, 60);
      if (p === '/api/soop-search') return json(await soopSearch(url.searchParams.get('q')), 200, 60);
      if (p === '/api/chzzk-chat-sse') return chzzkChatSSE(url);
      if ((m = p.match(/^\/api\/soop\/([A-Za-z0-9_]{2,40})$/))) return json(await soopLive(m[1].toLowerCase()), 200, 30);
      if (p === '/api/youtube/resolve') return json(await ytResolve(url.searchParams), 200, 60);
      return json({ error: 'not_found' }, 404);
    } catch (e) {
      return json({ error: 'upstream', message: String((e && e.message) || e) }, 502);
    }
  },
};

function json(data, status = 200, maxAge = 0) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': maxAge && status === 200 ? `public, max-age=${maxAge}` : 'no-store',
    },
  });
}

async function getJson(url, init = {}) {
  const r = await fetch(url, { ...init, headers: { 'User-Agent': UA, Accept: 'application/json', ...(init.headers || {}) } });
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).hostname}`);
  return r.json();
}

async function getText(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ko-KR,ko;q=0.9', Cookie: 'SOCS=CAI; CONSENT=YES+1' } });
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).hostname}`);
  return r.text();
}

/* ---------- 치지직 ---------- */

async function chzzkDetail(id) {
  const j = await getJson(`https://api.chzzk.naver.com/service/v3/channels/${id}/live-detail`, { cf: { cacheTtl: 10, cacheEverything: true } });
  return { c: (j && j.content) || null, code: j && j.code, message: (j && j.message) || null };
}

export async function chzzkLive(id) {
  const { c, code, message } = await chzzkDetail(id);
  if (!c) return { live: false, name: null, title: null, hls: null, status: null, code: code != null ? code : null, message };
  let hls = null;
  try {
    const pb = JSON.parse(c.livePlaybackJson || 'null');
    const media = (pb && pb.media) || [];
    const pick = media.find((x) => x.mediaId === 'HLS') || media.find((x) => x.mediaId === 'LLHLS') || media[0];
    hls = pick && typeof pick.path === 'string' ? pick.path : null;
  } catch (e) {
    hls = null;
  }
  return {
    live: c.status === 'OPEN',
    name: (c.channel && c.channel.channelName) || null,
    title: c.liveTitle || null,
    adult: !!c.adult,
    viewers: c.concurrentUserCount != null ? c.concurrentUserCount : null,
    hls,
    status: c.status || null,
    playback: !!c.livePlaybackJson,
  };
}

export async function chzzkChatToken(id) {
  const { c } = await chzzkDetail(id);
  const cid = c && c.chatChannelId;
  if (!cid || !RE.chatCid.test(cid)) return { error: 'no_chat' };
  const j = await getJson(`https://comm-api.game.naver.com/nng_main/v1/chats/access-token?channelId=${encodeURIComponent(cid)}&chatType=STREAMING`);
  if (j && j.code === 42601) return { error: 'adult' };
  const tk = j && j.content && j.content.accessToken;
  if (!tk) return { error: 'no_token' };
  return { chatChannelId: cid, accessToken: tk };
}

export async function chzzkSearch(q) {
  q = String(q || '').trim().slice(0, 40);
  if (!q) return { channels: [] };
  const j = await getJson(`https://api.chzzk.naver.com/service/v1/search/channels?keyword=${encodeURIComponent(q)}&offset=0&size=12&withFirstChannelContent=false`, { cf: { cacheTtl: 60, cacheEverything: true } });
  const data = (j && j.content && j.content.data) || [];
  const channels = [];
  for (const d of data) {
    const ch = (d && d.channel) || d;
    if (!ch || !RE.chzzk.test(ch.channelId || '')) continue;
    channels.push({
      id: ch.channelId,
      name: String(ch.channelName || ''),
      image: typeof ch.channelImageUrl === 'string' && ch.channelImageUrl.startsWith('https://') ? ch.channelImageUrl : null,
      verified: !!ch.verifiedMark,
      followers: typeof ch.followerCount === 'number' ? ch.followerCount : null,
      live: !!ch.openLive,
    });
  }
  return { channels };
}

// 지금 방송 중인 인기 채널 (연령 제한 방송은 빼고)
export async function chzzkLives() {
  const j = await getJson('https://api.chzzk.naver.com/service/v1/lives?size=20&sortType=POPULAR', { cf: { cacheTtl: 60, cacheEverything: true } });
  const data = (j && j.content && j.content.data) || [];
  const channels = [];
  for (const d of data) {
    const ch = d && d.channel;
    if (!ch || !RE.chzzk.test(ch.channelId || '') || d.adult) continue;
    channels.push({
      id: ch.channelId,
      name: String(ch.channelName || ''),
      image: typeof ch.channelImageUrl === 'string' && ch.channelImageUrl.startsWith('https://') ? ch.channelImageUrl : null,
      verified: !!ch.verifiedMark,
      live: true,
      title: String(d.liveTitle || '').slice(0, 80),
      viewers: typeof d.concurrentUserCount === 'number' ? d.concurrentUserCount : null,
    });
  }
  return { channels };
}

// 브라우저가 치지직 채팅 서버에 바로 붙지 못할 때(웹소켓이 막힌 네트워크 등) 쓰는 길.
// 서버가 채팅 서버에 붙어서 받은 메시지를 일반 HTTP 스트림(SSE)으로 흘려보냅니다.
function chzzkChatSSE(url) {
  const id = url.searchParams.get('id') || '';
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  let open = true;
  let ws = null;
  let ping = null;
  let keepAlive = null;
  const cleanup = () => {
    if (!open) return;
    open = false;
    clearInterval(ping);
    clearInterval(keepAlive);
    try { if (ws) ws.close(); } catch (e) { /* 이미 닫힘 */ }
    writer.close().catch(() => {});
  };
  const write = (text) => {
    if (!open) return;
    writer.write(enc.encode(text)).catch(cleanup); // 시청자가 창을 닫으면 여기서 정리
  };
  const fail = (error) => { write(`event: fail\ndata: ${JSON.stringify({ error })}\n\n`); cleanup(); };

  (async () => {
    write('retry: 3000\n\n');
    if (!RE.chzzk.test(id)) return fail('bad_request');
    let tk;
    try { tk = await chzzkChatToken(id); } catch (e) { return fail('upstream'); }
    if (!tk.accessToken) return fail(tk.error || 'no_token');
    const cid = tk.chatChannelId;
    const n = (Math.abs([...cid].reduce((a, c) => a + c.charCodeAt(0), 0)) % 9) + 1;
    let up;
    try {
      up = await fetch(`https://kr-ss${n}.chat.naver.com/chat`, { headers: { Upgrade: 'websocket', 'User-Agent': UA, Origin: 'https://chzzk.naver.com' } });
    } catch (e) { return fail('upstream'); }
    ws = up.webSocket;
    if (!ws) return fail('upstream');
    ws.accept();
    ws.addEventListener('message', (e) => {
      const d = typeof e.data === 'string' ? e.data : '';
      if (/"cmd":0[,}]/.test(d)) { try { ws.send('{"ver":"2","cmd":10000}'); } catch (err) { cleanup(); } return; }
      if (d.includes('"cmd":10100')) {
        let sid = null;
        try { sid = JSON.parse(d).bdy.sid; } catch (err) { sid = null; }
        try { ws.send(JSON.stringify({ ver: '2', cmd: 5101, svcid: 'game', cid, sid, tid: 2, bdy: { recentMessageCount: 50 } })); } catch (err) { cleanup(); }
      }
      if (/"cmd":(10100|15101|93101|93102)\b/.test(d)) write(`data: ${d.replace(/[\r\n]+/g, ' ')}\n\n`);
    });
    ws.addEventListener('close', cleanup);
    ws.addEventListener('error', cleanup);
    ws.send(JSON.stringify({ ver: '2', cmd: 100, svcid: 'game', cid, tid: 1, bdy: { uid: null, devType: 2001, accTkn: tk.accessToken, auth: 'READ' } }));
    ping = setInterval(() => { try { ws.send('{"ver":"2","cmd":0}'); } catch (err) { cleanup(); } }, 20000);
    keepAlive = setInterval(() => write(': ka\n\n'), 15000);
  })();

  return new Response(readable, {
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/* ---------- SOOP (방송 중인지와 이름만) ---------- */

export async function soopLive(id) {
  if (!RE.soop.test(id)) return { error: 'bad_request' };
  let lastErr = null;
  for (const host of ['live.sooplive.com', 'live.sooplive.co.kr']) {
    try {
      const r = await fetch(`https://${host}/afreeca/player_live_api.php?bjid=${id}`, {
        method: 'POST',
        headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ bid: id, type: 'live', player_type: 'html5' }).toString(),
      });
      if (!r.ok) { lastErr = new Error(`HTTP ${r.status}`); continue; }
      const j = await r.json();
      const c = j && j.CHANNEL;
      if (!c) continue;
      return { live: Number(c.RESULT) === 1, name: c.BJNICK || null, title: c.TITLE || null };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('soop_unavailable');
}

// 아프리카(SOOP) 방송인 이름 검색
export async function soopSearch(q) {
  q = String(q || '').trim().slice(0, 40);
  if (!q) return { channels: [] };
  const url = `https://sch.sooplive.co.kr/api.php?m=bjSearch&v=3.0&szOrder=score&szKeyword=${encodeURIComponent(q)}&nPageNo=1&nListCnt=12`;
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', Referer: 'https://www.sooplive.co.kr/' }, cf: { cacheTtl: 60, cacheEverything: true } });
  if (!r.ok) throw new Error(`HTTP ${r.status} from sch.sooplive.co.kr`);
  const j = JSON.parse(await r.text());
  const channels = [];
  for (const d of (j && j.DATA) || []) {
    const id = String((d && d.user_id) || '').toLowerCase();
    if (!RE.soop.test(id)) continue;
    const logo = typeof d.station_logo === 'string' && d.station_logo.startsWith('https://') ? d.station_logo : null;
    const fans = parseInt(d.favorite_cnt, 10);
    channels.push({ id, name: String(d.user_nick || id), image: logo, verified: false, followers: Number.isFinite(fans) ? fans : null, live: !!d.broad_no });
  }
  return { channels };
}

/* ---------- 유튜브: @핸들 → 채널 ID, 채널 → 지금 라이브 영상 ID ---------- */

export async function ytResolve(sp) {
  const handle = sp.get('handle');
  const channel = sp.get('channel');
  let channelId = null;
  if (handle) {
    if (!RE.ytHandle.test(handle)) return { error: 'bad_request' };
    const html = await getText(`https://www.youtube.com/@${encodeURIComponent(handle)}`);
    const m = html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/)
      || html.match(/"externalId":"(UC[\w-]{22})"/)
      || html.match(/"channelId":"(UC[\w-]{22})"/);
    channelId = m ? m[1] : null;
  } else if (channel && RE.ytChannel.test(channel)) {
    channelId = channel;
  } else {
    return { error: 'bad_request' };
  }
  let videoId = null;
  if (channelId && sp.get('live') === '1') {
    const html = await getText(`https://www.youtube.com/channel/${channelId}/live`);
    const m = html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})"/);
    videoId = m ? m[1] : null;
  }
  return { channelId, videoId };
}
