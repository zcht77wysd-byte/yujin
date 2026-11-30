{
  'use strict';

  const { parseStream, splitInput, PLATFORM } = window.MV;
  const $ = (s, r = document) => r.querySelector(s);
  const STORE = 'multiview:v2';
  const PREFS = 'multiview:prefs';
  const MAX_ON = 12;
  const GAP = 6;
  const isWeb = /^https?:$/.test(location.protocol);

  // 처음 열었을 때 들어 있는 방송
  const DEFAULTS = [
    { type: 'chzzkq', id: '운타라', on: true },
    { type: 'soop', id: 'leesh2148', on: true },
  ];

  // 처음 열었을 때 즐겨찾기에 들어 있는 방송
  const DEFAULT_FAVS = [
    { type: 'chzzk', id: 'aedecd121e2cf471fd8510f980cac8b1', name: '운타라' },
    { type: 'soop', id: 'leesh2148', name: '고전파0' },
  ];
  const MAX_FAVS = 60;

  const ICON = {
    main: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>',
    unmain: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>',
    chat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>',
    open: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
    off: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v8M6.3 6.3a8 8 0 1 0 11.4 0"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>',
    muted: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9.5l4 5M21 9.5l-4 5"/></svg>',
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
  let prefs = loadPrefs();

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
      return { vol: p.vol || {}, found: p.found || {}, sse: !!p.sse, plat: p.plat === 'soop' ? 'soop' : 'chzzk', favs: cleanFavs(p.favs) };
    } catch (e) {
      return { vol: {}, found: {}, sse: false, plat: 'chzzk', favs: cleanFavs(null) };
    }
  }
  // 저장된 즐겨찾기를 믿을 수 있는 모양으로. 처음이면 기본 즐겨찾기.
  function cleanFavs(list) {
    if (!Array.isArray(list)) return DEFAULT_FAVS.map((f) => ({ ...f }));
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

  function goBack() {
    if (idx > 0) history.back();
    else if (S.view === 'watch') commit((s) => { s.view = 'home'; });
  }

  /* ---------- 그리기 ---------- */

  function render() {
    document.body.dataset.view = S.view;
    document.body.classList.toggle('chat-off', !S.chat);
    $('#backBtn').disabled = idx === 0 && S.view === 'home';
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
    if (!btn) return;
    const key = btn.closest('.card').dataset.key;
    const act = btn.dataset.act;
    if (act === 'fav') { const c = S.channels.find((x) => keyOf(x) === key); if (c) toggleFav(c); return; }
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
  $('#backBtn').addEventListener('click', goBack);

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
  // 목록 버튼 바로 아래, 오른쪽 끝을 맞춰서. 창 크기가 바뀌어도 화면 밖으로 나가지 않게.
  function placeFav() {
    const pop = $('#favPop');
    if (pop.hidden) return;
    const r = $('#favBtn').getBoundingClientRect();
    pop.style.left = Math.max(12, Math.min(window.innerWidth - pop.offsetWidth - 12, r.right - pop.offsetWidth)) + 'px';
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
      const label = p === 'soop' ? '아프리카(SOOP)' : '치지직';
      results.hidden = false;
      results.innerHTML = '<div class="msg"></div>';
      $('.msg', results).textContent = `${label}에서 찾는 중…`;
      const r = await api(`/api/${p === 'soop' ? 'soop' : 'chzzk'}-search?q=${encodeURIComponent(q)}`);
      if (r.noBackend) { results.innerHTML = '<div class="msg">이름 검색은 서버가 있어야 돼요. 방송 주소를 붙여넣어 주세요.</div>'; return; }
      if (!r.ok) { results.innerHTML = '<div class="msg"></div>'; $('.msg', results).textContent = `${label} 검색이 잠시 안 돼요. 방송 주소를 붙여넣어 주세요.`; return; }
      const list = ((r.data && r.data.channels) || []).map((ch) => ({ ...ch, type: p }));
      showHits(list, `${label}에서 찾은 채널이 없어요.`);
    }

    // 지금 방송 중인 인기 치지직 채널
    async function popular() {
      results.hidden = false;
      results.innerHTML = '<div class="msg">지금 방송 중인 채널을 불러오는 중…</div>';
      const r = await api('/api/chzzk-lives');
      if (r.noBackend) { results.innerHTML = '<div class="msg">인기 방송 목록은 서버가 있어야 돼요.</div>'; return; }
      showHits((r.ok && r.data && r.data.channels) || [], '지금 불러올 수 있는 방송이 없어요.');
    }

    function showHits(list, emptyMsg) {
      if (!list.length) { results.innerHTML = '<div class="msg"></div>'; $('.msg', results).textContent = emptyMsg; return; }
      results.replaceChildren(...list.slice(0, 12).map((ch) => {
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
          results.hidden = true;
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
      results.hidden = true;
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

    const pop = $('.popular', box);
    if (pop) pop.addEventListener('click', popular);

    // 치지직 / 아프리카 고르기 (두 추가 칸이 같은 선택을 씀)
    for (const b of box.querySelectorAll('.plats button')) {
      b.addEventListener('click', () => {
        prefs.plat = b.dataset.plat === 'soop' ? 'soop' : 'chzzk';
        savePrefs();
        syncPlats();
        const text = input.value.trim();
        if (text && !/[./:@]/.test(text) && !parseStream(text)) search(text);
        else input.focus();
      });
    }

    return { input, results };
  }

  function syncPlats() {
    for (const b of document.querySelectorAll('.plats button')) b.setAttribute('aria-pressed', String(b.dataset.plat === prefs.plat));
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
    popAdd.results.hidden = true;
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
        <span class="acts">
          ${canVolume(c.type) ? `<span class="vol"><button type="button" data-act="mute" title="소리 켜기" aria-label="소리 켜기">${ICON.muted}</button><input type="range" min="0" max="100" step="1" value="${vol}" aria-label="볼륨"><span class="v">${vol}</span></span>` : ''}
          ${c.type === 'chzzkq' ? '' : `<button type="button" class="star" data-act="fav">${ICON.star}</button>`}
          <button type="button" data-act="main"></button>
          <button type="button" data-act="chat" title="이 방송 채팅 보기" aria-label="이 방송 채팅 보기">${ICON.chat}</button>
          <a target="_blank" rel="noopener" title="원래 사이트에서 열기" aria-label="원래 사이트에서 열기">${ICON.open}</a>
          <button type="button" data-act="off" title="이 방송 끄기" aria-label="이 방송 끄기">${ICON.off}</button>
        </span>
      </div>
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

  function addFrame(t, src) {
    const f = document.createElement('iframe');
    f.src = src;
    f.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media';
    f.allowFullscreen = true;
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    f.title = PLATFORM[t.item.type].label + ' ' + displayName(t.item);
    if (isYT(t.item.type)) {
      // 플레이어가 준비되면 저장된 볼륨을 적용
      f.addEventListener('load', () => { setTimeout(() => ytCommand(t, 'setVolume', [t.vol]), 1200); });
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

  function playHls(t, src) {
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
    if (Hls && Hls.isSupported()) {
      const hls = new Hls({ capLevelToPlayerSize: true, backBufferLength: 30 });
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
          t.timer = setTimeout(() => mountChzzk(t), 2500 * t.failures);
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

  function ytCommand(t, func, args) {
    if (!t.frame || !isYT(t.item.type) || !t.frame.contentWindow) return;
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

  document.addEventListener('keydown', (e) => {
    const typing = e.target instanceof Element && e.target.matches('input, textarea');
    if (e.key === 'Escape') {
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
}
