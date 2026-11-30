{
  'use strict';

  const { parseStream, splitInput, PLATFORM } = window.MV;
  const $ = (s, r = document) => r.querySelector(s);
  const STORE = 'multiview:v2';
  const PREFS = 'multiview:prefs';
  const MAX_ON = 12;
  const GAP = 6;
  const isWeb = /^https?:$/.test(location.protocol);

  // 처음 들어온 사람은 내 방송·즐겨찾기가 비어 있는 상태로 시작해요.
  const DEFAULTS = [];
  const DEFAULT_FAVS = [];
  // 즐겨찾기 기능이 생기기 전부터 쓰던 브라우저(저장된 화면은 있는데 즐겨찾기 기록이 없는 경우)는
  // 그때 기본으로 들어 있던 즐겨찾기를 그대로 보여 줘요.
  const LEGACY_FAVS = [
    { type: 'chzzk', id: 'aedecd121e2cf471fd8510f980cac8b1', name: '운타라' },
    { type: 'soop', id: 'leesh2148', name: '고전파0' },
  ];
  const hadState = (() => { try { return !!localStorage.getItem(STORE); } catch (e) { return false; } })();
  const MAX_FAVS = 60;
  const PLAT_NAME = { chzzk: '치지직', soop: '아프리카(SOOP)' };

  const ICON = {
    main: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>',
    unmain: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>',
    chat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>',
    open: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
    off: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v8M6.3 6.3a8 8 0 1 0 11.4 0"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>',
    muted: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9.5l4 5M21 9.5l-4 5"/></svg>',
    down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
    star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z"/></svg>',
    sound: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 9a4.5 4.5 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11"/></svg>',
  };

  // 화면 상태. 이것 하나가 바뀔 때마다 브라우저 기록에 남아서 뒤로가기로 돌아갈 수 있습니다.
  let S = { view: 'home', channels: [], main: null, share: 0.8, chat: true, chatKey: null };
  let idx = 0; // 이 사이트 안에서 몇 번째 기록인지
  const tiles = new Map(); // key → 타일
  const liveInfo = new Map(); // key → { live, title, at }
  const pendingFail = new Map(); // 치지직 이름 검색 실패 이유
  const keyOf = (c) => c.type + ':' + c.id;
  const active = () => S.channels.filter((c) => c.on);
  const canVolume = (type) => type === 'chzzk' || type === 'yt' || type === 'ytc' || type === 'yth';
  const isYT = (type) => type === 'yt' || type === 'ytc' || type === 'yth';
  // 계정(로그인) 상태. 아래 저장 함수들이 쓰니까 먼저 선언해 둬요. 자세한 건 '계정' 부분에.
  let account = null; // { username, email }
  let applyingRemote = false; // 계정에서 받은 데이터를 적용하는 중이면 다시 올리지 않게
  let syncTimer = 0;
  let lastPushed = null;
  let syncState = { u: null, at: 0, dirty: false };
  let prefs = loadPrefs();
  // 즐겨찾기 기록이 아직 없으면 지금 상태(처음 온 사람은 빈 목록)를 바로 저장해서, 다음에 열어도 똑같이 보이게
  try { const raw = JSON.parse(localStorage.getItem(PREFS) || '{}'); if (!Array.isArray(raw.favs)) savePrefs(); } catch (e) { savePrefs(); }

  function displayName(c) {
    if (c.name) return c.name;
    if (c.type === 'yt') return '유튜브 영상';
    if (c.type === 'yth') return '@' + c.id;
    if (c.type === 'chzzk') return '치지직 채널';
    return c.id;
  }

  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(PREFS) || '{}');
      return { vol: p.vol || {}, found: p.found || {}, sse: !!p.sse, plat: p.plat === 'soop' ? 'soop' : 'chzzk', favs: cleanFavs(p.favs), alt: cleanAlt(p.alt) };
    } catch (e) {
      return { vol: {}, found: {}, sse: false, plat: 'chzzk', favs: cleanFavs(null), alt: {} };
    }
  }
  // 방송인별 '오프라인일 때 볼 영상' 설정. { 'chzzk:…': { mode: 'vod'|'yt'|'off', yt: {id,name,…}, pick: {kind,id,title} } }
  function cleanAlt(o) {
    const out = {};
    if (!o || typeof o !== 'object') return out;
    for (const k of Object.keys(o).slice(0, 100)) {
      const a = o[k] || {};
      const mode = ['vod', 'yt', 'off'].includes(a.mode) ? a.mode : 'vod';
      const yt = a.yt && /^UC[\w-]{22}$/.test(a.yt.id || '') ? { id: a.yt.id, name: String(a.yt.name || '').slice(0, 80), handle: a.yt.handle ? String(a.yt.handle).slice(0, 80) : null, subs: a.yt.subs ? String(a.yt.subs).slice(0, 40) : null, thumb: /^https:\/\//.test(a.yt.thumb || '') ? a.yt.thumb : null, auto: !!a.yt.auto } : null;
      const pick = a.pick && ['vod', 'yt'].includes(a.pick.kind) && /^[\w-]{1,20}$/.test(a.pick.id || '') ? { kind: a.pick.kind, id: a.pick.id, title: String(a.pick.title || '').slice(0, 120) } : null;
      out[k] = { mode, yt, pick };
    }
    return out;
  }
  // 저장된 즐겨찾기를 믿을 수 있는 모양으로. 처음이면 기본 즐겨찾기.
  function cleanFavs(list) {
    if (!Array.isArray(list)) return (hadState ? LEGACY_FAVS : DEFAULT_FAVS).map((f) => ({ ...f }));
    const out = [];
    const seen = new Set();
    for (const f of list) {
      const it = f && parseStream(f.type + ':' + f.id);
      if (!it || it.type === 'chzzkq' || seen.has(keyOf(it))) continue;
      seen.add(keyOf(it));
      out.push({ type: it.type, id: it.id, name: typeof f.name === 'string' ? f.name.slice(0, 60) : null });
      if (out.length >= MAX_FAVS) break;
    }
    return out;
  }
  function savePrefs() {
    try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch (e) { /* 저장 불가 */ }
    markDirty();
  }

  /* ---------- 주소 ---------- */

  function parents() {
    const hs = new Set();
    if (location.hostname) hs.add(location.hostname);
    try { for (const o of location.ancestorOrigins || []) hs.add(new URL(o).hostname); } catch (e) { /* 무시 */ }
    return [...hs];
  }

  function ytParams() {
    const p = new URLSearchParams({ autoplay: '1', mute: '1', playsinline: '1', enablejsapi: '1', rel: '0' });
    if (isWeb) p.set('origin', location.origin);
    return p.toString();
  }

  function embedUrl(c, channelId) {
    switch (c.type) {
      case 'yt': return `https://www.youtube.com/embed/${c.id}?${ytParams()}`;
      case 'ytc':
      case 'yth': return `https://www.youtube.com/embed/live_stream?channel=${channelId || c.id}&${ytParams()}`;
      case 'soop': return `https://play.sooplive.com/${c.id}/embed`;
      case 'twitch': return `https://player.twitch.tv/?channel=${c.id}&${parents().map((h) => 'parent=' + encodeURIComponent(h)).join('&')}&muted=true&autoplay=true`;
      case 'kick': return `https://player.kick.com/${c.id}?muted=true&autoplay=true`;
    }
    return '';
  }

  function sourceUrl(c) {
    switch (c.type) {
      case 'yt': return `https://www.youtube.com/watch?v=${c.id}`;
      case 'ytc': return `https://www.youtube.com/channel/${c.id}/live`;
      case 'yth': return `https://www.youtube.com/@${encodeURIComponent(c.id)}/live`;
      case 'soop': return `https://www.sooplive.com/station/${c.id}`;
      case 'chzzk': return `https://chzzk.naver.com/live/${c.id}`;
      case 'chzzkq': return `https://chzzk.naver.com/search?query=${encodeURIComponent(c.id)}`;
      case 'twitch': return `https://www.twitch.tv/${c.id}`;
      case 'kick': return `https://kick.com/${c.id}`;
    }
    return '#';
  }

  // 서버 호출. 서버 없이 정적 파일만 올리면 JSON이 아닌 응답이 오므로 그걸로 구분합니다.
  async function api(path) {
    if (!isWeb) return { noBackend: true };
    try {
      const r = await fetch(path, { headers: { accept: 'application/json' } });
      const ct = r.headers.get('content-type') || '';
      if (!ct.includes('application/json')) return { noBackend: true };
      return { ok: r.ok, data: await r.json() };
    } catch (e) {
      return { netError: true };
    }
  }

  /* ---------- 상태 저장과 브라우저 기록 ---------- */

  function snapshot() {
    return {
      view: S.view,
      channels: S.channels.map((c) => ({ type: c.type, id: c.id, name: c.name || null, on: !!c.on })),
      main: S.main,
      share: S.share,
      chat: S.chat,
      chatKey: S.chatKey,
    };
  }

  function applySnapshot(s) {
    const chans = [];
    for (const c of (s && s.channels) || []) {
      const it = parseStream(c.type + ':' + c.id);
      if (!it) continue;
      chans.push({ type: it.type, id: it.id, name: typeof c.name === 'string' ? c.name.slice(0, 60) : null, on: c.on !== false });
    }
    S = {
      view: s && s.view === 'watch' ? 'watch' : 'home',
      channels: chans,
      main: (s && s.main) || null,
      share: s && s.share,
      chat: !(s && s.chat === false),
      chatKey: (s && s.chatKey) || null,
    };
  }

  function normalize() {
    const seen = new Set();
    S.channels = S.channels.filter((c) => {
      const k = keyOf(c);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).slice(0, 40);
    let n = 0;
    for (const c of S.channels) if (c.on && ++n > MAX_ON) c.on = false;
    const act = active().map(keyOf);
    if (!act.includes(S.main)) S.main = null;
    if (!act.includes(S.chatKey)) S.chatKey = S.main || act[0] || null;
    S.share = Math.min(0.95, Math.max(0.5, Number(S.share) || 0.8));
    if (S.view === 'watch' && !S.channels.length) S.view = 'home';
  }

  function toHash(s) {
    const c = s.channels.map((x) => (x.on ? '' : '~') + x.type + ':' + encodeURIComponent(x.id)).join(',');
    let h = `${s.view}?c=${c}`;
    const mi = s.channels.findIndex((x) => keyOf(x) === s.main);
    if (mi >= 0) h += '&m=' + (mi + 1);
    h += '&w=' + Math.round(s.share * 100);
    if (!s.chat) h += '&chat=0';
    const ci = s.channels.findIndex((x) => keyOf(x) === s.chatKey);
    if (ci >= 0) h += '&ct=' + (ci + 1);
    return h;
  }

  function fromHash(hash) {
    const h = String(hash || '').replace(/^#/, '');
    const q = h.indexOf('?');
    const view = q >= 0 ? h.slice(0, q) : h;
    const p = {};
    for (const part of (q >= 0 ? h.slice(q + 1) : '').split('&')) {
      const i = part.indexOf('=');
      if (i > 0) p[part.slice(0, i)] = part.slice(i + 1);
    }
    if (!p.c) return null;
    const channels = [];
    for (let raw of p.c.split(',')) {
      const off = raw.startsWith('~');
      if (off) raw = raw.slice(1);
      let s = raw;
      try { s = decodeURIComponent(raw); } catch (e) { /* 그대로 */ }
      const it = parseStream(s);
      if (it) channels.push({ type: it.type, id: it.id, on: !off });
    }
    const at = (n) => { const c = channels[parseInt(n, 10) - 1]; return c ? keyOf(c) : null; };
    return { view: view === 'watch' ? 'watch' : 'home', channels, main: at(p.m), share: (parseInt(p.w, 10) || 80) / 100, chat: p.chat !== '0', chatKey: at(p.ct) };
  }

  function store(snap) {
    try { localStorage.setItem(STORE, JSON.stringify(snap)); } catch (e) { /* 저장 불가 */ }
    markDirty();
  }

  // 상태를 바꾸고 기록에 남깁니다. push=false면 지금 기록을 덮어씁니다(이름 갱신 같은 작은 변화).
  function commit(fn, push = true) {
    const before = JSON.stringify(snapshot());
    fn(S);
    normalize();
    const snap = snapshot();
    const changed = JSON.stringify(snap) !== before;
    if (changed) {
      const url = '#' + toHash(snap);
      if (push) {
        idx += 1;
        history.pushState({ mv: snap, idx }, '', url);
      } else {
        history.replaceState({ mv: snap, idx }, '', url);
      }
      store(snap);
    }
    render();
  }

  window.addEventListener('popstate', (e) => {
    const st = e.state;
    if (st && st.mv) {
      idx = st.idx || 0;
      applySnapshot(st.mv);
    } else {
      const fromUrl = fromHash(location.hash);
      if (fromUrl) applySnapshot(fromUrl);
      idx = 0;
      history.replaceState({ mv: snapshot(), idx }, '', location.href);
    }
    normalize();
    store(snapshot());
    closePop();
    closeFav();
    render();
    resolvePending();
  });

  /* ---------- 그리기 ---------- */

  function render() {
    document.body.dataset.view = S.view;
    document.body.classList.toggle('chat-off', !S.chat);
    syncFavNames();
    renderHome();
    renderWatch();
    if (!$('#favPop').hidden) renderFavs();
  }

  function renderHome() {
    if (S.view !== 'home') return;
    const ul = $('#cards');
    ul.replaceChildren(...S.channels.map(cardEl));
    $('#noCards').hidden = S.channels.length > 0;
    const n = active().length;
    const start = $('#startBtn');
    start.disabled = n === 0;
    start.textContent = n ? `멀티뷰 시작 · ${n}개` : '켜진 방송이 없어요';
    refreshLive();
  }

  function cardEl(c, i) {
    const k = keyOf(c);
    const card = cardBase(c, i);
    if (hasAlt(c)) {
      const open = expanded.has(k);
      card.classList.toggle('open', open);
      card.append(altBar(c, open));
      if (open) card.append(altPanel(c));
    }
    return card;
  }

  function cardBase(c, i) {
    const k = keyOf(c);
    const p = PLATFORM[c.type];
    const li = document.createElement('li');
    li.className = 'card' + (c.on ? ' on' : '');
    li.dataset.key = k;
    li.innerHTML = `
      <button type="button" class="switch" role="switch" data-act="toggle"></button>
      <div class="who">
        <div class="plat" style="--c:${p.color}"><i></i>${p.label}</div>
        <div class="nm"></div>
        <div class="st"></div>
      </div>
      <div class="acts">
        ${c.type === 'chzzkq' ? '' : `<button type="button" class="star" data-act="fav">${ICON.star}</button>`}
        <button type="button" data-act="up" title="앞으로" aria-label="앞으로 옮기기">${ICON.up}</button>
        <a target="_blank" rel="noopener" title="원래 사이트에서 열기" aria-label="원래 사이트에서 열기">${ICON.open}</a>
        <button type="button" data-act="remove" title="목록에서 빼기" aria-label="목록에서 빼기">${ICON.close}</button>
      </div>`;
    const sw = $('.switch', li);
    sw.setAttribute('aria-checked', String(c.on));
    sw.setAttribute('aria-label', displayName(c) + (c.on ? ' 끄기' : ' 켜기'));
    $('.nm', li).textContent = displayName(c);
    $('.acts a', li).href = sourceUrl(c);
    $('[data-act="up"]', li).disabled = i === 0;
    const star = $('[data-act="fav"]', li);
    if (star) setStar(star, c);
    const st = $('.st', li);
    if (c.type === 'chzzkq') {
      const why = pendingFail.get(c.id);
      st.textContent = why === 'nobackend' ? '서버가 있어야 이름으로 찾을 수 있어요'
        : why === 'notfound' ? `'${c.id}' 채널을 못 찾았어요. 위 칸에서 이름으로 검색해 주세요`
          : `치지직에서 '${c.id}' 찾는 중…`;
    } else {
      const info = liveInfo.get(k);
      if (info && info.live) { st.classList.add('live'); st.textContent = '방송 중' + (info.title ? ' · ' + info.title : ''); }
      else if (info && info.live === false) st.textContent = '오프라인';
      else st.textContent = c.type === 'chzzk' || c.type === 'soop' ? '방송 상태 확인 중…' : c.id;
    }
    return li;
  }

  $('#cards').addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('button[data-act]') : null;
    // 펼쳐보기 안의 버튼은 따로 처리하고, 그 사이 다시 그려져 떨어져 나간 버튼은 무시
    if (!btn || btn.closest('.alt') || !btn.closest('.card')) return;
    const key = btn.closest('.card').dataset.key;
    const act = btn.dataset.act;
    if (act === 'fav') { const c = S.channels.find((x) => keyOf(x) === key); if (c) toggleFav(c); return; }
    if (act === 'expand') { toggleExpand(key); return; }
    commit((s) => {
      const i = s.channels.findIndex((c) => keyOf(c) === key);
      if (i < 0) return;
      if (act === 'toggle') s.channels[i].on = !s.channels[i].on;
      else if (act === 'remove') s.channels.splice(i, 1);
      else if (act === 'up' && i > 0) s.channels.splice(i - 1, 0, s.channels.splice(i, 1)[0]);
    });
  });

  $('#startBtn').addEventListener('click', () => commit((s) => { s.view = 'watch'; }));
  $('#homeBtn').addEventListener('click', () => { closePop(); closeFav(); commit((s) => { s.view = 'home'; }); });

  // 치지직·SOOP 방송 중인지 확인(1분 안에 본 건 다시 묻지 않음). 홈 카드와 즐겨찾기 목록이 같이 씀.
  const checking = new Set();
  async function checkLive(list) {
    const now = Date.now();
    const todo = list.filter((c) => {
      if (c.type !== 'chzzk' && c.type !== 'soop') return false;
      const k = keyOf(c);
      const info = liveInfo.get(k);
      return !checking.has(k) && !(info && now - info.at < 60000);
    });
    const names = {};
    for (const c of todo) checking.add(keyOf(c));
    await Promise.all(todo.map(async (c) => {
      const k = keyOf(c);
      try {
        const r = await api(c.type === 'chzzk' ? `/api/chzzk/${c.id}` : `/api/soop/${c.id}`);
        if (!r.ok || !r.data) { liveInfo.set(k, { at: now }); return; }
        liveInfo.set(k, { live: !!r.data.live, title: r.data.title || '', at: now });
        if (r.data.name && r.data.name !== c.name) names[k] = r.data.name;
        else if (c.type === 'soop' && !r.data.name && !c.name) {
          const s2 = await api(`/api/soop-search?q=${encodeURIComponent(c.id)}`);
          const hit = s2.ok && s2.data && (s2.data.channels || []).find((x) => x.id === c.id);
          if (hit && hit.name) names[k] = hit.name;
        }
      } finally {
        checking.delete(k);
      }
    }));
    return { n: todo.length, names };
  }

  // 새로 알게 된 이름을 내 방송과 즐겨찾기에 반영
  function applyNames(names) {
    if (!Object.keys(names).length) return false;
    let favChanged = false;
    for (const f of prefs.favs) if (names[keyOf(f)] && names[keyOf(f)] !== f.name) { f.name = String(names[keyOf(f)]).slice(0, 60); favChanged = true; }
    if (favChanged) savePrefs();
    if (S.channels.some((c) => names[keyOf(c)])) {
      commit((s) => { for (const c of s.channels) if (names[keyOf(c)]) c.name = String(names[keyOf(c)]).slice(0, 60); }, false);
      return true;
    }
    return false;
  }

  let liveBusy = false;
  async function refreshLive() {
    if (liveBusy || S.view !== 'home') return;
    liveBusy = true;
    const { n, names } = await checkLive(S.channels);
    liveBusy = false;
    if (!n) return;
    if (!applyNames(names) && S.view === 'home') $('#cards').replaceChildren(...S.channels.map(cardEl));
    if (!$('#favPop').hidden) renderFavs();
  }
  setInterval(() => {
    if (document.hidden) return;
    if (S.view === 'home') refreshLive();
    if (!$('#favPop').hidden) refreshFavs();
  }, 60000);

  /* ---------- 오프라인일 때 볼 영상 (다시보기 / 유튜브) ---------- */

  const hasAlt = (c) => c.type === 'chzzk' || c.type === 'soop';
  const ALT_LABEL = { vod: '다시보기', yt: '유튜브', off: '안 보기' };
  const expanded = new Set();
  const panels = new Map();
  const vodCache = new Map(); // key → { at, list }
  const ytVidCache = new Map(); // channelId → { at, list }
  const ytFinding = new Map(); // key → Promise

  function altOf(c) {
    const a = prefs.alt[keyOf(c)] || {};
    return { mode: a.mode || 'vod', yt: a.yt || null, pick: a.pick || null };
  }
  function setAlt(c, patch) {
    prefs.alt[keyOf(c)] = { ...altOf(c), ...patch };
    savePrefs();
    refreshAltUI(keyOf(c));
  }

  function fmtDur(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s2 = Math.floor(sec % 60);
    return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(s2).padStart(2, '0');
  }
  function ago(d) {
    if (!d) return '';
    // SOOP은 '2026-11-30 02:35:19'(한국 시간)으로 옴
    const t = /^\d{4}-\d\d-\d\d \d/.test(d) ? Date.parse(d.replace(' ', 'T') + '+09:00') : Date.parse(d);
    if (!Number.isFinite(t)) return '';
    const min = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (min < 60) return min + '분 전';
    if (min < 60 * 24) return Math.round(min / 60) + '시간 전';
    if (min < 60 * 24 * 30) return Math.round(min / 1440) + '일 전';
    if (min < 60 * 24 * 365) return Math.round(min / 43200) + '달 전';
    return Math.round(min / 525600) + '년 전';
  }

  async function getVods(c, force) {
    const k = keyOf(c);
    const hit = vodCache.get(k);
    if (hit && !force && Date.now() - hit.at < 5 * 60000) return hit.list;
    const r = await api(`/api/vods/${c.type}/${encodeURIComponent(c.id)}`);
    const list = r.ok && r.data && Array.isArray(r.data.videos) ? r.data.videos : null;
    if (list) vodCache.set(k, { at: Date.now(), list });
    return list;
  }

  async function searchYt(q) {
    const r = await api(`/api/youtube/search?q=${encodeURIComponent(q)}`);
    return r.ok && r.data && Array.isArray(r.data.channels) ? r.data.channels : null;
  }

  // 연결된 유튜브 채널. 없으면 방송인 이름으로 찾아서 맨 위 채널을 자동으로 연결
  function ensureYt(c) {
    const a = altOf(c);
    if (a.yt) return Promise.resolve(a.yt);
    const k = keyOf(c);
    if (ytFinding.has(k)) return ytFinding.get(k);
    const pr = (async () => {
      const list = await searchYt(displayName(c));
      const ch = list && list[0];
      if (ch) setAlt(c, { yt: { ...ch, auto: true } });
      return ch ? { ...ch, auto: true } : null;
    })().finally(() => ytFinding.delete(k));
    ytFinding.set(k, pr);
    return pr;
  }

  async function getYtVideos(id) {
    const hit = ytVidCache.get(id);
    if (hit && Date.now() - hit.at < 5 * 60000) return hit.list;
    const r = await api(`/api/youtube/videos?channel=${encodeURIComponent(id)}`);
    const list = r.ok && r.data && Array.isArray(r.data.videos) ? r.data.videos : null;
    if (list) ytVidCache.set(id, { at: Date.now(), list });
    return list;
  }

  function altSummary(c) {
    const a = altOf(c);
    if (a.mode === 'yt') return '유튜브' + (a.yt ? ' · ' + a.yt.name : '');
    if (a.mode === 'off') return '안 보기';
    return a.pick && a.pick.kind === 'vod' ? '다시보기 · 고른 영상' : '다시보기 · 최신';
  }

  function altBar(c, open) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'altbar';
    b.dataset.act = 'expand';
    b.setAttribute('aria-expanded', String(open));
    b.innerHTML = `<span class="q">방송이 꺼져 있으면</span><b></b><span class="more"></span>${ICON.down}`;
    $('b', b).textContent = altSummary(c);
    $('.more', b).textContent = open ? '접기' : '펼쳐보기';
    return b;
  }

  function toggleExpand(key) {
    if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
    const li = $(`#cards .card[data-key="${CSS.escape(key)}"]`);
    const c = S.channels.find((x) => keyOf(x) === key);
    if (!li || !c) return;
    const open = expanded.has(key);
    li.classList.toggle('open', open);
    li.querySelector('.altbar').replaceWith(altBar(c, open));
    const old = li.querySelector('.alt');
    if (old) old.remove();
    if (open) {
      li.append(altPanel(c));
      li.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  // 설정이 바뀌면 카드 요약, 펼친 칸, 보고 있는 화면을 같이 맞춤
  function refreshAltUI(key) {
    const c = S.channels.find((x) => keyOf(x) === key);
    const li = $(`#cards .card[data-key="${CSS.escape(key)}"]`);
    if (li && c) { const bar = li.querySelector('.altbar'); if (bar) $('b', bar).textContent = altSummary(c); }
    const P = panels.get(key);
    if (P && P.el.isConnected) P.render();
  }

  function vItem(v, on, tag) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'vitem';
    b.setAttribute('aria-pressed', String(on));
    b.innerHTML = '<span class="th"></span><b></b><span class="meta"></span>';
    const th = $('.th', b);
    if (v.thumb) { const img = document.createElement('img'); img.src = v.thumb; img.alt = ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'; th.append(img); }
    const dur = fmtDur(v.duration);
    if (dur) { const d = document.createElement('span'); d.className = 'dur'; d.textContent = dur; th.append(d); }
    if (tag) { const t2 = document.createElement('span'); t2.className = 'tag'; t2.textContent = tag; th.append(t2); }
    $('b', b).textContent = v.title || '제목 없음';
    $('.meta', b).textContent = ago(v.date);
    b.title = v.title || '';
    return b;
  }

  function altPanel(c) {
    const key = keyOf(c);
    let P = panels.get(key);
    if (!P) {
      P = { el: document.createElement('div'), findOpen: false, findQ: '', results: null, busy: false };
      P.el.className = 'alt';
      P.render = () => renderPanel(P, key);
      P.el.addEventListener('click', (e) => onPanelClick(P, key, e));
      P.el.addEventListener('submit', (e) => onPanelSubmit(P, key, e));
      panels.set(key, P);
    }
    P.render();
    return P.el;
  }

  function renderPanel(P, key) {
    const c = S.channels.find((x) => keyOf(x) === key);
    if (!c) return;
    const a = altOf(c);
    const el = P.el;
    el.innerHTML = `
      <div class="alt-head">
        <span class="q">방송이 꺼져 있을 때 이 화면에서 볼 영상</span>
        <div class="seg sm" role="radiogroup" aria-label="방송이 꺼져 있을 때 볼 영상">
          <button type="button" role="radio" data-mode="vod">다시보기</button>
          <button type="button" role="radio" data-mode="yt">유튜브</button>
          <button type="button" role="radio" data-mode="off">안 보기</button>
        </div>
      </div>
      <div class="alt-body"></div>`;
    for (const b of el.querySelectorAll('[data-mode]')) {
      const on = b.dataset.mode === a.mode;
      b.setAttribute('aria-checked', String(on));
      b.setAttribute('aria-pressed', String(on));
    }
    const body = $('.alt-body', el);
    if (a.mode === 'off') {
      body.innerHTML = '<p class="note">방송이 꺼져 있으면 “지금은 방송 중이 아니에요” 안내만 보여요. 방송이 시작되면 바로 켜져요.</p>';
      return;
    }
    if (a.mode === 'vod') return renderVodBody(body, c, a);
    return renderYtBody(P, body, c, a);
  }

  function renderVodBody(body, c, a) {
    const picked = a.pick && a.pick.kind === 'vod' ? a.pick : null;
    body.innerHTML = '<p class="note"></p><div class="vlist" role="list"><div class="msg">다시보기를 불러오는 중…</div></div>';
    const note = $('.note', body);
    if (picked) {
      note.innerHTML = '고른 다시보기를 틀어요: <b></b> <button type="button" class="link" data-act="latest">최신으로 돌아가기</button>';
      $('b', note).textContent = picked.title;
    } else {
      note.textContent = '가장 최근 다시보기를 자동으로 틀어요. 다른 걸 보려면 아래에서 골라 주세요. 방송이 시작되면 바로 생방송으로 바뀌어요.';
    }
    const key = keyOf(c);
    getVods(c).then((list) => {
      const P = panels.get(key);
      if (!P || !body.isConnected) return;
      const box = $('.vlist', body);
      if (!list) { box.innerHTML = '<div class="msg">다시보기 목록을 받지 못했어요. 잠시 뒤 다시 펼쳐 주세요.</div>'; return; }
      if (!list.length) { box.innerHTML = '<div class="msg">볼 수 있는 다시보기가 없어요. 이럴 땐 유튜브 채널의 최신 영상을 대신 틀어요.</div>'; return; }
      if (!list.some((v) => !v.locked)) {
        const m = document.createElement('div');
        m.className = 'msg';
        m.textContent = '다시보기가 모두 구독자 전용이라 여기서는 볼 수 없어요. 대신 유튜브 채널의 최신 영상을 틀어요.';
        body.insertBefore(m, box);
      }
      const first = list.find((v) => !v.locked);
      box.replaceChildren(...list.map((v, i) => {
        const b = vItem(v, picked ? picked.id === v.id : v === first, v.locked ? '구독자 전용' : (v === first ? '최신' : ''));
        if (v.locked) { b.classList.add('locked'); b.dataset.locked = '1'; }
        b.dataset.pick = 'vod';
        b.dataset.id = v.id;
        b.dataset.title = v.title;
        return b;
      }));
    });
  }

  function renderYtBody(P, body, c, a) {
    const picked = a.pick && a.pick.kind === 'yt' ? a.pick : null;
    body.innerHTML = `
      <div class="ytch"></div>
      <form class="ytfind" hidden>
        <input type="text" spellcheck="false" placeholder="유튜브 채널 이름이나 @핸들" aria-label="유튜브 채널 찾기">
        <button type="submit" class="primary">찾기</button>
      </form>
      <div class="ytres" hidden></div>
      <p class="note"></p>
      <div class="vlist" role="list"></div>`;
    const ch = a.yt;
    const head = $('.ytch', body);
    const find = $('.ytfind', body);
    const res = $('.ytres', body);
    find.hidden = !P.findOpen && !!ch;
    $('input', find).value = P.findQ || displayName(c);
    if (!ch) {
      head.innerHTML = '<span class="msg">유튜브 채널을 찾는 중…</span>';
      ensureYt(c).then((found) => {
        if (!found && body.isConnected) {
          head.innerHTML = '<span class="msg">이름으로 유튜브 채널을 찾지 못했어요. 아래에서 직접 찾아 주세요.</span>';
          find.hidden = false;
        }
      });
      return;
    }
    head.innerHTML = '<img alt=""><span class="t"><b></b><span></span></span><button type="button" class="ghost sm" data-act="find"></button>';
    const img = $('img', head);
    if (ch.thumb) { img.src = ch.thumb; img.referrerPolicy = 'no-referrer'; } else img.remove();
    $('b', head).textContent = ch.name;
    $('.t span', head).textContent = [ch.handle, ch.subs, ch.auto ? '이름으로 자동 연결' : '직접 고름'].filter(Boolean).join(' · ');
    $('[data-act="find"]', head).textContent = P.findOpen ? '닫기' : '다른 채널 고르기';
    if (P.results && P.findOpen) showYtResults(res, P.results, ch.id);
    const note = $('.note', body);
    if (picked) {
      note.innerHTML = '고른 영상을 틀어요: <b></b> <button type="button" class="link" data-act="latest">최신 영상부터 틀기</button>';
      $('b', note).textContent = picked.title;
    } else {
      note.textContent = '이 채널의 최신 영상부터 차례로 틀어요. 특정 영상을 보려면 아래에서 골라 주세요.';
    }
    const box = $('.vlist', body);
    box.innerHTML = '<div class="msg">영상을 불러오는 중…</div>';
    getYtVideos(ch.id).then((list) => {
      if (!body.isConnected) return;
      if (!list || !list.length) { box.innerHTML = '<div class="msg">영상 목록은 못 받았지만, 최신 영상부터 틀 수 있어요.</div>'; return; }
      box.replaceChildren(...list.map((v, i) => {
        const b = vItem(v, picked ? picked.id === v.id : i === 0, i === 0 ? '최신' : '');
        b.dataset.pick = 'yt';
        b.dataset.id = v.id;
        b.dataset.title = v.title;
        return b;
      }));
    });
  }

  function showYtResults(res, list, current) {
    res.hidden = false;
    if (!list.length) { res.innerHTML = '<div class="msg">찾은 채널이 없어요.</div>'; return; }
    res.replaceChildren(...list.map((ch) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hit';
      b.dataset.yt = ch.id;
      b.setAttribute('aria-pressed', String(ch.id === current));
      const img = document.createElement(ch.thumb ? 'img' : 'span');
      if (ch.thumb) { img.src = ch.thumb; img.alt = ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'; } else img.className = 'ph';
      const t2 = document.createElement('span');
      t2.className = 't';
      const nm = document.createElement('b');
      nm.textContent = ch.name;
      const sub = document.createElement('span');
      sub.textContent = [ch.handle, ch.subs].filter(Boolean).join(' · ');
      t2.append(nm, sub);
      b.append(img, t2);
      if (ch.id === current) { const lb = document.createElement('span'); lb.className = 'livebadge'; lb.textContent = '연결됨'; b.append(lb); }
      return b;
    }));
  }

  function onPanelClick(P, key, e) {
    const c = S.channels.find((x) => keyOf(x) === key);
    if (!c || !(e.target instanceof Element)) return;
    const modeBtn = e.target.closest('[data-mode]');
    if (modeBtn) {
      const mode = modeBtn.dataset.mode;
      setAlt(c, { mode, pick: null });
      if (mode === 'yt') ensureYt(c);
      altChanged(key);
      return;
    }
    const item = e.target.closest('.vitem');
    if (item) {
      if (item.dataset.locked) { toast('구독자 전용 다시보기라 여기서는 볼 수 없어요'); return; }
      const a = altOf(c);
      const same = a.pick && a.pick.id === item.dataset.id;
      // 자동으로 트는 최신 영상을 누르면 '최신 자동'으로
      const isFirst = item === item.parentElement.querySelector('.vitem:not(.locked)');
      setAlt(c, { pick: same || isFirst ? null : { kind: item.dataset.pick, id: item.dataset.id, title: item.dataset.title || '' } });
      altChanged(key);
      toast(same || isFirst ? '최신 영상을 자동으로 틀어요' : '이 영상을 틀어요');
      return;
    }
    const act = e.target.closest('[data-act]');
    if (act && act.dataset.act === 'latest') { setAlt(c, { pick: null }); altChanged(key); return; }
    if (act && act.dataset.act === 'find') {
      P.findOpen = !P.findOpen;
      P.render();
      if (P.findOpen) { const inp = P.el.querySelector('.ytfind input'); if (inp) { inp.focus(); inp.select(); } }
      return;
    }
    const hit = e.target.closest('.hit[data-yt]');
    if (hit && P.results) {
      const ch = P.results.find((x) => x.id === hit.dataset.yt);
      if (ch) {
        P.findOpen = false;
        setAlt(c, { yt: { ...ch, auto: false }, pick: null });
        altChanged(key);
        toast(`유튜브 연결: ${ch.name}`);
      }
    }
  }

  async function onPanelSubmit(P, key, e) {
    if (!(e.target instanceof Element) || !e.target.matches('.ytfind')) return;
    e.preventDefault();
    const q = $('input', e.target).value.trim();
    if (!q) return;
    P.findQ = q;
    P.findOpen = true;
    const res = P.el.querySelector('.ytres');
    if (res) { res.hidden = false; res.innerHTML = '<div class="msg">유튜브에서 찾는 중…</div>'; }
    const list = await searchYt(q);
    P.results = list || [];
    const c = S.channels.find((x) => keyOf(x) === key);
    const now = P.el.querySelector('.ytres');
    if (!now) return;
    if (!list) { now.hidden = false; now.innerHTML = '<div class="msg">유튜브 검색이 잠시 안 돼요.</div>'; return; }
    showYtResults(now, P.results, c && altOf(c).yt ? altOf(c).yt.id : null);
  }

  // 보고 있는 화면에서 그 방송이 오프라인 영상을 틀고 있으면 새 설정으로 다시 틀기
  function altChanged(key) {
    const t = tiles.get(key);
    if (t && t.alt) remount(t);
  }

  /* ---------- 즐겨찾기 ---------- */

  const isFav = (c) => prefs.favs.some((f) => keyOf(f) === keyOf(c));

  function setStar(btn, c) {
    const on = isFav(c);
    btn.setAttribute('aria-pressed', String(on));
    const label = on ? '즐겨찾기에서 빼기' : '즐겨찾기에 넣기';
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }

  function toggleFav(c) {
    if (c.type === 'chzzkq') return;
    const k = keyOf(c);
    const i = prefs.favs.findIndex((f) => keyOf(f) === k);
    if (i >= 0) {
      prefs.favs.splice(i, 1);
      toast(`${displayName(c)} 즐겨찾기에서 뺐어요`);
    } else {
      if (prefs.favs.length >= MAX_FAVS) { toast(`즐겨찾기는 ${MAX_FAVS}개까지 넣을 수 있어요`); return; }
      prefs.favs.push({ type: c.type, id: c.id, name: c.name || null });
      toast(`${displayName(c)} 즐겨찾기에 넣었어요`);
    }
    savePrefs();
    syncStars();
    if (!$('#favPop').hidden) renderFavs();
  }

  // 카드와 방송 화면의 별 모양만 다시 맞춤
  function syncStars() {
    for (const b of document.querySelectorAll('.card .star, .tile .star')) {
      const k = b.closest('[data-key]').dataset.key;
      const c = S.channels.find((x) => keyOf(x) === k);
      if (c) setStar(b, c);
    }
  }

  function syncFavNames() {
    let changed = false;
    for (const f of prefs.favs) {
      const c = S.channels.find((x) => keyOf(x) === keyOf(f));
      if (c && c.name && c.name !== f.name) { f.name = c.name; changed = true; }
    }
    if (changed) savePrefs();
  }

  function favStatus(f) {
    const info = liveInfo.get(keyOf(f));
    if (info && info.live) return { live: true, text: '방송 중' + (info.title ? ' · ' + info.title : '') };
    if (info && info.live === false) return { live: false, text: `${PLATFORM[f.type].label} · 오프라인` };
    if ((f.type === 'chzzk' || f.type === 'soop') && !info) return { live: false, text: `${PLATFORM[f.type].label} · 확인 중…` };
    return { live: false, text: PLATFORM[f.type].label };
  }

  function renderFavs() {
    const list = prefs.favs;
    $('#favCount').textContent = list.length ? `${list.length}개` : '';
    $('#favEmpty').hidden = list.length > 0;
    $('#favLiveOn').hidden = !list.some((f) => f.type === 'chzzk' || f.type === 'soop');
    $('#favList').replaceChildren(...list.map((f, i) => {
      const k = keyOf(f);
      const ch = S.channels.find((x) => keyOf(x) === k);
      const on = !!(ch && ch.on);
      const st = favStatus(f);
      const li = document.createElement('li');
      li.className = 'fav';
      li.dataset.key = k;
      li.innerHTML = `
        <span class="no" aria-hidden="true">${i + 1}</span>
        <button type="button" class="go" data-act="go">
          <span class="nm"><i style="--c:${PLATFORM[f.type].color}"></i><span></span></span>
          <span class="st"></span>
        </button>
        <span class="acts">
          <button type="button" class="switch" role="switch" data-act="toggle"></button>
          <button type="button" data-act="up" title="위로" aria-label="위로 옮기기">${ICON.up}</button>
          <a target="_blank" rel="noopener" title="원래 사이트에서 열기" aria-label="원래 사이트에서 열기">${ICON.open}</a>
          <button type="button" class="star" data-act="unfav" aria-pressed="true" title="즐겨찾기에서 빼기" aria-label="즐겨찾기에서 빼기">${ICON.star}</button>
        </span>`;
      const name = displayName(f);
      $('.nm span', li).textContent = name;
      const stEl = $('.st', li);
      stEl.textContent = st.text;
      stEl.classList.toggle('live', st.live);
      $('.go', li).setAttribute('aria-label', `${i + 1}. ${name}, ${st.text}. 바로 보기`);
      const sw = $('.switch', li);
      sw.setAttribute('aria-checked', String(on));
      sw.setAttribute('aria-label', `${name} 멀티뷰에서 ${on ? '끄기' : '켜기'}`);
      sw.title = on ? '멀티뷰에서 끄기' : '멀티뷰에 켜기';
      $('[data-act="up"]', li).disabled = i === 0;
      $('a', li).href = sourceUrl(f);
      return li;
    }));
  }

  let favBusy = false;
  async function refreshFavs() {
    if (favBusy) return;
    favBusy = true;
    const { n, names } = await checkLive(prefs.favs);
    favBusy = false;
    if (!n) return;
    applyNames(names);
    if (!$('#favPop').hidden) renderFavs();
    if (S.view === 'home') $('#cards').replaceChildren(...S.channels.map(cardEl));
  }

  function openFav() {
    closePop();
    $('#favPop').hidden = false;
    placeFav();
    $('#favBtn').setAttribute('aria-expanded', 'true');
    renderFavs();
    refreshFavs();
    const first = $('#favList .go');
    if (first) first.focus();
  }
  // 왼쪽 위 목록 버튼 바로 밑에서 펼쳐지게. 창 크기가 바뀌어도 화면 밖으로 나가지 않게.
  function placeFav() {
    const pop = $('#favPop');
    if (pop.hidden) return;
    const r = $('#favBtn').getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.left)) + 'px';
  }
  window.addEventListener('resize', placeFav);
  function closeFav() {
    const pop = $('#favPop');
    if (pop.hidden) return;
    pop.hidden = true;
    $('#favBtn').setAttribute('aria-expanded', 'false');
  }
  const toggleFavPop = () => ($('#favPop').hidden ? openFav() : closeFav());
  $('#favBtn').addEventListener('click', toggleFavPop);
  document.addEventListener('pointerdown', (e) => {
    const pop = $('#favPop');
    if (!pop.hidden && !pop.contains(e.target) && !$('#favBtn').contains(e.target)) closeFav();
  });

  $('#favList').addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('button[data-act]') : null;
    if (!btn) return;
    const k = btn.closest('.fav').dataset.key;
    const i = prefs.favs.findIndex((f) => keyOf(f) === k);
    if (i < 0) return;
    const f = prefs.favs[i];
    const act = btn.dataset.act;
    if (act === 'unfav') { toggleFav(f); return; }
    if (act === 'up') {
      if (i > 0) { prefs.favs.splice(i - 1, 0, prefs.favs.splice(i, 1)[0]); savePrefs(); renderFavs(); $(`#favList .fav[data-key="${CSS.escape(k)}"] [data-act="up"]`)?.focus(); }
      return;
    }
    if (act === 'toggle') {
      commit((s) => {
        const ex = s.channels.find((x) => keyOf(x) === k);
        if (ex) ex.on = !ex.on;
        else s.channels.push({ type: f.type, id: f.id, name: f.name || null, on: true });
      });
      const sw = $(`#favList .fav[data-key="${CSS.escape(k)}"] .switch`);
      if (sw) sw.focus();
      return;
    }
    if (act === 'go') {
      // 그 방송을 켜고 바로 방송 화면으로
      closeFav();
      commit((s) => {
        const ex = s.channels.find((x) => keyOf(x) === k);
        if (ex) ex.on = true;
        else s.channels.push({ type: f.type, id: f.id, name: f.name || null, on: true });
        s.view = 'watch';
      });
      if (!active().some((c) => keyOf(c) === k)) toast(`한 번에 ${MAX_ON}개까지 켤 수 있어요. 다른 방송을 하나 꺼 주세요`);
    }
  });

  $('#favLiveOn').addEventListener('click', async () => {
    await refreshFavs();
    const live = prefs.favs.filter((f) => (liveInfo.get(keyOf(f)) || {}).live);
    if (!live.length) { toast('지금 방송 중인 즐겨찾기가 없어요'); return; }
    commit((s) => {
      for (const f of live) {
        const ex = s.channels.find((x) => keyOf(x) === keyOf(f));
        if (ex) ex.on = true;
        else s.channels.push({ type: f.type, id: f.id, name: f.name || null, on: true });
      }
    });
    toast(`방송 중인 즐겨찾기 ${live.length}개를 켰어요`);
  });

  /* ---------- 치지직 이름 → 채널 ---------- */

  function pickBest(q, list) {
    const norm = (x) => String(x || '').replace(/\s+/g, '').toLowerCase();
    const nq = norm(q);
    let best = null;
    let bestScore = 0;
    for (const ch of list) {
      const nn = norm(ch.name);
      const s = (nn === nq ? 300 : nn.startsWith(nq) ? 200 : nn.includes(nq) ? 100 : 0);
      if (!s) continue;
      const score = s + (ch.verified ? 20 : 0) + Math.min(19, Math.log10((ch.followers || 0) + 1) * 3);
      if (score > bestScore) { best = ch; bestScore = score; }
    }
    return best;
  }

  const resolving = new Set();
  async function resolvePending() {
    for (const c of S.channels.filter((x) => x.type === 'chzzkq')) {
      if (resolving.has(c.id)) continue;
      let best = prefs.found[c.id] || null;
      if (!best) {
        resolving.add(c.id);
        const r = await api(`/api/chzzk-search?q=${encodeURIComponent(c.id)}`);
        resolving.delete(c.id);
        best = r.ok && r.data ? pickBest(c.id, r.data.channels || []) : null;
        if (!best) { pendingFail.set(c.id, r.noBackend ? 'nobackend' : 'notfound'); render(); continue; }
        prefs.found[c.id] = { id: best.id, name: best.name };
        savePrefs();
      }
      commit((s) => {
        const i = s.channels.findIndex((x) => x.type === 'chzzkq' && x.id === c.id);
        if (i < 0) return;
        const old = keyOf(s.channels[i]);
        const nc = { type: 'chzzk', id: best.id, name: best.name, on: s.channels[i].on };
        const nk = keyOf(nc);
        if (s.channels.some((x) => keyOf(x) === nk)) s.channels.splice(i, 1);
        else s.channels[i] = nc;
        if (s.main === old) s.main = nk;
        if (s.chatKey === old) s.chatKey = nk;
      }, false);
    }
  }

  /* ---------- 방송 추가 (홈과 시청 화면 공용) ---------- */

  function makeAddBox(box, onDone) {
    const form = $('form', box);
    const input = $('input', form);
    const results = $('.results', box);
    const pop = $('.popular', box);

    // 검색 결과 접기·펼치기. 접으면 '인기 채널 보기' 옆에 다시 펼치는 버튼이 생겨요.
    const unfold = document.createElement('button');
    unfold.type = 'button';
    unfold.className = 'popular unfold';
    unfold.hidden = true;
    unfold.setAttribute('aria-expanded', 'false');
    (pop || form).after(unfold);
    let resTitle = '';
    let resCount = 0;

    function frame(title) {
      resTitle = title;
      resCount = 0;
      results.hidden = false;
      unfold.hidden = true;
      results.innerHTML = '<div class="res-head"><b></b><span class="cnt"></span><button type="button" class="res-fold" aria-expanded="true"><span>목록 접기</span></button></div><div class="res-body"></div>';
      $('.res-head b', results).textContent = title;
      $('.res-fold', results).insertAdjacentHTML('beforeend', ICON.up);
      return $('.res-body', results);
    }
    function msg(body, text) {
      body.innerHTML = '<div class="msg"></div>';
      $('.msg', body).textContent = text;
    }
    function fold() {
      if (results.hidden || !results.childElementCount) return;
      results.hidden = true;
      unfold.hidden = false;
      unfold.textContent = `${resTitle}${resCount ? ` ${resCount}개` : ''} 펼치기`;
      unfold.insertAdjacentHTML('beforeend', ICON.down);
    }
    function unfoldList() {
      results.hidden = false;
      unfold.hidden = true;
      const first = $('.hit', results);
      if (first) first.focus();
    }
    function clearResults() {
      resKind = null;
      results.hidden = true;
      unfold.hidden = true;
      results.replaceChildren();
    }
    results.addEventListener('click', (e) => {
      if (e.target instanceof Element && e.target.closest('.res-fold')) { fold(); unfold.focus(); }
    });
    unfold.addEventListener('click', unfoldList);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !results.hidden && results.childElementCount) fold();
    });

    function addItems(items) {
      const keys = items.map(keyOf);
      commit((s) => {
        for (const it of items) {
          const ex = s.channels.find((c) => keyOf(c) === keyOf(it));
          if (ex) ex.on = true;
          else s.channels.push({ type: it.type, id: it.id, name: it.name || null, on: true });
        }
      });
      if (onDone) onDone(keys);
    }

    // 채널 이름 검색. plat: 'chzzk' 또는 'soop'(아프리카)
    async function search(q, plat) {
      const p = plat || prefs.plat;
      const label = PLAT_NAME[p === 'soop' ? 'soop' : 'chzzk'];
      const body = frame(`${label} '${q}' 검색 결과`);
      resKind = 'search';
      msg(body, `${label}에서 찾는 중…`);
      const r = await api(`/api/${p === 'soop' ? 'soop' : 'chzzk'}-search?q=${encodeURIComponent(q)}`);
      if (!body.isConnected) return;
      if (r.noBackend) return msg(body, '이름 검색은 서버가 있어야 돼요. 방송 주소를 붙여넣어 주세요.');
      if (!r.ok) return msg(body, `${label} 검색이 잠시 안 돼요. 방송 주소를 붙여넣어 주세요.`);
      const list = ((r.data && r.data.channels) || []).map((ch) => ({ ...ch, type: p }));
      showHits(body, list, `${label}에서 찾은 채널이 없어요.`);
    }

    // 지금 방송 중인 인기 채널 (위에서 고른 치지직 / 아프리카)
    let resKind = null;
    async function popular() {
      const p = prefs.plat;
      const label = PLAT_NAME[p];
      const body = frame(`지금 방송 중인 인기 ${label} 채널`);
      resKind = 'popular';
      msg(body, `${label}에서 방송 중인 채널을 불러오는 중…`);
      const r = await api(p === 'soop' ? '/api/soop-lives' : '/api/chzzk-lives');
      if (!body.isConnected) return;
      if (r.noBackend) return msg(body, '인기 방송 목록은 서버가 있어야 돼요.');
      if (!r.ok) return msg(body, `${label} 인기 방송 목록을 잠시 불러오지 못했어요.`);
      const list = ((r.data && r.data.channels) || []).map((ch) => ({ ...ch, type: p }));
      showHits(body, list, '지금 불러올 수 있는 방송이 없어요.');
    }

    function showHits(body, list, emptyMsg) {
      if (!list.length) return msg(body, emptyMsg);
      resCount = Math.min(list.length, 12);
      $('.res-head .cnt', results).textContent = `${resCount}개`;
      body.replaceChildren(...list.slice(0, 12).map((ch) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'hit';
        const img = document.createElement(ch.image ? 'img' : 'span');
        if (ch.image) { img.src = ch.image; img.alt = ''; img.loading = 'lazy'; } else img.className = 'ph';
        const t = document.createElement('span');
        t.className = 't';
        const nm = document.createElement('b');
        nm.textContent = ch.name + (ch.verified ? ' ✓' : '');
        const sub = document.createElement('span');
        const platLabel = ch.type === 'soop' ? '아프리카' : '치지직';
        sub.textContent = ch.title
          ? `${ch.viewers != null ? Number(ch.viewers).toLocaleString('ko-KR') + '명 · ' : ''}${ch.title}`
          : `${platLabel} · ${ch.type === 'soop' ? ch.id + ' · ' : ''}${ch.followers != null ? `애청자 ${Number(ch.followers).toLocaleString('ko-KR')}명` : ''}`.replace(/ · $/, '');
        t.append(nm, sub);
        b.append(img, t);
        if (ch.live) { const lb = document.createElement('span'); lb.className = 'livebadge'; lb.textContent = '방송 중'; b.append(lb); }
        b.addEventListener('click', () => {
          addItems([{ type: ch.type === 'soop' ? 'soop' : 'chzzk', id: ch.id, name: ch.name }]);
          clearResults();
          input.value = '';
          toast(`${ch.name} 추가했어요`);
        });
        return b;
      }));
    }

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      clearResults();
      // 주소 모양이 아니면 고른 플랫폼(치지직/아프리카)에서 채널 이름으로 검색
      if (!/[./:@]/.test(text) && !parseStream(text)) { search(text); return; }
      const items = [];
      const bad = [];
      for (const raw of splitInput(text)) {
        const it = parseStream(raw);
        if (!it) bad.push(raw);
        else if (it.type === 'chzzkq') { search(it.id, 'chzzk'); return; }
        else items.push(it);
      }
      if (items.length) {
        addItems(items);
        toast(items.length === 1 ? '방송을 추가했어요' : `방송 ${items.length}개를 추가했어요`);
      }
      input.value = bad.join(', ');
      if (bad.length) toast(`알아보지 못한 주소: ${bad[0]}${bad.length > 1 ? ` 외 ${bad.length - 1}개` : ''}`);
    });

    if (pop) pop.addEventListener('click', popular);

    // 치지직 / 아프리카 고르기 (두 추가 칸이 같은 선택을 씀)
    for (const b of box.querySelectorAll('.plats button')) {
      b.addEventListener('click', () => {
        prefs.plat = b.dataset.plat === 'soop' ? 'soop' : 'chzzk';
        savePrefs();
        syncPlats();
        const text = input.value.trim();
        if (resKind === 'popular' && !results.hidden) popular();
        else if (text && !/[./:@]/.test(text) && !parseStream(text)) search(text);
        else input.focus();
      });
    }

    return { input, results, clear: clearResults };
  }

  function syncPlats() {
    for (const b of document.querySelectorAll('.plats button')) b.setAttribute('aria-pressed', String(b.dataset.plat === prefs.plat));
    for (const b of document.querySelectorAll('.addbox .popular:not(.unfold)')) b.textContent = `지금 방송 중인 인기 ${PLAT_NAME[prefs.plat]} 채널 보기`;
  }

  const homeAdd = makeAddBox($('#homeAdd'));
  syncPlats();
  const popAdd = makeAddBox($('#popAdd'), () => closePop());

  function openPop() {
    closeFav();
    const pop = $('#addPop');
    const r = $('#addBtn').getBoundingClientRect();
    pop.style.left = Math.max(12, Math.min(window.innerWidth - pop.offsetWidth - 12, r.right - 520)) + 'px';
    pop.hidden = false;
    $('#addBtn').setAttribute('aria-expanded', 'true');
    popAdd.clear();
    popAdd.input.focus();
  }
  function closePop() {
    $('#addPop').hidden = true;
    $('#addBtn').setAttribute('aria-expanded', 'false');
  }
  $('#addBtn').addEventListener('click', () => ($('#addPop').hidden ? openPop() : closePop()));
  document.addEventListener('pointerdown', (e) => {
    const pop = $('#addPop');
    if (!pop.hidden && !pop.contains(e.target) && !$('#addBtn').contains(e.target)) closePop();
  });

  /* ---------- 시청 화면 ---------- */

  const stage = $('#stage');
  const chat = window.MVChat($('#chat'), {
    api,
    sourceUrl,
    parents,
    preferSSE: () => prefs.sse,
    rememberSSE: () => { prefs.sse = true; savePrefs(); },
  });

  function renderWatch() {
    if (S.view !== 'watch') {
      for (const t of tiles.values()) destroyTile(t);
      tiles.clear();
      chat.stop();
      return;
    }
    renderChips();
    syncTiles();
    $('#stageEmpty').hidden = active().length > 0;
    $('#layGrid').setAttribute('aria-pressed', String(!S.main));
    $('#layMain').setAttribute('aria-pressed', String(!!S.main));
    $('#sizeCtl').classList.toggle('off', !S.main);
    $('#sizeDown').disabled = !S.main || S.share <= 0.5;
    $('#sizeUp').disabled = !S.main || S.share >= 0.95;
    $('#sizeVal').textContent = Math.round(S.share * 100) + '%';
    $('#chatBtn').setAttribute('aria-pressed', String(S.chat));
    renderChatTabs();
    const target = S.chatKey ? active().find((c) => keyOf(c) === S.chatKey) : null;
    if (S.chat) chat.show(target || null);
    else chat.stop();
    layout();
  }

  function renderChips() {
    $('#chips').replaceChildren(...S.channels.map((c) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.dataset.key = keyOf(c);
      b.setAttribute('aria-pressed', String(c.on));
      b.title = c.on ? '끄기' : '켜기';
      b.style.setProperty('--c', PLATFORM[c.type].color);
      const i = document.createElement('i');
      const nm = document.createElement('span');
      nm.className = 'nm';
      nm.textContent = displayName(c);
      b.append(i, nm);
      return b;
    }));
  }

  $('#chips').addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('.chip') : null;
    if (!b) return;
    const key = b.dataset.key;
    commit((s) => { const c = s.channels.find((x) => keyOf(x) === key); if (c) c.on = !c.on; });
  });

  function renderChatTabs() {
    const box = $('#chat .tabs');
    box.replaceChildren(...active().map((c) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.dataset.key = keyOf(c);
      b.setAttribute('aria-selected', String(keyOf(c) === S.chatKey));
      b.style.setProperty('--c', PLATFORM[c.type].color);
      const i = document.createElement('i');
      const sp = document.createElement('span');
      sp.textContent = displayName(c);
      b.append(i, sp);
      return b;
    }));
  }
  $('#chat .tabs').addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('button[data-key]') : null;
    if (b) commit((s) => { s.chatKey = b.dataset.key; }, false);
  });
  $('#chatClose').addEventListener('click', () => commit((s) => { s.chat = false; }));
  $('#chatBtn').addEventListener('click', () => commit((s) => { s.chat = !s.chat; }));

  /* ---------- 타일 ---------- */

  function syncTiles() {
    const want = active();
    const keys = new Set(want.map(keyOf));
    for (const [k, t] of tiles) if (!keys.has(k)) { destroyTile(t); tiles.delete(k); }
    for (const c of want) {
      const k = keyOf(c);
      const t = tiles.get(k);
      if (!t) createTile(c);
      else if (c.name && t.item.name !== c.name) { t.item.name = c.name; $('.name', t.el).textContent = c.name; }
    }
    for (const t of tiles.values()) {
      const isMain = S.main === t.key;
      t.el.classList.toggle('main', isMain);
      t.el.classList.toggle('dim', !!S.main && !isMain);
      const sb = $('.star', t.el);
      if (sb) setStar(sb, t.item);
      const mb = $('[data-act="main"]', t.el);
      mb.innerHTML = isMain ? ICON.unmain : ICON.main;
      const label = isMain ? '격자로 돌아가기' : '메인으로 크게';
      mb.title = label;
      mb.setAttribute('aria-label', label);
    }
  }

  function createTile(c) {
    const p = PLATFORM[c.type];
    const key = keyOf(c);
    const el = document.createElement('div');
    el.className = 'tile';
    el.dataset.key = key;
    const vol = prefs.vol[key] != null ? prefs.vol[key] : 80;
    el.innerHTML = `
      <div class="cap" draggable="true" title="끌어서 순서 바꾸기">
        <span class="plat" style="--c:${p.color}">${p.label}</span>
        <span class="name"></span>
        <span class="badge">메인</span>
        <button type="button" class="altb" data-act="alt" hidden></button>
        <span class="acts">
          ${canVolume(c.type) ? `<span class="vol"><button type="button" data-act="mute" title="소리 켜기" aria-label="소리 켜기">${ICON.muted}</button><input type="range" min="0" max="100" step="1" value="${vol}" aria-label="볼륨"><span class="v">${vol}</span></span>` : ''}
          ${c.type === 'chzzkq' ? '' : `<button type="button" class="star" data-act="fav">${ICON.star}</button>`}
          <button type="button" data-act="main"></button>
          <button type="button" data-act="chat" title="이 방송 채팅 보기" aria-label="이 방송 채팅 보기">${ICON.chat}</button>
          <a target="_blank" rel="noopener" title="원래 사이트에서 열기" aria-label="원래 사이트에서 열기">${ICON.open}</a>
          <button type="button" data-act="off" title="이 방송 끄기" aria-label="이 방송 끄기">${ICON.off}</button>
        </span>
      </div>
      <div class="alttag" hidden></div>
      <div class="status" hidden></div>`;
    $('.name', el).textContent = displayName(c);
    $('.acts a', el).href = sourceUrl(c);
    stage.append(el);
    const t = { key, el, item: { ...c }, muted: true, vol, frame: null, video: null, hls: null, timer: null, failures: 0 };
    tiles.set(key, t);
    const range = $('input[type="range"]', el);
    if (range) range.addEventListener('input', () => setVolume(t, Number(range.value)));
    mount(t);
  }

  function destroyTile(t) {
    teardown(t);
    t.el.remove();
  }

  function alive(t) { return tiles.get(t.key) === t; }

  async function mount(t) {
    const c = t.item;
    if (c.type === 'chzzk') return mountChzzk(t);
    if (c.type === 'soop') return mountSoop(t);
    if (c.type === 'chzzkq') {
      const why = pendingFail.get(c.id);
      if (!why) return setStatus(t, 'loading', { text: `치지직에서 '${c.id}' 찾는 중…` });
      return setStatus(t, 'error', why === 'nobackend'
        ? { title: '치지직은 서버가 있어야 볼 수 있어요', text: 'README의 방법대로 서버와 함께 열어 주세요.' }
        : { title: `'${c.id}' 채널을 찾지 못했어요`, text: '홈에서 이름으로 검색해서 다시 추가해 주세요.' });
    }
    if (c.type === 'yth') {
      setStatus(t, 'loading');
      const r = await api(`/api/youtube/resolve?handle=${encodeURIComponent(c.id)}`);
      if (!alive(t)) return;
      if (r.noBackend) return setStatus(t, 'error', { title: '유튜브 @핸들 주소는 서버가 필요해요', text: '라이브 영상 주소(watch?v=…)나 채널 ID(UC…)로 넣어 주세요.' });
      const id = r.data && r.data.channelId;
      if (!id) return setStatus(t, 'error', { title: '유튜브 채널을 찾지 못했어요', text: '@' + c.id + ' 핸들이 맞는지 확인해 주세요.', retry: true });
      setStatus(t, null);
      return addFrame(t, embedUrl(c, id));
    }
    addFrame(t, embedUrl(c));
  }

  function addFrame(t, src, kind) {
    t.frameKind = kind || (isYT(t.item.type) ? 'yt' : 'embed');
    const f = document.createElement('iframe');
    f.src = src;
    f.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media';
    f.allowFullscreen = true;
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    f.title = PLATFORM[t.item.type].label + ' ' + displayName(t.item);
    if (t.frameKind === 'yt') {
      // 플레이어가 준비되면 저장된 볼륨을 적용하고, 오류(퍼가기 금지 영상 등) 소식을 받도록 등록
      f.addEventListener('load', () => {
        setTimeout(() => {
          ytCommand(t, 'setVolume', [t.vol]);
          if (f.contentWindow) f.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: t.key }), 'https://www.youtube.com');
        }, 1200);
      });
    }
    t.el.prepend(f);
    t.frame = f;
  }

  async function mountChzzk(t) {
    setStatus(t, 'loading');
    const r = await api(`/api/chzzk/${t.item.id}`);
    if (!alive(t)) return;
    if (r.noBackend) {
      return setStatus(t, 'error', {
        title: '치지직은 서버가 있어야 볼 수 있어요',
        text: '치지직은 다른 사이트에 플레이어를 띄우는 걸 막아 둬서, 이 사이트의 서버로 영상 주소를 받아 직접 재생해요. README의 방법대로 열어 주세요.',
      });
    }
    if (r.netError || !r.ok) return setStatus(t, 'error', { title: '방송 정보를 받지 못했어요', text: '잠시 뒤 다시 시도해 주세요.', retry: true });
    const d = r.data;
    if (d.name && d.name !== t.item.name) {
      t.item.name = d.name;
      $('.name', t.el).textContent = d.name;
      const key = t.key;
      commit((s) => { const c = s.channels.find((x) => keyOf(x) === key); if (c) c.name = String(d.name).slice(0, 60); }, false);
    }
    if (!d.live) {
      if (altOf(t.item).mode !== 'off') return mountAlt(t);
      setStatus(t, 'error', { title: '지금은 방송 중이 아니에요', text: '1분마다 다시 확인해요.', retry: true });
      t.timer = setTimeout(() => remount(t), 60000);
      return;
    }
    if (!d.hls) {
      return setStatus(t, 'error', d.adult
        ? { title: '연령 제한 방송이에요', text: '로그인이 필요한 방송이라 여기서는 재생할 수 없어요.' }
        : { title: '재생 주소를 받지 못했어요', text: '잠시 뒤 다시 시도하거나 원래 사이트에서 열어 주세요.', retry: true });
    }
    playHls(t, d.hls);
  }

  async function mountSoop(t) {
    if (altOf(t.item).mode === 'off') return addFrame(t, embedUrl(t.item));
    setStatus(t, 'loading');
    const r = await api(`/api/soop/${t.item.id}`);
    if (!alive(t)) return;
    if (r.ok && r.data && r.data.live === false) return mountAlt(t);
    setStatus(t, null);
    addFrame(t, embedUrl(t.item));
    if (r.ok) startPoll(t, false); // 방송이 끝나면 다시보기로
  }

  async function isLive(c) {
    const r = await api(c.type === 'chzzk' ? `/api/chzzk/${c.id}` : `/api/soop/${c.id}`);
    return r.ok && r.data && typeof r.data.live === 'boolean' ? r.data.live : null;
  }

  // 1분마다 방송 상태를 확인해서 바뀌면(시작/끝) 다시 틀기
  function startPoll(t, nowOffline) {
    clearInterval(t.poll);
    t.poll = setInterval(async () => {
      if (!alive(t) || document.hidden) return;
      const live = await isLive(t.item);
      if (!alive(t) || live === null) return;
      if (nowOffline ? live : !live) {
        if (nowOffline) toast(`${displayName(t.item)} 방송이 시작돼서 생방송으로 바꿨어요`);
        remount(t);
      }
    }, 60000);
  }

  function setAltInfo(t, kind, title) {
    const b = $('.altb', t.el);
    const tag = $('.alttag', t.el);
    if (!b || !tag) return;
    if (!kind) { b.hidden = true; tag.hidden = true; return; }
    const other = kind === 'yt' ? 'vod' : 'yt';
    b.hidden = false;
    b.textContent = ALT_LABEL[kind];
    b.title = `오프라인이라 ${ALT_LABEL[kind]}를 틀고 있어요. 눌러서 ${ALT_LABEL[other]}로 바꾸기`;
    b.setAttribute('aria-label', b.title);
    tag.hidden = false;
    tag.innerHTML = '<span class="k"></span><span class="v"></span>';
    $('.k', tag).textContent = '오프라인 · ' + ALT_LABEL[kind];
    $('.v', tag).textContent = title || '';
  }

  // 방송이 꺼져 있을 때: 설정에 따라 다시보기나 유튜브
  async function mountAlt(t, forceMode) {
    const c = t.item;
    const a = altOf(c);
    const mode = forceMode || a.mode;
    teardown(t);
    t.alt = mode;
    startPoll(t, true);
    if (mode === 'yt') {
      setStatus(t, 'loading', { text: '유튜브 영상을 불러오는 중…' });
      const ch = await ensureYt(c);
      if (!alive(t) || t.alt !== mode) return;
      if (!ch) return setStatus(t, 'error', { title: '지금은 방송 중이 아니에요', text: '연결할 유튜브 채널을 찾지 못했어요. 홈 화면 카드의 펼쳐보기에서 채널을 골라 주세요.', retry: true });
      const pick = a.pick && a.pick.kind === 'yt' ? a.pick : null;
      let src;
      if (pick) src = `https://www.youtube.com/embed/${pick.id}?${ytParams()}`;
      else {
        // 최신 영상부터 차례로: 첫 영상 + 이어서 볼 영상들
        const vids = (await getYtVideos(ch.id)) || [];
        if (!alive(t) || t.alt !== mode) return;
        const ids = vids.map((x) => x.id);
        src = ids.length
          ? `https://www.youtube.com/embed/${ids[0]}?playlist=${ids.slice(1, 10).join(',')}&${ytParams()}`
          : `https://www.youtube.com/embed/videoseries?list=UU${ch.id.slice(2)}&${ytParams()}`;
      }
      setStatus(t, null);
      addFrame(t, src, 'yt');
      setAltInfo(t, 'yt', pick ? pick.title : `${ch.name} 최신 영상`);
      return;
    }
    setStatus(t, 'loading', { text: '다시보기를 불러오는 중…' });
    const picked = a.pick && a.pick.kind === 'vod' ? a.pick : null;
    let v = picked;
    let rest = [];
    if (!v) {
      const list = ((await getVods(c)) || []).filter((x) => !x.locked);
      v = list[0];
      rest = list.slice(1, 3);
    }
    if (!alive(t) || t.alt !== mode) return;
    if (!v) {
      // 다시보기가 없으면 유튜브로 대신
      if (!forceMode) return mountAlt(t, 'yt');
      return setStatus(t, 'error', { title: '지금은 방송 중이 아니에요', text: '볼 수 있는 다시보기가 없어요.', retry: true });
    }
    if (c.type === 'soop') {
      setStatus(t, null);
      addFrame(t, `https://vod.sooplive.com/player/${encodeURIComponent(v.id)}/embed?showChat=false&autoPlay=true&mutePlay=true`, 'soopvod');
      setAltInfo(t, 'vod', v.title);
      return;
    }
    let r = await api(`/api/chzzk-vod/${encodeURIComponent(v.id)}`);
    // 최신 자동일 때는 재생이 안 되는 영상을 건너뛰고 다음 것을 시도
    while (!(r.ok && r.data && r.data.src) && rest.length && alive(t) && t.alt === mode) {
      v = rest.shift();
      r = await api(`/api/chzzk-vod/${encodeURIComponent(v.id)}`);
    }
    if (!alive(t) || t.alt !== mode) return;
    const d = r.ok && r.data;
    if (!d || !d.src) {
      return setStatus(t, 'error', {
        title: '다시보기를 재생하지 못했어요',
        text: d && d.error === 'adult' ? '연령 제한 영상이라 여기서는 볼 수 없어요.' : '원래 사이트에서 열거나 펼쳐보기에서 다른 영상을 골라 주세요.',
        retry: true,
      });
    }
    playHls(t, d.src, d.kind === 'mp4' ? 'mp4' : 'hls');
    t.alt = mode;
    setAltInfo(t, 'vod', d.title || v.title);
  }

  function playHls(t, src, vod) {
    const v = document.createElement('video');
    v.muted = t.muted;
    v.volume = t.vol / 100;
    v.autoplay = true;
    v.playsInline = true;
    v.controls = true;
    t.el.prepend(v);
    t.video = v;
    setStatus(t, null);
    v.addEventListener('playing', () => { t.failures = 0; t.recovered = false; });
    // 플레이어 자체 볼륨 버튼을 써도 위쪽 조절기와 맞춥니다.
    v.addEventListener('volumechange', () => {
      if (t.video !== v) return;
      if (v.muted !== t.muted) setMuted(t, v.muted, true);
      const nv = Math.round(v.volume * 100);
      if (nv !== t.vol) setVolume(t, nv, true);
    });

    const Hls = window.Hls;
    if (vod === 'mp4') {
      v.src = src; // 파일 하나짜리 다시보기
    } else if (Hls && Hls.isSupported()) {
      const cfg = { capLevelToPlayerSize: true, backBufferLength: 30 };
      // 치지직 다시보기는 처음 주소에만 인증값(?__gda__=…)이 붙어 있어서, 이어지는 요청에도 같은 값을 붙여야 받아져요
      const token = vod === 'hls' ? (src.match(/[?&](__gda__=[^&#]+)/) || [])[1] : null;
      if (token) {
        cfg.xhrSetup = (xhr, url) => {
          if (!/[?&]__gda__=/.test(url)) xhr.open('GET', url + (url.includes('?') ? '&' : '?') + token, true);
        };
      }
      const hls = new Hls(cfg);
      t.hls = hls;
      hls.on(Hls.Events.ERROR, (_, e) => {
        if (!e.fatal) return;
        if (e.type === Hls.ErrorTypes.MEDIA_ERROR && !t.recovered) {
          t.recovered = true;
          hls.recoverMediaError();
          return;
        }
        // 주소가 만료됐거나 방송이 끝났을 수 있으니 정보를 새로 받아 다시 시작
        t.failures += 1;
        teardown(t);
        if (t.failures <= 3) {
          setStatus(t, 'loading');
          t.timer = setTimeout(() => (vod ? mountAlt(t) : mountChzzk(t)), 2500 * t.failures);
        } else {
          setStatus(t, 'error', { title: '영상을 재생하지 못했어요', text: '네트워크 문제이거나 치지직 쪽에서 재생을 막았을 수 있어요.', retry: true });
        }
      });
      hls.loadSource(src);
      hls.attachMedia(v);
    } else if (v.canPlayType('application/vnd.apple.mpegurl')) {
      v.src = src; // 사파리는 HLS를 바로 재생
    } else {
      teardown(t);
      setStatus(t, 'error', { title: '이 브라우저는 이 영상 형식을 재생하지 못해요' });
      return;
    }
    const pr = v.play();
    if (pr && pr.catch) pr.catch(() => {});
  }

  function teardown(t) {
    clearTimeout(t.timer);
    t.timer = null;
    clearInterval(t.poll);
    t.poll = null;
    t.alt = null;
    t.frameKind = null;
    setAltInfo(t, null);
    if (t.hls) { t.hls.destroy(); t.hls = null; }
    if (t.video) { t.video.removeAttribute('src'); t.video.load(); t.video.remove(); t.video = null; }
    if (t.frame) { t.frame.remove(); t.frame = null; }
  }

  function remount(t) {
    teardown(t);
    t.failures = 0;
    mount(t);
  }

  function setStatus(t, kind, o = {}) {
    const s = $('.status', t.el);
    if (!kind) { s.hidden = true; s.replaceChildren(); return; }
    s.hidden = false;
    if (kind === 'loading') {
      s.innerHTML = '<div class="spin"></div><p></p>';
      $('p', s).textContent = o.text || '확인 중…';
      return;
    }
    s.innerHTML = '<strong></strong><p></p><div class="row"></div>';
    $('strong', s).textContent = o.title || '';
    $('p', s).textContent = o.text || '';
    const row = $('.row', s);
    if (o.retry) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = '다시 시도';
      b.addEventListener('click', () => remount(t));
      row.append(b);
    }
    const a = document.createElement('a');
    a.href = sourceUrl(t.item);
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = '원래 사이트에서 열기';
    row.append(a);
  }

  /* ---------- 소리 ---------- */

  // 오프라인이라 유튜브를 트는 중에 볼 수 없는 영상이 나오면 다음 영상으로
  window.addEventListener('message', (e) => {
    if (e.origin !== 'https://www.youtube.com' || typeof e.data !== 'string') return;
    let d;
    try { d = JSON.parse(e.data); } catch (err) { return; }
    if (!d || d.event !== 'onError') return;
    for (const t of tiles.values()) {
      if (t.frame && t.frame.contentWindow === e.source && t.alt === 'yt') {
        t.ytErrors = (t.ytErrors || 0) + 1;
        if (t.ytErrors <= 5) ytCommand(t, 'nextVideo');
      }
    }
  });

  function ytCommand(t, func, args) {
    if (!t.frame || t.frameKind !== 'yt' || !t.frame.contentWindow) return;
    t.frame.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args: args || [] }), 'https://www.youtube.com');
  }

  function setMuted(t, muted, fromPlayer) {
    t.muted = muted;
    if (t.video && !fromPlayer) t.video.muted = muted;
    ytCommand(t, muted ? 'mute' : 'unMute');
    const b = $('[data-act="mute"]', t.el);
    if (b) {
      b.innerHTML = muted ? ICON.muted : ICON.sound;
      b.classList.toggle('on', !muted);
      const label = muted ? '소리 켜기' : '음소거';
      b.title = label;
      b.setAttribute('aria-label', label);
    }
  }

  function setVolume(t, v, fromPlayer) {
    t.vol = Math.max(0, Math.min(100, Math.round(v)));
    prefs.vol[t.key] = t.vol;
    savePrefs();
    if (t.video && !fromPlayer) t.video.volume = t.vol / 100;
    ytCommand(t, 'setVolume', [t.vol]);
    const range = $('input[type="range"]', t.el);
    if (range && Number(range.value) !== t.vol) range.value = String(t.vol);
    const lab = $('.vol .v', t.el);
    if (lab) lab.textContent = String(t.vol);
    if (!fromPlayer && t.muted && t.vol > 0) setMuted(t, false);
    if (!fromPlayer && t.vol === 0 && !t.muted) setMuted(t, true);
  }

  // 메인을 고르면 메인 방송 소리만 켜고, 여기서 조절할 수 있는 나머지는 끕니다.
  function focusAudio(key) {
    const t = tiles.get(key);
    if (!t) return;
    if (canVolume(t.item.type)) {
      for (const o of tiles.values()) if (o !== t && canVolume(o.item.type) && !o.muted) setMuted(o, true);
      if (t.muted) setMuted(t, false);
    } else {
      toast(`${PLATFORM[t.item.type].label} 소리는 방송 화면 안의 볼륨 버튼으로 조절해 주세요`);
    }
  }

  /* ---------- 배치 ---------- */

  function fitOne(W, H) {
    const w = Math.max(0, Math.min(W, (H * 16) / 9));
    return { w, h: (w * 9) / 16 };
  }

  // 영역 안에 16:9 타일 n개를 가장 크게 들어가도록 줄과 칸 수를 고릅니다.
  function placeGrid(keys, x, y, W, H, out) {
    const n = keys.length;
    if (!n || W <= 0 || H <= 0) return;
    let best = null;
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      let w = (W - GAP * (cols - 1)) / cols;
      let h = (w * 9) / 16;
      if (h * rows + GAP * (rows - 1) > H) {
        h = (H - GAP * (rows - 1)) / rows;
        w = (h * 16) / 9;
      }
      if (!best || w > best.w + 0.5) best = { cols, rows, w, h };
    }
    const { cols, rows, w, h } = best;
    const oy = y + (H - (rows * h + GAP * (rows - 1))) / 2;
    keys.forEach((k, i) => {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const inRow = r === rows - 1 ? n - cols * (rows - 1) : cols;
      const ox = x + (W - (inRow * w + GAP * (inRow - 1))) / 2;
      out.set(k, { x: ox + c * (w + GAP), y: oy + r * (h + GAP), w, h });
    });
  }

  // 메인 크게: 메인을 왼쪽 위에 두고, 나머지는 메인 오른쪽 세로줄과 메인 아래를 ㄴ자로 채웁니다.
  // 메인 크기 = 무대에 한 화면만 띄울 때 크기 × S.share. 나머지는 메인의 60%를 넘지 않게.
  function placeMain(mainKey, rest, W, H, out) {
    const mw = fitOne(W, H).w * S.share;
    const mh = (mw * 9) / 16;
    const rw = W - mw - GAP; // 오른쪽 세로줄 너비
    const bh = H - mh - GAP; // 메인 아래 높이
    const fit = (len, size) => (len > 0 ? Math.max(0, Math.floor((len + GAP) / (size + GAP))) : 0);
    const cap = (tw) => {
      const th = (tw * 9) / 16;
      const colsR = fit(rw, tw);
      const rowsR = fit(H, th);
      const colsB = fit(mw, tw);
      const rowsB = fit(bh, th);
      return { colsR, rowsR, colsB, rowsB, total: colsR * rowsR + colsB * rowsB };
    };
    let lo = 24;
    let hi = Math.max(lo, mw * 0.6);
    if (cap(lo).total < rest.length) {
      // 너무 많아서 ㄴ자에 안 들어가면 단순하게 위아래로 나눔
      placeGrid([mainKey], GAP, GAP, W, H * S.share - GAP / 2, out);
      placeGrid(rest, GAP, GAP + H * S.share + GAP / 2, W, H * (1 - S.share) - GAP / 2, out);
      return;
    }
    for (let i = 0; i < 28; i++) {
      const mid = (lo + hi) / 2;
      if (cap(mid).total >= rest.length) lo = mid; else hi = mid;
    }
    const tw = lo;
    const th = (tw * 9) / 16;
    const c = cap(tw);
    const rects = [[mainKey, { x: 0, y: 0, w: mw, h: mh }]];
    let i = 0;
    for (let r = 0; r < c.rowsR && i < rest.length; r++) {
      for (let col = 0; col < c.colsR && i < rest.length; col++) rects.push([rest[i++], { x: mw + GAP + col * (tw + GAP), y: r * (th + GAP), w: tw, h: th }]);
    }
    for (let r = 0; r < c.rowsB && i < rest.length; r++) {
      for (let col = 0; col < c.colsB && i < rest.length; col++) rects.push([rest[i++], { x: col * (tw + GAP), y: mh + GAP + r * (th + GAP), w: tw, h: th }]);
    }
    // 전체 묶음을 무대 가운데로
    const maxX = Math.max(...rects.map(([, q]) => q.x + q.w));
    const maxY = Math.max(...rects.map(([, q]) => q.y + q.h));
    const dx = GAP + (W - maxX) / 2;
    const dy = GAP + (H - maxY) / 2;
    for (const [k, q] of rects) out.set(k, { x: q.x + dx, y: q.y + dy, w: q.w, h: q.h });
  }

  function layout() {
    if (S.view !== 'watch') return;
    const W = stage.clientWidth - GAP * 2;
    const H = stage.clientHeight - GAP * 2;
    if (W <= 0 || H <= 0) return;
    const order = active().map(keyOf).filter((k) => tiles.has(k));
    const rects = new Map();
    if (S.main && order.length > 1 && order.includes(S.main)) {
      placeMain(S.main, order.filter((k) => k !== S.main), W, H, rects);
    } else {
      placeGrid(order, GAP, GAP, W, H, rects);
    }
    for (const [k, r] of rects) {
      const s = tiles.get(k).el.style;
      s.left = r.x + 'px';
      s.top = r.y + 'px';
      s.width = r.w + 'px';
      s.height = r.h + 'px';
    }
  }

  function setMain(key) {
    const was = S.main;
    commit((s) => {
      if (s.main === key) s.main = null;
      else { s.main = key; s.chatKey = key; }
    });
    if (S.main && S.main !== was) focusAudio(S.main);
  }

  function changeShare(d) {
    if (!S.main) return;
    commit((s) => { s.share = Math.round((s.share + d) * 100) / 100; }, false);
  }

  stage.addEventListener('click', (e) => {
    const btn = e.target instanceof Element ? e.target.closest('button[data-act]') : null;
    if (!btn) return;
    const key = btn.closest('.tile').dataset.key;
    const t = tiles.get(key);
    const act = btn.dataset.act;
    if (act === 'main') setMain(key);
    else if (act === 'alt' && t && t.alt) {
      const c = S.channels.find((x) => keyOf(x) === key);
      if (c) { setAlt(c, { mode: t.alt === 'yt' ? 'vod' : 'yt', pick: null }); remount(t); }
    }
    else if (act === 'fav') { const c = S.channels.find((x) => keyOf(x) === key); if (c) toggleFav(c); }
    else if (act === 'mute' && t) setMuted(t, !t.muted);
    else if (act === 'chat') commit((s) => { s.chat = true; s.chatKey = key; });
    else if (act === 'off') commit((s) => { const c = s.channels.find((x) => keyOf(x) === key); if (c) c.on = false; });
  });
  stage.addEventListener('dblclick', (e) => {
    const cap = e.target instanceof Element ? e.target.closest('.cap') : null;
    if (cap && !(e.target instanceof Element && e.target.closest('button, a, input'))) setMain(cap.parentElement.dataset.key);
  });

  $('#layGrid').addEventListener('click', () => commit((s) => { s.main = null; }));
  $('#layMain').addEventListener('click', () => {
    if (S.main) return;
    const first = S.chatKey || (active()[0] && keyOf(active()[0]));
    if (first) setMain(first);
  });
  $('#sizeDown').addEventListener('click', () => changeShare(-0.05));
  $('#sizeUp').addEventListener('click', () => changeShare(0.05));

  // 끌어서 순서 바꾸기. 끄는 동안 플레이어가 마우스를 가로채지 않게 막습니다.
  let dragKey = null;
  const tileAt = (e) => (e.target instanceof Element ? e.target.closest('.tile') : null);
  const clearDrop = () => { for (const el of stage.querySelectorAll('.tile.drop')) el.classList.remove('drop'); };
  const endDrag = () => { dragKey = null; stage.classList.remove('dragging'); clearDrop(); };
  stage.addEventListener('dragstart', (e) => {
    const cap = e.target instanceof Element ? e.target.closest('.cap') : null;
    if (!cap) return;
    dragKey = cap.parentElement.dataset.key;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-multiview', dragKey);
    stage.classList.add('dragging');
  });
  stage.addEventListener('dragover', (e) => {
    if (!dragKey) return;
    e.preventDefault();
    const tile = tileAt(e);
    clearDrop();
    if (tile && tile.dataset.key !== dragKey) tile.classList.add('drop');
  });
  stage.addEventListener('drop', (e) => {
    e.preventDefault();
    const tile = tileAt(e);
    const from = dragKey;
    endDrag();
    if (!from || !tile || tile.dataset.key === from) return;
    const to = tile.dataset.key;
    commit((s) => {
      const a = s.channels.findIndex((c) => keyOf(c) === from);
      const b = s.channels.findIndex((c) => keyOf(c) === to);
      if (a < 0 || b < 0) return;
      const [m] = s.channels.splice(a, 1);
      s.channels.splice(b, 0, m);
    });
  });
  stage.addEventListener('dragend', endDrag);

  const ro = new ResizeObserver(() => layout());
  ro.observe(stage);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) layout(); });

  /* ---------- 기타 ---------- */

  function toggleFullscreen() {
    const d = document;
    const pr = d.fullscreenElement ? d.exitFullscreen() : (d.documentElement.requestFullscreen && d.documentElement.requestFullscreen());
    if (pr && pr.catch) pr.catch(() => toast('이 브라우저에서는 전체화면을 쓸 수 없어요'));
  }
  $('#fsBtn').addEventListener('click', toggleFullscreen);

  let toastTimer = null;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  /* ---------- 계정: 로그인 · 회원가입 · 메일 인증 · 내 방송을 계정에 저장 ---------- */

  // 로그인하면 내 방송(화면 구성)·즐겨찾기·다시보기 설정·음량을 계정에 올려 두고,
  // 다른 컴퓨터에서 로그인하면 그대로 내려받아요. 바뀔 때마다 1.5초 뒤에 저장.
  const SYNC = 'multiview:sync';
  let acctOff = false; // 서버에 계정 기능이 없으면 버튼을 숨겨요
  let mailOn = true;
  let syncNote = '';

  function loadSync() {
    try {
      const o = JSON.parse(localStorage.getItem(SYNC) || '{}');
      return { u: typeof o.u === 'string' ? o.u : null, at: Number(o.at) || 0, dirty: !!o.dirty };
    } catch (e) {
      return { u: null, at: 0, dirty: false };
    }
  }
  function saveSync() {
    try { localStorage.setItem(SYNC, JSON.stringify(syncState)); } catch (e) { /* 저장 불가 */ }
  }
  function cleanVol(o) {
    const out = {};
    if (!o || typeof o !== 'object') return out;
    for (const k of Object.keys(o).slice(0, 100)) {
      const v = Number(o[k]);
      if (Number.isFinite(v) && v >= 0 && v <= 100) out[k] = v;
    }
    return out;
  }
  function localData() {
    const st = snapshot();
    return {
      v: 1,
      st: { channels: st.channels, main: st.main, share: st.share, chat: st.chat, chatKey: st.chatKey },
      prefs: { favs: prefs.favs, alt: prefs.alt, plat: prefs.plat, vol: prefs.vol },
    };
  }

  // 이 브라우저에서 뭔가 바뀌면(로그인 중일 때만) 잠깐 뒤에 계정에 올려요.
  function markDirty() {
    if (!account || applyingRemote) return;
    if (!syncState.dirty) { syncState.dirty = true; saveSync(); }
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => pushData(), 1500);
  }

  async function pushData(keepalive = false) {
    clearTimeout(syncTimer);
    if (!account) return;
    const data = localData();
    const sig = JSON.stringify(data);
    if (sig === lastPushed) {
      if (syncState.dirty) { syncState.dirty = false; saveSync(); }
      return;
    }
    setSyncNote('저장하는 중…');
    try {
      const r = await acctApi('/api/me/data', 'PUT', { data }, keepalive);
      lastPushed = sig;
      syncState = { u: account.username, at: r.updated, dirty: false };
      saveSync();
      setSyncNote(null);
    } catch (e) {
      if (e.code === 'login_needed') { signedOut('expired'); return; }
      setSyncNote('저장하지 못했어요. 잠시 뒤에 다시 해 볼게요');
      syncTimer = setTimeout(() => pushData(), 15000);
    }
  }

  // 계정에 저장돼 있던 데이터를 이 화면에 그대로 적용
  function applyRemote(data) {
    if (!data || typeof data !== 'object') return;
    applyingRemote = true;
    try {
      const p = data.prefs || {};
      prefs.favs = cleanFavs(Array.isArray(p.favs) ? p.favs : []);
      prefs.alt = cleanAlt(p.alt);
      prefs.plat = p.plat === 'soop' ? 'soop' : 'chzzk';
      prefs.vol = cleanVol(p.vol);
      savePrefs();
      const view = S.view;
      commit(() => { applySnapshot({ ...(data.st || {}), view }); }, false);
      syncPlats();
      if (!$('#favPop').hidden) renderFavs();
    } finally {
      applyingRemote = false;
    }
    lastPushed = JSON.stringify(localData());
  }

  function signedIn(r, how) {
    account = { username: r.user.username, email: r.user.email };
    const mine = syncState.u === account.username;
    if (how === 'boot' && mine) {
      // 새로고침: 이 브라우저에서 아직 못 올린 게 있으면 올리고, 다른 곳에서 바뀌었으면 받아요
      if (syncState.dirty) pushData();
      else if (r.data && r.updated > syncState.at) {
        applyRemote(r.data);
        syncState.at = r.updated;
        saveSync();
      } else lastPushed = r.data ? JSON.stringify(localData()) : null;
    } else if (r.data) {
      // 이 브라우저에서 처음 로그인: 계정에 저장된 목록으로 바꿔요
      applyRemote(r.data);
      syncState = { u: account.username, at: r.updated, dirty: false };
      saveSync();
      if (how !== 'boot') toast(`${account.username}님, 계정에 저장된 내 방송을 불러왔어요`);
    } else {
      // 계정에 아직 아무것도 없으면 지금 이 브라우저의 목록을 계정에 저장
      syncState = { u: account.username, at: 0, dirty: true };
      saveSync();
      pushData();
      if (how === 'signup') toast('가입을 마쳤어요. 이제 내 방송이 계정에 저장돼요');
      else if (how !== 'boot') toast(S.channels.length || prefs.favs.length ? '지금 목록을 계정에 저장했어요' : `${account.username}님, 반가워요`);
    }
    if (how === 'reset') toast('비밀번호를 바꾸고 로그인했어요');
    renderAcct();
  }

  // how: 'logout'(목록도 비움) | 'expired'(로그인 만료) | 'deleted'(탈퇴)
  function signedOut(how) {
    account = null;
    clearTimeout(syncTimer);
    syncState = { u: null, at: 0, dirty: false };
    saveSync();
    lastPushed = null;
    closeAcct();
    if (how === 'logout') {
      // 함께 쓰는 컴퓨터일 수 있으니 이 브라우저의 내 방송·즐겨찾기는 비워요(계정에는 그대로)
      prefs.favs = [];
      prefs.alt = {};
      prefs.vol = {};
      savePrefs();
      commit(() => { applySnapshot({ view: 'home', channels: [] }); });
      toast('로그아웃했어요. 이 브라우저의 목록은 비웠어요');
    } else if (how === 'deleted') {
      toast('탈퇴했어요. 계정과 계정에 저장된 목록을 지웠어요');
    } else {
      toast('로그인 시간이 끝났어요. 다시 로그인해 주세요');
    }
    renderAcct();
  }

  async function logout() {
    if (syncState.dirty) await pushData();
    try { await acctApi('/api/auth/logout', 'POST', {}); } catch (e) { /* 그래도 이 브라우저에선 로그아웃 */ }
    signedOut('logout');
  }

  async function initAccount() {
    syncState = loadSync();
    renderAcct();
    if (!isWeb) return;
    let r;
    try {
      r = await acctApi('/api/auth/me');
    } catch (e) {
      if (e.code !== 'network') { acctOff = true; renderAcct(); }
      return;
    }
    mailOn = r.mail !== false;
    if (r.user) signedIn(r, 'boot');
    else if (syncState.u) { syncState = { u: null, at: 0, dirty: false }; saveSync(); }
  }
  window.addEventListener('pagehide', () => { if (account && syncState.dirty) pushData(true); });

  async function acctApi(path, method = 'GET', data, keepalive = false) {
    let r;
    try {
      r = await fetch(path, {
        method,
        credentials: 'same-origin',
        keepalive,
        headers: data !== undefined ? { 'content-type': 'application/json' } : undefined,
        body: data !== undefined ? JSON.stringify(data) : undefined,
      });
    } catch (e) {
      throw Object.assign(new Error('network'), { code: 'network', info: {} });
    }
    let j = {};
    try { j = await r.json(); } catch (e) { j = {}; }
    if (!r.ok) throw Object.assign(new Error(j.error || 'http'), { code: j.error || 'http_' + r.status, status: r.status, info: j });
    return j;
  }

  // 비밀번호는 이 브라우저에서 PBKDF2로 20만 번 늘린 값만 서버로 보내요. 원래 비밀번호는 서버에 가지 않아요.
  async function stretch(username, pw) {
    const te = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: te.encode('nmv-account-v1:' + username), iterations: 200000 }, key, 256);
    return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function errText(e) {
    const i = (e && e.info) || {};
    const min = (s) => Math.max(1, Math.ceil((s || 60) / 60));
    switch (e && e.code) {
      case 'network': return '서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.';
      case 'bad_username': return '아이디는 영어 소문자·숫자·밑줄(_)로 4–20자예요.';
      case 'bad_email': return '메일 주소를 다시 확인해 주세요.';
      case 'username_taken': return '이미 쓰는 아이디예요. 다른 아이디를 골라 주세요.';
      case 'email_taken': return '이미 가입된 메일이에요. 로그인하거나 비밀번호 찾기를 써 주세요.';
      case 'bad_login': return '아이디나 비밀번호가 맞지 않아요.';
      case 'locked': return `여러 번 틀려서 잠시 막아 뒀어요. ${min(i.wait)}분 뒤에 다시 해 주세요.`;
      case 'bad_code': return i.left ? `코드가 맞지 않아요. ${i.left}번 더 넣어 볼 수 있어요.` : '6자리 숫자 코드를 넣어 주세요.';
      case 'code_expired': return '코드 시간(10분)이 지났어요. "코드 다시 보내기"를 눌러 주세요.';
      case 'too_many_tries': return '여러 번 틀렸어요. "코드 다시 보내기"로 새 코드를 받아 주세요.';
      case 'no_code': return '받은 코드가 없어요. "코드 다시 보내기"를 눌러 주세요.';
      case 'mail_wait': return `메일은 1분에 한 번 보낼 수 있어요. ${i.wait || 60}초 뒤에 다시 해 주세요.`;
      case 'mail_hour': return `이 메일로 너무 자주 보냈어요. ${min(i.wait)}분 뒤에 다시 해 주세요.`;
      case 'mail_day': return '오늘 보낼 수 있는 메일을 다 썼어요. 내일 다시 해 주세요.';
      case 'mail_off': return '메일 보내기가 아직 설정되지 않아서 지금은 가입하거나 비밀번호를 찾을 수 없어요.';
      case 'mail_failed': return '메일을 보내지 못했어요. 잠시 뒤에 다시 해 주세요.';
      case 'already_verified': return '이미 인증을 마친 계정이에요. 로그인해 주세요.';
      case 'bad_pw': return '비밀번호가 맞지 않아요.';
      case 'slow_down': return `요청이 너무 많아요. ${min(i.wait)}분 뒤에 다시 해 주세요.`;
      case 'db_off': return '계정 저장소가 아직 준비되지 않았어요. 잠시 뒤에 다시 해 주세요.';
      case 'login_needed': return '로그인 시간이 끝났어요. 다시 로그인해 주세요.';
      default: return '잠시 문제가 생겼어요. 다시 해 주세요.';
    }
  }

  /* 계정 버튼 · 내 계정 창 */

  function renderAcct() {
    const b = $('#acctBtn');
    b.hidden = !isWeb || acctOff;
    b.classList.toggle('in', !!account);
    $('#acctName').textContent = account ? account.username : '로그인';
    b.title = account ? `${account.username} · 내 계정` : '로그인 · 회원가입';
    b.setAttribute('aria-label', account ? `내 계정: ${account.username}` : '로그인');
    if (!account) closeAcct();
  }
  function setSyncNote(t) {
    if (t !== undefined) syncNote = t;
    const el = $('#acctSync');
    if (syncNote) el.textContent = syncNote;
    else if (syncState.at) el.textContent = '계정에 저장됨 · ' + new Date(syncState.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    else el.textContent = '';
  }
  function openAcct() {
    closePop();
    closeFav();
    $('#acctTitle').textContent = account.username;
    $('#acctMail').textContent = account.email;
    setSyncNote();
    $('#acctPop').hidden = false;
    $('#acctBtn').setAttribute('aria-expanded', 'true');
    $('#acctOut').focus();
  }
  function closeAcct() {
    const pop = $('#acctPop');
    if (pop.hidden) return;
    pop.hidden = true;
    $('#acctBtn').setAttribute('aria-expanded', 'false');
  }
  $('#acctBtn').addEventListener('click', () => {
    if (account) ($('#acctPop').hidden ? openAcct() : closeAcct());
    else showAuth('login');
  });
  document.addEventListener('pointerdown', (e) => {
    const pop = $('#acctPop');
    if (!pop.hidden && !pop.contains(e.target) && !$('#acctBtn').contains(e.target)) closeAcct();
  });
  $('#acctOut').addEventListener('click', logout);
  $('#acctDel').addEventListener('click', () => { closeAcct(); showAuth('del'); });

  /* 로그인 · 회원가입 창 */

  const auth = { view: 'login', username: '', email: '', mask: '', until: 0, timer: 0, busy: false };
  const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fld = (name, label, type, ac, attrs = '', hint = '') => `
      <div class="fld"><label for="af_${name}">${label}</label><input id="af_${name}" name="${name}" type="${type}" autocomplete="${ac}" ${attrs}>${hint ? `<small>${hint}</small>` : ''}</div>`;
  const idAttrs = () => `value="${escHtml(auth.username)}" autocapitalize="none" spellcheck="false" maxlength="20"`;
  const VIEWS = {
    login: () => `
      <h2 id="authTitle">로그인</h2>
      <p class="auth-sub">로그인하면 내 방송·즐겨찾기·다시보기 설정이 계정에 저장돼서, 다른 컴퓨터에서도 그대로 이어서 볼 수 있어요.</p>
      ${fld('username', '아이디', 'text', 'username', idAttrs())}
      ${fld('pw', '비밀번호', 'password', 'current-password')}
      <p class="auth-msg" aria-live="polite"></p>
      <button type="submit" class="primary wide">로그인</button>
      <div class="auth-links"><button type="button" class="link" data-go="forgot">비밀번호를 잊었어요</button><button type="button" class="link strong" data-go="signup">회원가입</button></div>`,
    signup: () => `
      <h2 id="authTitle">회원가입</h2>
      <p class="auth-sub">가입하면 메일로 6자리 인증 코드를 보내 드려요.</p>
      ${fld('username', '아이디', 'text', 'username', idAttrs(), '영어 소문자·숫자·밑줄(_) 4–20자')}
      ${fld('email', '메일', 'email', 'email', `value="${escHtml(auth.email)}" spellcheck="false" maxlength="254"`, '가입 인증과 비밀번호 찾기에만 써요')}
      ${fld('pw', '비밀번호', 'password', 'new-password', '', '8자 이상')}
      ${fld('pw2', '비밀번호 확인', 'password', 'new-password')}
      <p class="auth-msg" aria-live="polite"></p>
      <button type="submit" class="primary wide">인증 메일 받기</button>
      <div class="auth-links"><span>이미 계정이 있나요?</span><button type="button" class="link strong" data-go="login">로그인</button></div>`,
    verify: () => `
      <h2 id="authTitle">메일 인증</h2>
      <p class="auth-sub"><b>${escHtml(auth.mask)}</b> 메일로 보낸 6자리 코드를 넣어 주세요. 코드는 10분 동안 쓸 수 있어요.</p>
      ${fld('code', '인증 코드', 'text', 'one-time-code', 'class="code" inputmode="numeric" maxlength="6" spellcheck="false"')}
      <p class="auth-msg" aria-live="polite"></p>
      <button type="submit" class="primary wide">인증하고 시작하기</button>
      <div class="auth-links"><span>메일이 안 보이면 스팸함도 봐 주세요.</span><button type="button" class="link" data-act="resend">코드 다시 보내기</button></div>`,
    forgot: () => `
      <h2 id="authTitle">비밀번호 찾기</h2>
      <p class="auth-sub">가입할 때 쓴 메일을 넣으면 아이디와 비밀번호 재설정 코드를 보내 드려요.</p>
      ${fld('email', '메일', 'email', 'email', `value="${escHtml(auth.email)}" spellcheck="false" maxlength="254"`)}
      <p class="auth-msg" aria-live="polite"></p>
      <button type="submit" class="primary wide">코드 받기</button>
      <div class="auth-links"><button type="button" class="link" data-go="login">로그인으로 돌아가기</button></div>`,
    reset: () => `
      <h2 id="authTitle">새 비밀번호</h2>
      <p class="auth-sub"><b>${escHtml(auth.mask)}</b> 메일로 보낸 6자리 코드와 새 비밀번호를 넣어 주세요. 메일에 아이디도 적혀 있어요.</p>
      ${fld('code', '재설정 코드', 'text', 'one-time-code', 'class="code" inputmode="numeric" maxlength="6" spellcheck="false"')}
      ${fld('pw', '새 비밀번호', 'password', 'new-password', '', '8자 이상')}
      ${fld('pw2', '새 비밀번호 확인', 'password', 'new-password')}
      <p class="auth-msg" aria-live="polite"></p>
      <button type="submit" class="primary wide">비밀번호 바꾸고 로그인</button>
      <div class="auth-links"><button type="button" class="link" data-go="login">로그인으로 돌아가기</button><button type="button" class="link" data-act="resend">코드 다시 보내기</button></div>`,
    del: () => `
      <h2 id="authTitle">회원 탈퇴</h2>
      <p class="auth-sub"><b>${escHtml(account ? account.username : '')}</b> 계정과 계정에 저장된 내 방송·즐겨찾기를 지워요. 되돌릴 수 없어요. 이 브라우저에 보이는 목록은 그대로 남아요.</p>
      ${fld('pw', '비밀번호 확인', 'password', 'current-password')}
      <p class="auth-msg" aria-live="polite"></p>
      <button type="submit" class="danger wide">탈퇴하기</button>
      <div class="auth-links"><button type="button" class="link" data-act="close">그만두기</button></div>`,
  };

  function showAuth(view, msg, kind) {
    const dlg = $('#authDlg');
    auth.view = view;
    $('#authForm').innerHTML = VIEWS[view]();
    if (msg) say(msg, kind);
    else if ((view === 'signup' || view === 'forgot') && !mailOn) say(errText({ code: 'mail_off' }));
    updResend();
    if (!dlg.open) dlg.showModal();
    const ins = [...$('#authForm').querySelectorAll('input')];
    const first = ins.find((x) => !x.value) || ins[0];
    if (first) first.focus();
  }
  function closeAuth() {
    const dlg = $('#authDlg');
    if (dlg.open) dlg.close();
  }
  function say(msg, kind = 'err') {
    const el = $('#authForm .auth-msg');
    if (!el) return;
    el.textContent = msg || '';
    el.dataset.kind = kind;
  }
  function startCool(sec = 60) {
    auth.until = Date.now() + sec * 1000;
    updResend();
  }
  function updResend() {
    clearTimeout(auth.timer);
    const b = $('#authForm [data-act="resend"]');
    if (!b) return;
    const left = Math.ceil((auth.until - Date.now()) / 1000);
    b.disabled = left > 0;
    b.textContent = left > 0 ? `코드 다시 보내기 (${left}초)` : '코드 다시 보내기';
    if (left > 0) auth.timer = setTimeout(updResend, 1000);
  }

  const ID_RE = /^[a-z0-9_]{4,20}$/;
  const MAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  async function onAuthSubmit(f) {
    const v = (k) => (f.elements[k] ? String(f.elements[k].value) : '');
    const view = auth.view;
    if (view === 'login') {
      const username = v('username').trim().toLowerCase();
      auth.username = username;
      if (!ID_RE.test(username)) return say('아이디를 확인해 주세요. 영어 소문자·숫자·밑줄(_) 4–20자예요.');
      if (!v('pw')) return say('비밀번호를 넣어 주세요.');
      try {
        const r = await acctApi('/api/auth/login', 'POST', { username, pw: await stretch(username, v('pw')) });
        closeAuth();
        signedIn(r, 'login');
      } catch (e) {
        if (e.code !== 'not_verified') throw e;
        auth.mask = e.info.email;
        if (e.info.sent) startCool();
        showAuth('verify', e.info.sent ? '아직 메일 인증을 안 했어요. 새 코드를 보냈어요.' : '아직 메일 인증을 안 했어요. 받은 코드를 넣거나 "코드 다시 보내기"를 눌러 주세요.', 'ok');
      }
    } else if (view === 'signup') {
      const username = v('username').trim().toLowerCase();
      const email = v('email').trim().toLowerCase();
      auth.username = username;
      auth.email = email;
      if (!ID_RE.test(username)) return say(errText({ code: 'bad_username' }));
      if (!MAIL_RE.test(email)) return say(errText({ code: 'bad_email' }));
      if (v('pw').length < 8) return say('비밀번호는 8자 이상으로 해 주세요.');
      if (v('pw') !== v('pw2')) return say('비밀번호 확인이 맞지 않아요.');
      const r = await acctApi('/api/auth/signup', 'POST', { username, email, pw: await stretch(username, v('pw')) });
      auth.mask = r.email;
      startCool();
      showAuth('verify', '인증 메일을 보냈어요.', 'ok');
    } else if (view === 'verify') {
      const code = v('code').replace(/\D/g, '');
      if (code.length !== 6) return say('메일로 받은 6자리 숫자 코드를 넣어 주세요.');
      const r = await acctApi('/api/auth/verify', 'POST', { username: auth.username, code });
      closeAuth();
      signedIn(r, 'signup');
    } else if (view === 'forgot') {
      const email = v('email').trim().toLowerCase();
      auth.email = email;
      if (!MAIL_RE.test(email)) return say(errText({ code: 'bad_email' }));
      const r = await acctApi('/api/auth/forgot', 'POST', { email });
      auth.mask = r.email;
      startCool();
      showAuth('reset', '가입된 메일이면 코드를 보냈어요.', 'ok');
    } else if (view === 'reset') {
      const code = v('code').replace(/\D/g, '');
      if (code.length !== 6) return say('메일로 받은 6자리 숫자 코드를 넣어 주세요.');
      if (v('pw').length < 8) return say('비밀번호는 8자 이상으로 해 주세요.');
      if (v('pw') !== v('pw2')) return say('비밀번호 확인이 맞지 않아요.');
      const c = await acctApi('/api/auth/reset-check', 'POST', { email: auth.email, code });
      auth.username = c.username;
      const r = await acctApi('/api/auth/reset', 'POST', { email: auth.email, code, pw: await stretch(c.username, v('pw')) });
      closeAuth();
      signedIn(r, 'reset');
    } else if (view === 'del') {
      if (!account) return closeAuth();
      if (!v('pw')) return say('비밀번호를 넣어 주세요.');
      await acctApi('/api/auth/delete', 'POST', { pw: await stretch(account.username, v('pw')) });
      closeAuth();
      signedOut('deleted');
    }
  }

  $('#authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (auth.busy) return;
    auth.busy = true;
    const btn = e.target.querySelector('[type="submit"]');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = '잠시만요…';
    say('');
    try {
      await onAuthSubmit(e.target);
    } catch (err) {
      if (err.code === 'already_verified') showAuth('login', errText(err), 'ok');
      else {
        if (err.code === 'mail_wait') startCool(err.info.wait);
        say(errText(err));
      }
    } finally {
      auth.busy = false;
      if (btn.isConnected) { btn.disabled = false; btn.textContent = label; }
    }
  });

  $('#authForm').addEventListener('click', async (e) => {
    const b = e.target instanceof Element ? e.target.closest('button[type="button"]') : null;
    if (!b) return;
    if (b.dataset.go) {
      // 화면을 바꿔도 이미 쓴 아이디·메일은 그대로
      const f = $('#authForm');
      if (f.elements.username) auth.username = f.elements.username.value.trim().toLowerCase();
      if (f.elements.email) auth.email = f.elements.email.value.trim();
      showAuth(b.dataset.go);
    } else if (b.dataset.act === 'close') {
      closeAuth();
    } else if (b.dataset.act === 'resend' && !auth.busy) {
      auth.busy = true;
      try {
        if (auth.view === 'verify') auth.mask = (await acctApi('/api/auth/resend', 'POST', { username: auth.username })).email;
        else await acctApi('/api/auth/forgot', 'POST', { email: auth.email });
        startCool();
        say('새 코드를 보냈어요. 이전 코드는 이제 쓸 수 없어요.', 'ok');
      } catch (err) {
        if (err.code === 'mail_wait') startCool(err.info.wait);
        if (err.code === 'already_verified') showAuth('login', errText(err), 'ok');
        else say(errText(err));
      } finally {
        auth.busy = false;
      }
    }
  });
  $('#authClose').addEventListener('click', closeAuth);
  // 창 바깥(어두운 곳)을 눌렀다 떼면 닫기
  let downOnBackdrop = false;
  $('#authDlg').addEventListener('pointerdown', (e) => { downOnBackdrop = e.target === e.currentTarget; });
  $('#authDlg').addEventListener('click', (e) => { if (downOnBackdrop && e.target === e.currentTarget) closeAuth(); downOnBackdrop = false; });
  $('#authDlg').addEventListener('close', () => {
    clearTimeout(auth.timer);
    $('#authForm').replaceChildren();
    if (!$('#acctBtn').hidden) $('#acctBtn').focus();
  });

  document.addEventListener('keydown', (e) => {
    if ($('#authDlg').open) return; // 로그인 창은 창이 알아서(Esc로 닫힘)
    const typing = e.target instanceof Element && e.target.matches('input, textarea');
    if (e.key === 'Escape') {
      if (!$('#acctPop').hidden) { closeAcct(); $('#acctBtn').focus(); return; }
      if (!$('#favPop').hidden) { closeFav(); $('#favBtn').focus(); return; }
      if (!$('#addPop').hidden) { closePop(); return; }
      if (typing) { e.target.blur(); return; }
      if (S.view === 'watch' && S.main) commit((s) => { s.main = null; });
      return;
    }
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key.toLowerCase() === 'l') { toggleFavPop(); return; }
    if (S.view !== 'watch') return;
    const k = e.key.toLowerCase();
    if (k === 'c') commit((s) => { s.chat = !s.chat; });
    else if (k === 'f') toggleFullscreen();
    else if (k === '+' || k === '=') changeShare(0.05);
    else if (k === '-' || k === '_') changeShare(-0.05);
    else if (/^[1-9]$/.test(k)) {
      const c = active()[Number(k) - 1];
      if (c) setMain(keyOf(c));
    }
  });

  /* ---------- 시작 ---------- */

  function boot() {
    const st = history.state;
    if (st && st.mv) {
      // 새로고침: 브라우저가 기억하는 그 화면 그대로
      idx = st.idx || 0;
      applySnapshot(st.mv);
      normalize();
    } else {
      const fromUrl = location.hash.length > 1 ? fromHash(location.hash) : null;
      let saved = null;
      try { saved = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { saved = null; }
      applySnapshot(fromUrl || (saved && saved.channels ? { ...saved, view: 'home' } : { view: 'home', channels: DEFAULTS }));
      normalize();
      // 첫 기록은 항상 홈. 링크로 바로 시청 화면에 들어와도 뒤로가기를 누르면 홈으로 갑니다.
      const want = S.view;
      S.view = 'home';
      idx = 0;
      history.replaceState({ mv: snapshot(), idx: 0 }, '', '#' + toHash(snapshot()));
      if (want === 'watch' && active().length) {
        S.view = 'watch';
        idx = 1;
        history.pushState({ mv: snapshot(), idx: 1 }, '', '#' + toHash(snapshot()));
      }
      store(snapshot());
    }
    if (!isWeb) toast('파일을 바로 열면 대부분의 방송이 재생되지 않아요. README의 실행 방법을 봐 주세요');
    render();
    resolvePending();
    hideSplash();
  }

  // 로딩 화면: 홈으로 열 때는 "나만의 멀티뷰"가 흐려졌다 진해지기를 한 번 반 하고(약 2.7초) 사라짐.
  // 새로고침해서 바로 시청 화면으로 열 때는 방송을 기다리게 하지 않도록 바로 사라짐.
  function hideSplash() {
    const sp = $('#splash');
    if (!sp) return;
    const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const want = S.view === 'home' ? (calm ? 1000 : 2700) : 0;
    const wait = Math.max(0, want - performance.now());
    setTimeout(() => {
      sp.classList.add('out');
      setTimeout(() => sp.remove(), 600);
    }, wait);
  }

  boot();
  initAccount();
}
