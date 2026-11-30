/* 채팅 패널. 치지직은 채팅 서버에 직접 연결해서 그리고, 유튜브·트위치는 공식 채팅 창을 띄웁니다. */
(function () {
  'use strict';

  const NICK_COLORS = ['#e7c3f2', '#9fd8ff', '#ffd59a', '#a8f0c6', '#ffb3c1', '#c9c1ff', '#f6e58d', '#9be7e1'];
  const MAX_LINES = 300;

  window.MVChat = function createChat(root, deps) {
    const body = root.querySelector('.chat-body');
    let cur = null; // { key, cleanup }
    const retries = new Map();

    const isCurrent = (job) => cur === job;

    function clear() {
      if (cur && cur.cleanup) cur.cleanup();
      cur = null;
      body.replaceChildren();
    }

    function note(job, title, text, ch, retry) {
      if (!isCurrent(job)) return;
      const box = document.createElement('div');
      box.className = 'chat-note';
      const s = document.createElement('strong');
      s.textContent = title;
      box.append(s);
      if (text) {
        const p = document.createElement('p');
        p.textContent = text;
        box.append(p);
      }
      const row = document.createElement('div');
      row.className = 'row';
      if (retry) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = '다시 연결';
        b.addEventListener('click', () => { cur = null; show(ch, true); });
        row.append(b);
      }
      if (ch) {
        const a = document.createElement('a');
        a.href = deps.sourceUrl(ch);
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = '원래 사이트에서 열기';
        row.append(a);
      }
      if (row.children.length) box.append(row);
      body.replaceChildren(box);
    }

    function loading(job, text) {
      if (!isCurrent(job)) return;
      const box = document.createElement('div');
      box.className = 'chat-note';
      box.innerHTML = '<div class="spin"></div><p></p>';
      box.querySelector('p').textContent = text;
      body.replaceChildren(box);
    }

    function frame(job, src, title) {
      if (!isCurrent(job)) return;
      const f = document.createElement('iframe');
      f.src = src;
      f.title = title;
      f.referrerPolicy = 'strict-origin-when-cross-origin';
      body.replaceChildren(f);
    }

    function ytChatUrl(videoId) {
      const host = location.hostname || 'localhost';
      return `https://www.youtube.com/live_chat?v=${videoId}&embed_domain=${encodeURIComponent(host)}&dark_theme=1`;
    }

    // ch: { type, id, name } 또는 null
    function show(ch, force) {
      const key = ch ? ch.type + ':' + ch.id : '';
      if (!force && cur && cur.key === key) return;
      clear();
      const job = { key, cleanup: null };
      cur = job;
      if (!ch) return note(job, '채팅할 방송이 없어요', '방송을 켜면 여기에 채팅이 나와요.');

      switch (ch.type) {
        case 'chzzk': return chzzk(job, ch);
        case 'yt': return frame(job, ytChatUrl(ch.id), '유튜브 채팅');
        case 'ytc':
        case 'yth': return youtubeChannel(job, ch);
        case 'twitch': {
          const ps = deps.parents().map((h) => 'parent=' + encodeURIComponent(h)).join('&');
          return frame(job, `https://www.twitch.tv/embed/${ch.id}/chat?darkpopout&${ps}`, '트위치 채팅');
        }
        case 'soop':
          return note(job, 'SOOP 채팅은 방송 화면 안에서 볼 수 있어요',
            'SOOP은 채팅만 따로 띄우는 방법을 열어 두지 않았어요. 방송 화면 안의 채팅 버튼으로 켜고 끌 수 있어요.', ch);
        case 'kick':
          return note(job, '킥 채팅은 원래 사이트에서 봐 주세요', '', ch);
        case 'chzzkq':
          return note(job, '채널을 찾는 중이에요', '치지직 채널을 찾으면 채팅이 연결돼요.');
      }
      return undefined;
    }

    async function youtubeChannel(job, ch) {
      loading(job, '지금 하는 라이브를 찾는 중…');
      const q = ch.type === 'yth' ? 'handle=' + encodeURIComponent(ch.id) : 'channel=' + ch.id;
      const r = await deps.api(`/api/youtube/resolve?${q}&live=1`);
      if (!isCurrent(job)) return;
      if (r.noBackend) return note(job, '유튜브 채널 채팅은 서버가 필요해요', '라이브 영상 주소(watch?v=…)로 넣으면 서버 없이도 채팅이 나와요.', ch);
      const vid = r.data && r.data.videoId;
      if (!vid) return note(job, '지금 라이브 중인 영상을 찾지 못했어요', '', ch, true);
      frame(job, ytChatUrl(vid), '유튜브 채팅');
    }

    /* ---------- 치지직 채팅 ---------- */

    async function chzzk(job, ch) {
      loading(job, '채팅에 연결하는 중…');
      // 웹소켓이 막힌 환경이었으면 처음부터 서버 스트림(SSE)으로
      let useSSE = !!(deps.preferSSE && deps.preferSSE());
      let cid = null;
      let token = null;
      if (!useSSE) {
        const r = await deps.api(`/api/chzzk/${ch.id}/chat-token`);
        if (!isCurrent(job)) return;
        if (r.noBackend) return note(job, '치지직 채팅은 서버가 필요해요', 'README의 방법대로 서버와 함께 열어 주세요.', ch);
        const d = r.data || {};
        const why = failText(d.error);
        if (why) return note(job, why[0], why[1], ch, why[2]);
        if (!r.ok || !d.chatChannelId || !d.accessToken) return note(job, '채팅에 연결하지 못했어요', '잠시 뒤 다시 시도해 주세요.', ch, true);
        cid = d.chatChannelId;
        token = d.accessToken;
      }

      const list = document.createElement('div');
      list.className = 'chat-list';
      list.setAttribute('role', 'log');
      list.setAttribute('aria-live', 'off');
      const jump = document.createElement('button');
      jump.type = 'button';
      jump.className = 'jump';
      jump.textContent = '새 채팅 보기';
      jump.hidden = true;
      jump.addEventListener('click', () => { list.scrollTop = list.scrollHeight; jump.hidden = true; });
      body.replaceChildren(list, jump);

      let stick = true;
      list.addEventListener('scroll', () => {
        stick = list.scrollTop + list.clientHeight >= list.scrollHeight - 40;
        if (stick) jump.hidden = true;
      });

      let ws = null;
      let es = null;
      let ping = null;
      let stopped = false;
      let connected = false;
      let everConnected = false;
      let connectTimer = null;
      const seen = new Set(); // 다시 연결되면 최근 채팅이 또 오므로 같은 메시지는 건너뜀
      const seenOrder = [];

      const send = (o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };

      function line(cls, build) {
        const el = document.createElement('div');
        el.className = 'm' + (cls ? ' ' + cls : '');
        build(el);
        list.append(el);
        while (list.childElementCount > MAX_LINES) list.firstElementChild.remove();
        if (stick) list.scrollTop = list.scrollHeight;
        else jump.hidden = false;
      }

      function sys(text) { line('sys', (el) => { el.textContent = text; }); }

      function add(raw) {
        if (!raw || typeof raw !== 'object') return;
        const type = raw.msgTypeCode != null ? raw.msgTypeCode : raw.messageTypeCode;
        const text = String(raw.msg != null ? raw.msg : (raw.content != null ? raw.content : ''));
        const hidden = (raw.msgStatusType || raw.messageStatusType) === 'HIDDEN';
        const prof = parse(raw.profile) || {};
        const ex = parse(raw.extras) || {};
        if (type === 30) return; // 시스템 메시지
        const uid = String(prof.userIdHash || raw.uid || raw.userId || '');
        const time = raw.msgTime || raw.messageTime;
        if (time) {
          const k = time + '|' + uid + '|' + text.slice(0, 30);
          if (seen.has(k)) return;
          seen.add(k);
          seenOrder.push(k);
          if (seenOrder.length > 600) seen.delete(seenOrder.shift());
        }
        const isDon = type === 10;
        const nick = isDon && ex.isAnonymous ? '익명' : String(prof.nickname || '알 수 없음');
        const color = NICK_COLORS[[...(uid || nick)].reduce((a, c) => a + c.charCodeAt(0), 0) % NICK_COLORS.length];

        line(isDon ? 'don' : (hidden ? 'hidden' : ''), (el) => {
          if (isDon && ex.payAmount) {
            const amt = document.createElement('span');
            amt.className = 'amt';
            amt.textContent = Number(ex.payAmount).toLocaleString('ko-KR') + '치즈 후원';
            el.append(amt);
          }
          const role = prof.userRoleCode;
          if (role === 'streamer' || (role && role.includes('manager'))) {
            const r2 = document.createElement('span');
            r2.className = 'role';
            r2.textContent = role === 'streamer' ? '방장' : '매니저';
            el.append(r2);
          }
          const b = document.createElement('b');
          b.style.color = color;
          b.textContent = nick;
          el.append(b);
          if (hidden) { el.append('가려진 메시지예요'); return; }
          appendWithEmojis(el, text, ex.emojis);
        });
      }

      function onMessage(data) {
        const m = parse(data);
        if (!m) return;
        switch (m.cmd) {
          case 0: send({ ver: '2', cmd: 10000 }); break; // 서버 ping → pong (SSE일 땐 서버가 대신 함)
          case 10100: { // 연결됨 → 최근 채팅 요청
            connected = true;
            clearTimeout(connectTimer);
            if (ws) send({ ver: '2', cmd: 5101, svcid: 'game', cid, sid: m.bdy && m.bdy.sid, tid: 2, bdy: { recentMessageCount: 50 } });
            if (!everConnected) sys('채팅에 연결됐어요');
            everConnected = true;
            retries.set(ch.id, 0);
            break;
          }
          case 15101: ((m.bdy && m.bdy.messageList) || []).forEach(add); break;
          case 93101:
          case 93102: (Array.isArray(m.bdy) ? m.bdy : []).forEach(add); break;
          default: break;
        }
      }

      // 1) 브라우저에서 치지직 채팅 서버로 바로
      function openDirect() {
        connected = false;
        let done = false;
        const n = (Math.abs([...cid].reduce((a, c) => a + c.charCodeAt(0), 0)) % 9) + 1;
        const sock = (() => { try { return new WebSocket(`wss://kr-ss${n}.chat.naver.com/chat`); } catch (e) { return null; } })();
        ws = sock;
        const end = () => {
          if (done) return;
          done = true;
          clearTimeout(connectTimer);
          clearInterval(ping);
          if (stopped || !isCurrent(job)) return;
          if (!connected) { // 처음부터 안 붙으면 서버 스트림으로
            ws = null;
            if (deps.rememberSSE) deps.rememberSSE();
            openSSE();
            return;
          }
          reconnect();
        };
        if (!sock) { end(); return; }
        sock.addEventListener('open', () => {
          send({ ver: '2', cmd: 100, svcid: 'game', cid, tid: 1, bdy: { uid: null, devType: 2001, accTkn: token, auth: 'READ' } });
          ping = setInterval(() => send({ ver: '2', cmd: 0 }), 20000);
        });
        sock.addEventListener('message', (e) => onMessage(e.data));
        sock.addEventListener('close', end);
        // 연결 확인(10100)이 8초 안에 안 오면 다른 길로
        connectTimer = setTimeout(() => { if (!connected) { try { sock.close(); } catch (e) { /* 무시 */ } end(); } }, 8000);
      }

      // 2) 우리 서버가 대신 받아서 일반 HTTP 스트림으로 (끊기면 브라우저가 알아서 다시 연결)
      function openSSE() {
        connected = false;
        try {
          es = new EventSource(`/api/chzzk-chat-sse?id=${encodeURIComponent(ch.id)}`);
        } catch (e) {
          es = null;
        }
        if (!es) { note(job, '채팅에 연결하지 못했어요', '이 브라우저에서는 채팅을 받을 수 없어요.', ch); return; }
        es.addEventListener('message', (e) => onMessage(e.data));
        es.addEventListener('fail', (e) => {
          es.close();
          const d = parse(e.data) || {};
          const why = failText(d.error) || ['채팅에 연결하지 못했어요', '잠시 뒤 다시 연결해 주세요.', true];
          note(job, why[0], why[1], ch, why[2]);
        });
        connectTimer = setTimeout(() => {
          if (connected || stopped || !isCurrent(job)) return;
          es.close();
          note(job, '채팅에 연결하지 못했어요', '잠시 뒤 다시 연결해 주세요.', ch, true);
        }, 20000);
      }

      function reconnect() {
        const tries = (retries.get(ch.id) || 0) + 1;
        retries.set(ch.id, tries);
        if (tries > 5) { note(job, '채팅 연결이 끊겼어요', '네트워크를 확인하고 다시 연결해 주세요.', ch, true); return; }
        sys('연결이 끊겨서 다시 연결하는 중…');
        // 토큰이 만료됐을 수 있으니 처음부터 다시
        setTimeout(() => { if (isCurrent(job)) { cur = null; show(ch, true); } }, Math.min(15000, 1500 * tries));
      }

      job.cleanup = () => {
        stopped = true;
        clearInterval(ping);
        clearTimeout(connectTimer);
        if (ws) { try { ws.close(); } catch (e) { /* 무시 */ } }
        if (es) es.close();
      };
      if (useSSE) openSSE(); else openDirect();
    }

    return { show, stop: clear };
  };

  // 서버가 알려 준 실패 이유 → [제목, 설명, 다시 연결 버튼]
  function failText(code) {
    if (code === 'adult') return ['연령 제한 방송이라 채팅을 볼 수 없어요', '로그인이 필요한 방송이에요.', false];
    if (code === 'no_chat') return ['채팅방을 찾지 못했어요', '방송을 한 적이 없거나 채팅이 꺼져 있을 수 있어요.', true];
    if (code) return ['채팅에 연결하지 못했어요', '잠시 뒤 다시 시도해 주세요.', true];
    return null;
  }

  function parse(x) {
    if (x == null) return null;
    if (typeof x === 'object') return x;
    try { return JSON.parse(x); } catch (e) { return null; }
  }

  // "{:이모티콘이름:}" 을 이미지로 바꿔서 붙입니다. 글자는 모두 textContent로만 넣습니다.
  function appendWithEmojis(el, text, emojis) {
    const map = emojis && typeof emojis === 'object' ? emojis : {};
    const re = /\{:([^:{}]+):\}/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) el.append(text.slice(last, m.index));
      const url = map[m[1]];
      if (typeof url === 'string' && /^https:\/\//.test(url)) {
        const img = document.createElement('img');
        img.src = url;
        img.alt = m[1];
        img.loading = 'lazy';
        el.append(img);
      } else {
        el.append(m[0]);
      }
      last = re.lastIndex;
    }
    if (last < text.length) el.append(text.slice(last));
  }
})();
