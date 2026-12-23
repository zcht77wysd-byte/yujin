'use strict';
/*
 * 나만의 통역 — 화면과 엔진
 *
 * 흐름: 마이크 → 음성인식(말하는 동안 글자) → 번역(영어 + 중국어/한국어) → 자막 → 음성으로 읽기
 *
 * 동시통역: 문장이 끝나길 기다리지 않고, 번역이 나오는 구절마다 바로 읽고 계속 들어요.
 * 자동 구분(고속 모드): 한국어·중국어를 말마다 알아서 구분해 반대 언어로 통역해요.
 * 스피커로 들을 때 읽어 주는 소리를 다시 알아듣지 않게:
 *  - 고속: 읽는 언어와 같은 언어로 들린 말은 읽는 동안 걸러 내요(계속 들음)
 *  - 무료: 읽는 동안 잠깐 듣기를 멈춰요(그래서 무료 동시통역은 이어폰일 때)
 *
 * 엔진 두 가지
 *  1) 무료: 브라우저 음성인식(Web Speech API) + 번역
 *     - 크롬 PC는 브라우저 안 번역(Translator API, 기기 안에서 바로)
 *     - 그 밖에는 이 사이트 서버의 무료 번역(/api/translate)
 *  2) Soniox 고속: 마이크 소리를 16kHz로 바꿔 Soniox 실시간 번역에 바로 보냄(영어용, 한국어↔중국어용 두 줄기)
 *     말하는 도중에 번역이 나와요. 키는 이 기기에만 저장.
 * 음성 읽기는 두 엔진 모두 브라우저 음성(speechSynthesis).
 */
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];

  /* ---------- 언어 ---------- */

  const LANG = {
    ko: { name: '한국어', rec: 'ko-KR', tts: 'ko-KR', tag: '한' },
    zh: { name: '중국어', rec: 'zh-CN', tts: 'zh-CN', tag: '中' },
    en: { name: '영어', tag: 'EN' },
  };
  const targetsOf = (src) => (src === 'ko' ? ['en', 'zh'] : ['en', 'ko']);
  const voiceOf = (src) => (src === 'ko' ? 'zh' : 'ko');
  const SRCS = ['ko', 'zh', 'auto']; // auto: 자동 구분(고속 모드)

  /* ---------- 설정 ---------- */

  const PREFS = 'talk:prefs';
  const KEY = 'talk:sonioxKey';
  const HIST = 'talk:history';
  // simul: 말하는 도중에 읽기(동시통역), pause: 스피커로 듣는 중(읽는 소리 걸러 내기)
  const DEF = { src: 'ko', voice: true, en: true, orig: true, size: 'm', rate: 1.0, pause: true, simul: true, engine: 'free' };
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 저장 불가 */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* 저장 불가 */ } },
  };
  const prefs = (() => {
    let p = {};
    try { p = JSON.parse(store.get(PREFS) || '{}') || {}; } catch (e) { p = {}; }
    const o = { ...DEF, ...p };
    if (!SRCS.includes(o.src)) o.src = 'ko';
    o.simul = o.simul !== false;
    o.pause = o.pause !== false;
    if (!['s', 'm', 'l'].includes(o.size)) o.size = 'm';
    o.rate = Math.min(1.6, Math.max(0.7, Number(o.rate) || 1));
    if (o.engine !== 'soniox') o.engine = 'free';
    return o;
  })();
  const savePrefs = () => store.set(PREFS, JSON.stringify(prefs));
  const sonioxKey = () => (store.get(KEY) || '').trim();
  const simulOn = () => !!(prefs.simul && prefs.voice);

  /* ---------- 작은 도구 ---------- */

  let toastTimer = 0;
  function toast(msg, ms = 2600) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }
  const setStatus = (s) => { $('#status').textContent = s; };
  const ICON_SAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/></svg>';

  /* ---------- 번역 ---------- */

  const T = {
    local: new Map(), // 'ko>en' → 브라우저 번역기(없으면 null)
    quotaWarned: false,
    // 마이크 버튼을 누를 때(사용자 동작 안에서) 브라우저 번역기를 준비해요
    async prepare(src) {
      if (!('Translator' in self)) return;
      await Promise.all(targetsOf(src).map(async (t) => {
        const key = `${src}>${t}`;
        if (T.local.has(key)) return;
        const opts = { sourceLanguage: src, targetLanguage: t };
        try {
          const a = await self.Translator.availability(opts);
          if (a === 'unavailable') { T.local.set(key, null); return; }
          const tr = await self.Translator.create({
            ...opts,
            monitor(m) {
              m.addEventListener('downloadprogress', (e) => setStatus(`번역 모델 받는 중 ${Math.round((e.loaded || 0) * 100)}%`));
            },
          });
          T.local.set(key, tr);
        } catch (e) {
          T.local.set(key, null);
        }
      }));
    },
    isLocal(src) { return targetsOf(src).every((t) => T.local.get(`${src}>${t}`)); },
    async translate(text, src, tos) {
      const out = {};
      const remote = [];
      await Promise.all(tos.map(async (t) => {
        const tr = T.local.get(`${src}>${t}`);
        if (!tr) { remote.push(t); return; }
        try { out[t] = await tr.translate(text); } catch (e) { remote.push(t); }
      }));
      if (remote.length) {
        try {
          const r = await fetch('api/translate', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text, from: src, to: remote }),
          });
          const j = await r.json().catch(() => ({}));
          if (r.ok && j.out) Object.assign(out, j.out);
          else if (j.error === 'quota' && !T.quotaWarned) {
            T.quotaWarned = true;
            toast('오늘 무료 번역 한도를 다 썼어요. 내일 다시 되거나, 설정에서 Soniox 고속 모드를 쓸 수 있어요', 5000);
          }
        } catch (e) { /* 연결 실패: 이번 번역은 건너뜀 */ }
      }
      return out;
    },
  };

  /* ---------- 음성 읽기 ---------- */

  // 읽을 말을 줄 세워 하나씩 읽어요. 동시통역에서 밀리면 조금 빠르게 읽어 따라잡아요.
  const TTS = {
    voices: [],
    q: [],
    cur: null,
    ok: 'speechSynthesis' in window,
    init() {
      if (!TTS.ok) return;
      const load = () => { TTS.voices = speechSynthesis.getVoices() || []; };
      load();
      speechSynthesis.addEventListener?.('voiceschanged', load);
    },
    pick(lang) {
      const want = LANG[lang].tts.toLowerCase();
      const base = want.slice(0, 2);
      const vs = TTS.voices.filter((v) => (v.lang || '').replace('_', '-').toLowerCase().startsWith(base));
      const exact = vs.filter((v) => v.lang.replace('_', '-').toLowerCase() === want);
      const pool = exact.length ? exact : vs;
      return pool.find((v) => /google|natural|neural|premium|enhanced/i.test(v.name)) || pool.find((v) => v.localService) || pool[0] || null;
    },
    // iOS는 처음 한 번은 사용자가 누른 순간에 말을 시작해야 해요
    unlock() {
      if (!TTS.ok) return;
      try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch (e) { /* 무시 */ }
    },
    speak(text, lang, seg) {
      const t = String(text || '').trim();
      if (!TTS.ok || !t || !LANG[lang] || !LANG[lang].tts) return;
      TTS.q.push({ text: t, lang, seg });
      TTS.next();
    },
    waiting() { return TTS.q.reduce((n, x) => n + x.text.length, 0); },
    next() {
      if (TTS.cur || !TTS.q.length) return;
      const it = TTS.q.shift();
      const u = new SpeechSynthesisUtterance(it.text);
      u.lang = LANG[it.lang].tts;
      const v = TTS.pick(it.lang);
      if (v) u.voice = v;
      const w = TTS.waiting();
      const boost = w > 40 ? 1.35 : w > 15 ? 1.15 : 1;
      u.rate = Math.min(2, Math.round(prefs.rate * boost * 100) / 100);
      const cur = { it, started: false, ended: false, dog: 0 };
      TTS.cur = cur;
      u.onstart = () => {
        if (cur.ended || cur.started) return;
        cur.started = true;
        guard.start(it.lang);
        if (it.seg && it.seg.el) it.seg.el.classList.add('speaking');
      };
      const done = () => {
        if (cur.ended) return;
        cur.ended = true;
        clearTimeout(cur.dog);
        if (cur.started) guard.end(it.lang);
        if (it.seg && it.seg.el) it.seg.el.classList.remove('speaking');
        if (TTS.cur === cur) TTS.cur = null;
        if (TTS.q.length) TTS.next();
        else guard.idle();
      };
      u.onend = done;
      u.onerror = done;
      // 브라우저가 가끔 '다 읽었다'는 신호를 안 줘요: 넉넉한 시간이 지나면 다음으로
      cur.dog = setTimeout(done, 3000 + (it.text.length * 400) / u.rate);
      speechSynthesis.speak(u);
    },
    stop() {
      if (!TTS.ok) return;
      TTS.q = [];
      const c = TTS.cur;
      TTS.cur = null;
      speechSynthesis.cancel();
      if (c && !c.ended) {
        c.ended = true;
        clearTimeout(c.dog);
        if (c.started) guard.end(c.it.lang);
      }
      guard.idle();
      $$('.seg.speaking').forEach((el) => el.classList.remove('speaking'));
    },
  };

  // 스피커로 들을 때 읽어 주는 소리를 마이크가 다시 알아듣지 않게
  //  - 고속: 읽는 동안 그 언어로 들린 말을 걸러 내요(듣기는 계속)
  //  - 무료: 읽는 동안 잠깐 듣기를 멈춰요
  const guard = {
    start(lang) {
      if (!run.engine || !prefs.pause) return;
      if (run.kind === 'soniox') run.engine.echoStart(lang);
      else {
        run.engine.pause();
        $('#micBtn').classList.add('paused');
      }
    },
    end(lang) {
      if (run.kind === 'soniox' && run.engine) run.engine.echoEnd(lang);
    },
    idle() {
      $('#micBtn').classList.remove('paused');
      if (run.kind === 'free' && run.engine) run.engine.resume();
    },
  };

  /* ---------- 자막(지난 것 + 지금 말하는 것) ---------- */

  const history = [];
  let segId = 0;

  function nearBottom() {
    const f = $('#feed');
    return f.scrollHeight - f.scrollTop - f.clientHeight < 140;
  }
  function toBottom(force) {
    const f = $('#feed');
    if (force || nearBottom()) f.scrollTop = f.scrollHeight;
  }

  function segEl(seg) {
    const li = document.createElement('li');
    li.className = 'seg';
    const v = voiceOf(seg.src);
    li.innerHTML = `<p class="orig"></p>
      <p class="tr" data-lang="en"><span class="tag">EN</span><span class="tx"></span></p>
      <p class="tr voice" data-lang="${v}"><span class="tag">${LANG[v].tag}</span><span class="tx"></span><button type="button" class="say" aria-label="다시 읽기" title="다시 읽기">${ICON_SAY}</button></p>`;
    $('.orig', li).lang = seg.src;
    // 자동 구분일 때는 누가(어느 언어로) 말했는지 작은 표시
    if (seg.auto) { li.dataset.src = seg.src; $('.orig', li).dataset.from = LANG[seg.src].tag; }
    $('.tr[data-lang="en"]', li).lang = 'en';
    $('.tr.voice', li).lang = v;
    li._seg = seg;
    return li;
  }
  function paintSeg(seg) {
    const li = seg.el;
    const v = voiceOf(seg.src);
    $('.orig', li).textContent = seg.orig;
    $('.tr[data-lang="en"] .tx', li).textContent = seg.tr.en || '';
    $('.tr.voice .tx', li).textContent = seg.tr[v] || '';
  }
  function addSeg(src, orig, tr = {}, auto = false) {
    const stick = nearBottom();
    const seg = { id: ++segId, src, orig, tr: { ...tr }, auto: !!auto, at: Date.now() };
    seg.el = segEl(seg);
    paintSeg(seg);
    $('#history').append(seg.el);
    history.push(seg);
    if (history.length > 300) history.shift().el.remove();
    $('#hint').hidden = true;
    if (stick) toBottom(true);
    saveHistory();
    return seg;
  }
  function updateSeg(seg) {
    paintSeg(seg);
    saveHistory();
  }

  let saveTimer = 0;
  function saveHistory() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      store.set(HIST, JSON.stringify(history.slice(-120).map((s) => ({ src: s.src, orig: s.orig, tr: s.tr, auto: s.auto || undefined, at: s.at }))));
    }, 600);
  }
  function loadHistory() {
    let list = [];
    try { list = JSON.parse(store.get(HIST) || '[]') || []; } catch (e) { list = []; }
    for (const s of list) {
      if (!s || (s.src !== 'ko' && s.src !== 'zh') || typeof s.orig !== 'string') continue;
      const seg = addSeg(s.src, s.orig, s.tr && typeof s.tr === 'object' ? s.tr : {}, !!s.auto);
      seg.at = s.at || seg.at;
    }
    toBottom(true);
  }

  // 지금 말하는 중인 문장
  const live = { src: 'ko', orig: '', tr: {}, auto: false };
  function paintLive() {
    const box = $('#live');
    const has = !!live.orig.trim();
    box.hidden = !has;
    if (!has) return;
    const v = voiceOf(live.src);
    const o = $('.orig', box);
    o.textContent = live.orig;
    o.lang = live.src;
    if (live.auto) { o.dataset.from = LANG[live.src].tag; box.dataset.src = live.src; }
    else { delete o.dataset.from; delete box.dataset.src; }
    $('.tr[data-lang="en"] .tx', box).textContent = live.tr.en || '';
    const vt = $('.tr.voice', box);
    vt.lang = v;
    $('.tag', vt).textContent = LANG[v].tag;
    $('.tx', vt).textContent = live.tr[v] || '';
    $('#hint').hidden = true;
    toBottom();
  }
  function clearLive() {
    live.orig = '';
    live.tr = {};
    paintLive();
  }

  /* ---------- 무료 엔진: 브라우저 음성인식 ---------- */

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const MOBILE = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

  class BrowserEngine {
    constructor(src, cb) {
      this.src = src;
      this.cb = cb;
      this.stopped = true;
      this.paused = false;
      this.fatal = false;
      this.rec = null;
      this.lastInterim = '';
    }
    static ok() { return !!SR; }
    start() {
      this.stopped = false;
      this.fatal = false;
      this.make();
    }
    make() {
      const r = new SR();
      r.lang = LANG[this.src].rec;
      // 휴대폰 크롬은 이어 듣기(continuous)에서 같은 말이 겹쳐 나오는 문제가 있어서 한 문장씩 듣고 바로 다시 시작해요
      r.continuous = !MOBILE;
      r.interimResults = true;
      r.maxAlternatives = 1;
      const done = new Set();
      r.onstart = () => { if (this.rec === r) this.cb.onState('listening'); };
      r.onresult = (e) => {
        if (this.rec !== r) return;
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i];
          if (res.isFinal && !done.has(i)) { done.add(i); this.lastInterim = ''; this.cb.onFinal(res[0] ? res[0].transcript : ''); }
        }
        // 아직 확정 안 된 말 전부(바뀐 곳부터만 모으면 앞부분이 빠질 수 있어요)
        let interim = '';
        for (let i = 0; i < e.results.length; i++) {
          const res = e.results[i];
          if (!res.isFinal && res[0]) interim += res[0].transcript;
        }
        this.lastInterim = interim;
        this.cb.onInterim(interim);
      };
      r.onerror = (e) => {
        if (this.rec !== r) return;
        const err = e.error;
        if (err === 'no-speech' || err === 'aborted') return;
        if (err === 'not-allowed' || err === 'service-not-allowed' || err === 'audio-capture') { this.fatal = true; this.cb.onError('mic'); }
        else if (err === 'language-not-supported') { this.fatal = true; this.cb.onError('lang'); }
        else if (err === 'network') this.cb.onError('network');
      };
      r.onend = () => {
        if (this.rec !== r) return;
        // 끊길 때 아직 확정 안 된 말이 있으면 그대로 한 문장으로
        if (this.lastInterim.trim()) { const t = this.lastInterim; this.lastInterim = ''; this.cb.onFinal(t); }
        if (this.stopped || this.paused || this.fatal) return;
        setTimeout(() => { if (!this.stopped && !this.paused && this.rec === r) this.make(); }, 60);
      };
      this.rec = r;
      try { r.start(); } catch (e) { setTimeout(() => { if (!this.stopped && !this.paused && this.rec === r) this.make(); }, 300); }
    }
    pause() {
      if (this.stopped || this.paused) return;
      this.paused = true;
      try { this.rec && this.rec.stop(); } catch (e) { /* 이미 멈춤 */ }
    }
    resume() {
      if (this.stopped || !this.paused) return;
      this.paused = false;
      this.make();
    }
    stop() {
      this.stopped = true;
      const r = this.rec;
      try { r && r.stop(); } catch (e) { /* 이미 멈춤 */ }
      setTimeout(() => { if (this.rec === r) this.rec = null; }, 1500);
    }
  }

  /* ---------- Soniox 고속 엔진 ---------- */

  const SONIOX_URL = 'wss://stt-rt.soniox.com/transcribe-websocket';
  // 마이크 소리를 16kHz 16비트로 줄여서 0.1초씩 보내는 작은 처리기
  const WORKLET = `
class Pcm16k extends AudioWorkletProcessor {
  constructor(o) {
    super();
    this.step = (o.processorOptions && o.processorOptions.inRate || sampleRate) / 16000;
    this.buf = new Int16Array(1600); this.n = 0; this.pos = 0; this.acc = 0; this.cnt = 0; this.peak = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i]; this.cnt++; this.pos += 1;
      if (this.pos >= this.step) {
        this.pos -= this.step;
        let v = this.acc / this.cnt; this.acc = 0; this.cnt = 0;
        if (v > 1) v = 1; else if (v < -1) v = -1;
        const a = v < 0 ? -v : v; if (a > this.peak) this.peak = a;
        this.buf[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        if (this.n === this.buf.length) {
          this.port.postMessage({ pcm: this.buf.buffer, peak: this.peak }, [this.buf.buffer]);
          this.buf = new Int16Array(1600); this.n = 0; this.peak = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('pcm16k', Pcm16k);`;

  const ECHO_LEAD = 200; // 읽기 시작 조금 전부터
  const ECHO_TAIL = 700; // 다 읽은 뒤 울림이 남는 동안까지
  const SAY_WAIT = 250; // 번역 조각이 더 안 오면 이만큼 뒤에 읽기
  const BOUNDARY = /[。，！？、；：,.!?;:]/;
  function lastBoundary(t) {
    for (let i = t.length - 1; i >= 0; i--) if (BOUNDARY.test(t[i])) return i + 1;
    return 0;
  }

  class SonioxEngine {
    // src: 'ko' | 'zh' | 'auto'(자동 구분), opts.guard: 스피커로 듣는 중(읽는 소리 걸러 내기)
    constructor(src, key, cb, opts = {}) {
      this.src = src;
      this.fixed = src === 'auto' ? null : src;
      this.key = key;
      this.cb = cb;
      // 언어 표시가 있어야 자동 구분도 되고, 읽는 소리도 언어로 걸러 낼 수 있어요.
      // 한 언어로만 말하고 이어폰이면 그 언어만 들어요(가장 정확).
      this.langId = !this.fixed || !!opts.guard;
      this.stopped = true;
      this.paused = false;
      this.streams = [];
      this.pending = []; // 영어 쪽 문장과 아직 짝을 못 지은 음성 언어 쪽 문장
    }
    static ok() { return !!(window.AudioContext && window.AudioWorkletNode && navigator.mediaDevices && window.WebSocket); }
    async start() {
      this.stopped = false;
      // 사용자 동작 안에서 먼저 만들어야 iOS에서도 소리가 들어와요
      this.ctx = new AudioContext();
      try {
        this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      } catch (e) {
        this.cb.onError('mic');
        this.stop();
        return;
      }
      if (this.stopped) { this.release(); return; }
      if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => {});
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
      await this.ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const srcNode = this.ctx.createMediaStreamSource(this.mic);
      this.node = new AudioWorkletNode(this.ctx, 'pcm16k', { processorOptions: { inRate: this.ctx.sampleRate } });
      const mute = this.ctx.createGain();
      mute.gain.value = 0;
      srcNode.connect(this.node);
      this.node.connect(mute).connect(this.ctx.destination);
      this.node.port.onmessage = (e) => this.onAudio(e.data);
      // 0: 영어 자막용, 1: 소리로 읽을 언어용(고정: 한쪽으로, 자동: 한국어↔중국어 양쪽)
      this.streams = [this.open(0), this.open(1)];
      this.keepTimer = setInterval(() => {
        if (!this.paused) return;
        for (const s of this.streams) if (s.ready && s.ws.readyState === 1) s.ws.send(JSON.stringify({ type: 'keepalive' }));
      }, 5000);
      this.cb.onState('listening');
    }
    open(idx) {
      const s = {
        idx, ws: null, ready: false, queue: [], ms: 0, echo: [], echoed: {},
        finO: '', finT: '', nfO: '', nfT: '', t0: null, t1: null, lc: {}, trLang: null, nfLang: null, nfTrLang: null,
        last: null, say: '', sayLang: null, sayTimer: 0,
      };
      let translation;
      if (idx === 0) translation = { type: 'one_way', target_language: 'en' };
      else if (this.fixed) translation = { type: 'one_way', target_language: voiceOf(this.fixed) };
      else translation = { type: 'two_way', language_a: 'ko', language_b: 'zh' };
      const cfg = {
        model: 'stt-rt-v6',
        audio_format: 'pcm_s16le',
        sample_rate: 16000,
        num_channels: 1,
        language_hints: this.langId ? ['ko', 'zh'] : [this.fixed],
        language_hints_strict: true,
        enable_language_identification: this.langId,
        enable_endpoint_detection: true,
        max_endpoint_delay_ms: 500,
        translation,
        client_reference_id: 'talk-web',
      };
      let ws;
      try {
        ws = new WebSocket(SONIOX_URL, ['soniox-api-key', this.key]);
      } catch (e) {
        // 키에 웹소켓 이름으로 쓸 수 없는 글자가 있으면 예전 방식(설정 안에 키)으로
        ws = new WebSocket(SONIOX_URL);
        cfg.api_key = this.key;
      }
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        ws.send(JSON.stringify(cfg));
        s.ready = true;
        for (const b of s.queue) ws.send(b);
        s.queue = [];
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        let m;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        this.onMsg(s, m);
      };
      ws.onclose = (ev) => {
        s.ready = false;
        if (s.finO.trim() || s.finT.trim()) this.endSeg(s);
        this.flushSay(s, true);
        if (!this.stopped && !s.errored) { s.errored = true; this.cb.onError('soniox', { code: ev.code, message: ev.reason }); }
      };
      s.ws = ws;
      return s;
    }
    onAudio(d) {
      if (d && typeof d.peak === 'number') this.cb.onLevel(this.paused ? 0 : d.peak);
      if (this.stopped || this.paused || !d || !d.pcm) return;
      const ms = d.pcm.byteLength / 32; // 16kHz 16비트: 1ms = 32바이트
      for (const s of this.streams) {
        if (s.ready && s.ws.readyState === 1) { s.ws.send(d.pcm); s.ms += ms; }
        else if (s.queue.length < 40) { s.queue.push(d.pcm); s.ms += ms; } // 연결되는 동안 4초까지 모아 뒀다가 보냄
      }
    }

    /* 읽어 주는 소리 걸러 내기: 읽는 동안(앞뒤 조금 포함) 그 언어로 들린 말은 버려요 */
    echoStart(lang) {
      if (!this.langId) return;
      for (const s of this.streams) s.echo.push({ lang, a: s.ms, b: Infinity });
    }
    echoEnd(lang) {
      for (const s of this.streams) {
        for (const e of s.echo) if (e.lang === lang && e.b === Infinity) e.b = s.ms;
        s.echo = s.echo.filter((e) => e.b === Infinity || s.ms - e.b < 30000);
      }
    }
    isEcho(s, lang, a, b) {
      if (!s.echo.length) return false;
      if (a == null) return s.echo.some((e) => e.lang === lang && e.b === Infinity);
      if (b == null) b = a;
      return s.echo.some((e) => e.lang === lang && a < e.b + ECHO_TAIL && b > e.a - ECHO_LEAD);
    }
    keep(s, tk) {
      const isT = tk.translation_status === 'translation';
      const lang = isT ? tk.source_language : tk.language;
      if (!lang) return true;
      if (isT) return !s.echoed[lang]; // 버린 말을 번역한 조각도 버려요
      const echo = this.isEcho(s, lang, tk.start_ms, tk.end_ms);
      if (tk.is_final) s.echoed[lang] = echo;
      return !echo;
    }

    onMsg(s, m) {
      if (m.error_code || m.error_message) {
        s.errored = true;
        this.cb.onError('soniox', { code: m.error_code, type: m.error_type, message: m.error_message });
        return;
      }
      let nfO = '';
      let nfT = '';
      s.nfLang = null;
      s.nfTrLang = null;
      for (const tk of m.tokens || []) {
        const text = tk.text || '';
        if (text === '<end>' || text === '<fin>') { if (tk.is_final) this.endSeg(s); continue; }
        if (!this.keep(s, tk)) continue;
        const isT = tk.translation_status === 'translation';
        if (tk.is_final) {
          if (isT) {
            // 문장을 끝낸 뒤 늦게 온 번역은 방금 끝난 문장에 붙여요
            if (!s.finO && !s.nfO && s.last && Date.now() - s.last.at < 4000) this.lateTr(s, text);
            else {
              s.finT += text;
              if (tk.language && !s.trLang) s.trLang = tk.language;
            }
            if (s.idx === 1) this.say(s, text, tk.language);
          } else {
            s.finO += text;
            if (tk.language) s.lc[tk.language] = (s.lc[tk.language] || 0) + text.trim().length;
            if (tk.start_ms != null) { if (s.t0 == null) s.t0 = tk.start_ms; s.t1 = tk.end_ms != null ? tk.end_ms : tk.start_ms; }
          }
        } else if (isT) {
          nfT += text;
          if (tk.language) s.nfTrLang = tk.language;
        } else {
          nfO += text;
          if (tk.language && !s.nfLang) s.nfLang = tk.language;
        }
      }
      s.nfO = nfO;
      s.nfT = nfT;
      this.emitLive();
      if (m.finished) {
        if (s.finO.trim() || s.finT.trim()) this.endSeg(s);
        this.flushSay(s, true);
        s.finished = true;
      }
    }
    // 지금 문장이 어느 언어인지(고정이면 그 언어, 자동이면 가장 많이 들린 언어)
    segLang(s) {
      if (this.fixed) return this.fixed;
      let best = null;
      let n = 0;
      for (const [l, c] of Object.entries(s.lc)) if ((l === 'ko' || l === 'zh') && c > n) { n = c; best = l; }
      return best || (s.nfLang === 'ko' || s.nfLang === 'zh' ? s.nfLang : null);
    }
    emitLive() {
      const [a, b] = this.streams;
      const orig = a ? a.finO + a.nfO : '';
      const lang = a ? this.segLang(a) : this.fixed;
      const tr = {};
      if (a) tr.en = (a.finT + a.nfT).trim();
      if (b) {
        const bl = b.trLang || b.nfTrLang || (lang ? voiceOf(lang) : null);
        if (bl && bl !== 'en') tr[bl] = (b.finT + b.nfT).trim();
      }
      this.cb.onInterim(orig, tr, lang);
    }
    endSeg(s) {
      const src = this.segLang(s);
      const lang = s.idx === 0 ? 'en' : (s.trLang || (src ? voiceOf(src) : null));
      const seg = { orig: s.finO.trim(), tr: s.finT.trim(), src, lang, t0: s.t0, t1: s.t1, at: Date.now() };
      s.finO = '';
      s.finT = '';
      s.t0 = null;
      s.t1 = null;
      s.lc = {};
      s.trLang = null;
      if (s.idx === 1) {
        // 동시통역이면 아직 안 읽은 끝부분만, 아니면 문장 전체를 지금 읽어요(가장 빠르게)
        if (this.cb.simul()) this.flushSay(s, true);
        else if (seg.tr && lang) this.cb.onSpeak(seg.tr, lang);
      }
      if (!seg.orig && !seg.tr) return;
      s.last = seg;
      if (s.idx === 0) {
        // 영어 쪽이 문장을 끝내면 화면에 한 줄 추가, 미리 끝난 음성 언어 쪽이 있으면 붙여요
        const out = this.cb.onFinal(seg.orig, { en: seg.tr }, src);
        if (out) { out.t0 = seg.t0; out.t1 = seg.t1; }
        seg.out = out;
        const j = out ? this.bestPending(seg, voiceOf(out.src)) : -1;
        if (j >= 0) {
          const p = this.pending.splice(j, 1)[0];
          p.out = out;
          this.cb.onAttach(out, p.lang, p.tr, true); // 이미 읽어 준 문장
        }
      } else if (lang) {
        // 음성 언어 쪽은 같은 때에 말한 영어 문장 줄에 붙여요
        const target = this.cb.findSeg(seg.t0, seg.t1, lang);
        if (target) this.cb.onAttach(target, lang, seg.tr, true);
        else { this.pending.push(seg); if (this.pending.length > 5) this.pending.shift(); }
        seg.out = target || null;
      }
      this.emitLive();
    }
    lateTr(s, text) {
      const seg = s.last;
      seg.tr += text;
      if (seg.out && seg.lang) this.cb.onAttach(seg.out, seg.lang, seg.tr.trim(), true);
    }
    // 같은 때에 말한(시간이 겹치는) 문장을 찾고, 없으면 먼저 온 것부터
    bestPending(seg, lang) {
      let best = -1;
      let bestOv = -Infinity;
      this.pending.forEach((p, i) => {
        if (p.lang !== lang) return;
        const ov = overlap(seg.t0, seg.t1, p.t0, p.t1);
        if (best < 0 || ov > bestOv) { bestOv = ov; best = i; }
      });
      return best;
    }

    /* 동시통역: 번역이 확정되는 대로, 문장이 끝나길 기다리지 않고 구절마다 읽어요 */
    say(s, text, lang) {
      if (!this.cb.simul()) return;
      // 번역 조각에 언어 표시가 없으면(한 언어만 들을 때) 이 문장 언어의 반대쪽
      const sl = this.segLang(s);
      lang = lang || (sl ? voiceOf(sl) : s.sayLang);
      if (s.say.trim() && lang && s.sayLang && lang !== s.sayLang) this.flushSay(s, true);
      s.say += text;
      if (lang) s.sayLang = lang;
      clearTimeout(s.sayTimer);
      const cut = lastBoundary(s.say);
      if (cut > 0 && s.say.slice(0, cut).trim().length >= 2) {
        const head = s.say.slice(0, cut);
        s.say = s.say.slice(cut);
        this.speakOut(s, head);
      }
      if (s.say.trim()) s.sayTimer = setTimeout(() => this.flushSay(s, false), SAY_WAIT);
    }
    flushSay(s, force) {
      clearTimeout(s.sayTimer);
      const t = s.say.trim();
      if (!t) { s.say = ''; return; }
      // 한 글자만 왔으면 조금 더 기다려 봐요
      if (!force && t.length < 2) { s.sayTimer = setTimeout(() => this.flushSay(s, true), SAY_WAIT * 2); return; }
      s.say = '';
      this.speakOut(s, t);
    }
    speakOut(s, t) {
      if (s.sayLang && s.sayLang !== 'en' && t.trim()) this.cb.onSpeak(t.trim(), s.sayLang);
    }

    pause() { this.paused = true; }
    resume() { this.paused = false; }
    stop() {
      if (this.stopped) return;
      this.stopped = true;
      clearInterval(this.keepTimer);
      for (const s of this.streams) {
        try { if (s.ws.readyState === 1) s.ws.send(''); } catch (e) { /* 이미 닫힘 */ }
        setTimeout(() => { try { s.ws.close(); } catch (e) { /* 이미 닫힘 */ } }, 3000);
      }
      this.release();
    }
    release() {
      try { this.mic && this.mic.getTracks().forEach((t) => t.stop()); } catch (e) { /* 무시 */ }
      try { this.ctx && this.ctx.close(); } catch (e) { /* 무시 */ }
      this.cb.onLevel(0);
    }
  }
  function overlap(a0, a1, b0, b1) {
    if ([a0, a1, b0, b1].some((x) => x == null)) return 0;
    return Math.min(a1, b1) - Math.max(a0, b0);
  }

  /* ---------- 실행 ---------- */

  const run = { engine: null, kind: '', src: 'ko', interimTimer: 0, interimSeq: 0, lastInterimText: '', wake: null, chunkTimer: 0 };

  /* 무료 모드 동시통역(이어폰): 말하는 도중 글자의 앞부분이 잠깐(0.6초) 그대로면 그 부분을 먼저 번역해 읽어요 */
  const STABLE_MS = 600;
  function commonPrefix(a, b) {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return a.slice(0, i);
  }
  const chunker = {
    done: '', // 이미 읽으려고 넘긴 앞부분
    snaps: [], // 말하는 도중 글자의 기록 [{t, text}]
    chain: Promise.resolve(),
    on() { return run.kind === 'free' && simulOn() && !prefs.pause; },
    reset() { chunker.done = ''; chunker.snaps = []; },
    feed(text) {
      if (!chunker.on()) return;
      const last = chunker.snaps[chunker.snaps.length - 1];
      if (!last || last.text !== text) chunker.snaps.push({ t: Date.now(), text });
      chunker.check();
    },
    check() {
      if (!chunker.on() || !chunker.snaps.length) return;
      const now = Date.now();
      const sn = chunker.snaps;
      // 0.6초 전 모습 하나만 남기고 그보다 오래된 건 지워요
      while (sn.length > 1 && sn[1].t <= now - STABLE_MS) sn.shift();
      if (sn[0].t > now - STABLE_MS) return; // 아직 0.6초가 안 지났어요
      let p = sn[0].text;
      for (const x of sn) p = commonPrefix(p, x.text);
      // 마지막 낱말은 아직 바뀔 수 있어서 빼요(한국어: 띄어쓰기 앞까지, 중국어: 마지막 한 글자 빼고)
      let cand;
      if (run.src === 'zh') cand = p.slice(0, Math.max(0, p.length - 1));
      else { const i = p.lastIndexOf(' '); cand = i > 0 ? p.slice(0, i) : ''; }
      if (cand.length <= chunker.done.length) return;
      const part = cand.slice(chunker.done.length).trim();
      const enough = run.src === 'zh' ? part.length >= 4 : part.length >= 4 && part.split(/\s+/).length >= 2;
      if (!enough) return;
      chunker.done = cand;
      chunker.send(part);
    },
    // 문장이 끝나면 아직 안 읽은 뒷부분만. 앞부분을 하나도 안 읽었으면 문장 번역과 함께 읽어요(false)
    final(text) {
      let handled = false;
      if (chunker.on() && chunker.done) {
        const d = chunker.done;
        const rest = text.startsWith(d) ? text.slice(d.length) : text.length > d.length ? text.slice(d.length) : '';
        if (rest.trim()) chunker.send(rest.trim());
        handled = true;
      }
      chunker.reset();
      return handled;
    },
    send(part) {
      const src = run.src;
      const v = voiceOf(src);
      const p = T.translate(part, src, [v]);
      // 번역은 동시에 시작하되 읽는 순서는 말한 순서대로
      chunker.chain = chunker.chain.then(() => p).then((out) => { if (out[v] && simulOn()) TTS.speak(out[v], v, null); }).catch(() => {});
    },
  };

  function engineKind() {
    if (prefs.engine === 'soniox' && sonioxKey() && SonioxEngine.ok()) return 'soniox';
    return BrowserEngine.ok() ? 'free' : '';
  }

  async function start() {
    const kind = engineKind();
    if (!kind) {
      toast(prefs.engine === 'soniox' && !sonioxKey()
        ? '설정에서 Soniox 키를 넣어 주세요'
        : '이 브라우저는 음성인식을 지원하지 않아요. 크롬(PC·안드로이드)이나 사파리를 쓰거나, 설정에서 Soniox 고속 모드를 켜 주세요', 5000);
      openSettings();
      return;
    }
    const src = prefs.src;
    if (src === 'auto' && kind !== 'soniox') {
      toast('자동 구분은 Soniox 고속 모드에서 돼요. 설정에서 Soniox 키를 넣어 주세요', 5000);
      openSettings();
      return;
    }
    run.src = src;
    run.kind = kind;
    live.src = src === 'auto' ? 'ko' : src;
    live.auto = src === 'auto';
    chunker.reset();
    TTS.unlock();
    const mic = $('#micBtn');
    mic.setAttribute('aria-pressed', 'true');
    mic.setAttribute('aria-label', '듣기 멈추기');
    setStatus('준비하는 중…');
    const cb = {
      onState: (st) => { if (st === 'listening' && run.engine) setStatus(statusText()); },
      onInterim: (orig, tr, lang) => onInterim(orig, tr, lang),
      onFinal: (orig, tr, lang) => onFinal(orig, tr, lang),
      onError: (code, info) => onEngineError(code, info),
      onLevel: (p) => { mic.style.setProperty('--lvl', Math.min(1, p * 3).toFixed(2)); },
      onSpeak: (text, lang) => { if (prefs.voice) TTS.speak(text, lang, null); },
      onAttach: (seg, lang, text, spoken) => attachTr(seg, lang, text, spoken),
      findSeg: (t0, t1, lang) => findSegByTime(t0, t1, lang),
      simul: () => simulOn(),
    };
    if (kind === 'soniox') {
      run.engine = new SonioxEngine(src, sonioxKey(), cb, { guard: prefs.pause });
      run.engine.start().catch((e) => { console.log('soniox start', e); onEngineError('soniox', { message: String(e && e.message || e) }); });
    } else {
      // 브라우저 번역기는 사용자가 누른 순간에 준비해야 받을 수 있어요(크롬 PC)
      T.prepare(src).then(() => { if (run.engine) setStatus(statusText()); });
      run.engine = new BrowserEngine(src, cb);
      run.engine.start();
      clearInterval(run.chunkTimer);
      run.chunkTimer = setInterval(chunker.check, 150);
    }
    keepAwake(true);
  }

  function stop() {
    const e = run.engine;
    run.engine = null;
    if (e) e.stop();
    clearTimeout(run.interimTimer);
    clearInterval(run.chunkTimer);
    run.interimSeq++;
    const mic = $('#micBtn');
    mic.setAttribute('aria-pressed', 'false');
    mic.setAttribute('aria-label', '듣기 시작');
    mic.classList.remove('paused');
    mic.style.setProperty('--lvl', '0');
    // 말하던 중이던 건 엔진이 끝나면서 한 줄로 넘겨줘요(무료: 마지막 결과, 고속: 마무리 응답)
    clearLive();
    setStatus('대기 중');
    keepAwake(false);
  }

  function statusText() {
    const who = run.src === 'auto' ? '자동 구분' : LANG[run.src].name;
    const sim = simulOn() && (run.kind === 'soniox' || !prefs.pause) ? ' · 동시통역' : '';
    if (run.kind === 'soniox') return `듣는 중 · ${who} (고속)${sim}`;
    return `듣는 중 · ${who}${T.isLocal(run.src) ? ' · 기기 번역' : ''}${sim}`;
  }

  // 지금 말하는 중: 글자는 바로, 번역은 잠깐씩 모아서
  function onInterim(orig, tr, lang) {
    live.orig = orig || '';
    if (lang) live.src = lang;
    if (tr) {
      live.tr = { ...tr };
      paintLive();
      return;
    }
    paintLive();
    const text = live.orig.trim();
    chunker.feed(live.orig.replace(/^\s+/, ''));
    if (!text) { live.tr = {}; return; }
    clearTimeout(run.interimTimer);
    const wait = T.isLocal(run.src) ? 120 : 550;
    run.interimTimer = setTimeout(async () => {
      if (text === run.lastInterimText) return;
      run.lastInterimText = text;
      const seq = ++run.interimSeq;
      const out = await T.translate(text, run.src, targetsOf(run.src));
      if (seq !== run.interimSeq || !live.orig.trim()) return;
      live.tr = out;
      paintLive();
    }, wait);
  }

  // 문장 하나 확정
  function onFinal(orig, tr, lang) {
    const text = String(orig || '').trim();
    const src = lang || (run.src === 'auto' ? live.src : run.src);
    run.interimSeq++;
    run.lastInterimText = '';
    clearTimeout(run.interimTimer);
    const handled = run.kind === 'free' ? chunker.final(text) : false;
    clearLive();
    if (!text && !(tr && Object.values(tr).some(Boolean))) return null;
    const seg = addSeg(src, text, tr || {}, run.src === 'auto');
    if (run.kind !== 'soniox') translateSeg(seg, !handled);
    return seg;
  }

  // 무료 모드: 문장 전체를 번역해 자막으로. 동시통역 중이면 소리는 이미 구절마다 읽었어요
  async function translateSeg(seg, speak) {
    const v = voiceOf(seg.src);
    const out = await T.translate(seg.orig, seg.src, targetsOf(seg.src));
    Object.assign(seg.tr, out);
    updateSeg(seg);
    if (speak && out[v] && prefs.voice) TTS.speak(out[v], v, seg);
  }

  // 고속 모드: 음성 언어 번역을 같은 때 말한 줄에 붙이기
  function attachTr(seg, lang, text, spoken) {
    if (!seg || !text) return;
    seg.tr[lang] = text;
    updateSeg(seg);
    if (!spoken && prefs.voice && lang === voiceOf(seg.src)) TTS.speak(text, lang, seg);
  }
  function findSegByTime(t0, t1, lang) {
    // 아직 그 언어 번역이 없는 최근 줄 중에서, 말한 시간이 가장 많이 겹치는 줄
    const cand = history.slice(-6).filter((s) => !s.tr[lang] && voiceOf(s.src) === lang);
    if (!cand.length) return null;
    let best = null;
    let bestOv = 0;
    for (const s of cand) {
      const ov = overlap(t0, t1, s.t0, s.t1);
      if (ov > bestOv) { bestOv = ov; best = s; }
    }
    return best || (t0 == null ? cand[0] : null);
  }

  function onEngineError(code, info) {
    if (code === 'mic') {
      toast('마이크를 쓸 수 없어요. 브라우저 주소창의 자물쇠 아이콘에서 마이크를 허용해 주세요', 6000);
      stop();
    } else if (code === 'lang') {
      toast(`이 브라우저는 ${LANG[run.src] ? LANG[run.src].name : ''} 음성인식을 지원하지 않아요. 크롬을 쓰거나 Soniox 고속 모드를 써 주세요`, 6000);
      stop();
    } else if (code === 'network') {
      setStatus('연결이 불안정해요 · 다시 듣는 중');
    } else if (code === 'soniox') {
      const t = (info && (info.type || '')) + ' ' + (info && (info.message || '')) + ' ' + (info && info.code);
      if (/401|403|unauthor|invalid.*key|api.?key/i.test(t)) toast('Soniox 키가 맞지 않아요. 설정에서 키를 확인해 주세요', 6000);
      else if (/402|balance|credit|payment|quota/i.test(t)) toast('Soniox 잔액이 부족해요. Soniox 콘솔에서 충전해 주세요', 6000);
      else toast('Soniox 연결이 끊겼어요. 마이크를 다시 눌러 주세요', 5000);
      stop();
    }
  }

  async function keepAwake(on) {
    try {
      if (on && 'wakeLock' in navigator && !run.wake) run.wake = await navigator.wakeLock.request('screen');
      if (!on && run.wake) { await run.wake.release(); run.wake = null; }
    } catch (e) { run.wake = null; }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && run.engine && !run.wake) keepAwake(true); });

  /* ---------- 화면 조작 ---------- */

  const fastReady = () => prefs.engine === 'soniox' && !!sonioxKey() && SonioxEngine.ok();

  function applyPrefs() {
    document.body.dataset.size = prefs.size;
    document.body.classList.toggle('no-en', !prefs.en);
    document.body.classList.toggle('no-orig', !prefs.orig);
    for (const b of $$('.dir button')) b.setAttribute('aria-checked', String(b.dataset.src === prefs.src));
    $('#voiceLabel').textContent = prefs.src === 'auto' ? '상대 언어로 읽어 주기' : `${LANG[voiceOf(prefs.src)].name}로 읽어 주기`;
    $('#voiceBtn').setAttribute('aria-pressed', String(prefs.voice));
    const fast = prefs.engine === 'soniox' && !!sonioxKey();
    const badge = $('#engineBadge');
    badge.textContent = fast ? 'Soniox 고속' : '무료';
    badge.classList.toggle('fast', fast);
    // 자동 구분은 고속 모드에서만
    const ab = $('.dir button[data-src="auto"]');
    ab.classList.toggle('off', !fastReady());
    $('span', ab).textContent = fastReady() ? '한국어 ↔ 중국어' : '고속 모드에서';
  }
  // 고속 모드가 꺼지면 자동 구분도 쓸 수 없어서 한국어로 말하기로
  function ensureSrc() {
    if (prefs.src !== 'auto' || fastReady()) return;
    prefs.src = 'ko';
    savePrefs();
    applyPrefs();
    toast('자동 구분은 고속 모드에서만 돼요. "한국어로 말하기"로 바꿨어요', 4000);
  }

  $$('.dir button').forEach((b) => b.addEventListener('click', () => {
    if (prefs.src === b.dataset.src) return;
    if (b.dataset.src === 'auto' && !fastReady()) {
      toast('자동 구분은 Soniox 고속 모드에서 돼요. 설정에서 Soniox 키를 넣어 주세요', 5000);
      openSettings();
      return;
    }
    const wasOn = !!run.engine;
    if (wasOn) stop();
    prefs.src = b.dataset.src;
    savePrefs();
    applyPrefs();
    toast(prefs.src === 'auto'
      ? '한국어·중국어를 알아서 구분해서 반대 언어로 통역해요'
      : `${LANG[prefs.src].name}로 말하기 → ${targetsOf(prefs.src).map((t) => LANG[t].name).join(' · ')}`);
    if (wasOn) start();
  }));

  $('#voiceBtn').addEventListener('click', () => {
    prefs.voice = !prefs.voice;
    savePrefs();
    applyPrefs();
    if (!prefs.voice) TTS.stop();
    toast(!prefs.voice ? '소리로 읽기를 껐어요'
      : prefs.src === 'auto' ? '번역을 상대 언어로 소리 내어 읽어 줘요'
        : `${LANG[voiceOf(prefs.src)].name} 번역을 소리로 읽어 줘요`);
    if (run.engine) setStatus(statusText());
  });

  $('#micBtn').addEventListener('click', () => { if (run.engine) stop(); else start(); });

  $('#clearBtn').addEventListener('click', () => {
    if (!history.length && !live.orig) return;
    if (!confirm('지난 통역 내용을 모두 지울까요?')) return;
    TTS.stop();
    history.splice(0).forEach((s) => s.el.remove());
    store.del(HIST);
    clearLive();
    $('#hint').hidden = false;
  });

  $('#history').addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('.say') : null;
    if (!b) return;
    const li = b.closest('.seg');
    const seg = li && li._seg;
    if (!seg) return;
    const v = voiceOf(seg.src);
    TTS.stop();
    TTS.speak(seg.tr[v], v, seg);
  });

  // 키보드: 스페이스로 시작/멈춤
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.repeat) return;
    if ($('#setDlg').open || (e.target instanceof Element && e.target.matches('input, textarea, button'))) return;
    e.preventDefault();
    $('#micBtn').click();
  });

  /* ---------- 설정 창 ---------- */

  function openSettings() {
    const d = $('#setDlg');
    for (const r of $$('input[name="engine"]', d)) r.checked = r.value === prefs.engine;
    for (const b of $$('#sizeSeg button', d)) b.setAttribute('aria-checked', String(b.dataset.size === prefs.size));
    for (const b of $$('#simulSeg button', d)) b.setAttribute('aria-checked', String((b.dataset.simul === '1') === prefs.simul));
    $('#enOn').checked = prefs.en;
    $('#origOn').checked = prefs.orig;
    $('#rate').value = prefs.rate;
    $('#rateOut').textContent = `${prefs.rate.toFixed(1)}배`;
    $('#pauseOn').checked = prefs.pause;
    $('#sonioxKey').value = '';
    paintKeyBox();
    paintEngineInfo();
    paintPauseNote();
    if (!d.open) d.showModal();
  }
  function paintKeyBox() {
    const has = !!sonioxKey();
    $('#sonioxBox').hidden = prefs.engine !== 'soniox';
    $('#sonioxKey').placeholder = has ? '저장된 키가 있어요 (바꾸려면 새로 넣기)' : 'Soniox 콘솔에서 만든 키';
    $('#keyDel').hidden = !has;
  }
  function paintEngineInfo() {
    const lines = [];
    if (prefs.engine === 'soniox') {
      lines.push(sonioxKey() ? 'Soniox 고속 모드로 들어요. 말하는 도중에 번역이 나오고, "자동 구분"을 고르면 한국어·중국어를 알아서 구분해요.' : 'Soniox 키를 넣으면 고속 모드로 바뀌어요. 그 전에는 무료 방식으로 들어요.');
      if (!SonioxEngine.ok()) lines.push('이 브라우저는 고속 모드에 필요한 기능이 없어요.');
    } else {
      lines.push(BrowserEngine.ok() ? '브라우저 음성인식으로 들어요.' : '이 브라우저는 음성인식을 지원하지 않아요. 크롬이나 사파리를 써 주세요.');
      lines.push('Translator' in self ? '번역: 이 기기 안에서(크롬 PC, 처음 한 번 모델을 받아요).' : '번역: 무료 서버 번역.');
      lines.push('"자동 구분"은 고속 모드에서만 돼요.');
    }
    $('#engineInfo').textContent = lines.join(' ');
  }
  function paintPauseNote() {
    const fast = prefs.engine === 'soniox' && !!sonioxKey();
    let t;
    if (!prefs.pause) t = '이어폰으로 들을 때예요. 읽는 동안에도 걸러 내지 않고 다 들어요.';
    else if (fast) t = '읽어 주는 소리는 언어로 구분해 걸러 내고, 듣기는 멈추지 않아요(동시통역 그대로).';
    else t = '무료 모드는 읽는 동안 잠깐 듣기를 멈춰서, 문장이 끝난 뒤에 읽어요. 이어폰을 쓰면 꺼 두세요. 그래야 말하는 도중에도 읽어요.';
    $('#pauseNote').textContent = t;
  }

  $('#setBtn').addEventListener('click', openSettings);
  $('#setDlg').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  $('#setDlg').addEventListener('change', (e) => {
    const t = e.target;
    if (t.name === 'engine') {
      prefs.engine = t.value;
      paintKeyBox();
      paintEngineInfo();
      paintPauseNote();
      if (t.value === 'soniox' && !sonioxKey()) setTimeout(() => $('#sonioxKey').focus(), 0);
    } else if (t.id === 'enOn') prefs.en = t.checked;
    else if (t.id === 'origOn') prefs.orig = t.checked;
    else if (t.id === 'pauseOn') { prefs.pause = t.checked; paintPauseNote(); }
    else return;
    savePrefs();
    applyPrefs();
    if (t.name === 'engine') {
      if (run.engine) { stop(); toast('방식을 바꿨어요. 마이크를 다시 눌러 주세요'); }
      ensureSrc();
    } else if (t.id === 'pauseOn' && run.engine) {
      if (run.kind === 'soniox') { stop(); toast('바꾼 설정은 마이크를 다시 누르면 적용돼요'); }
      else { if (!prefs.pause) guard.idle(); setStatus(statusText()); }
    }
  });
  $('#rate').addEventListener('input', (e) => {
    prefs.rate = Number(e.target.value);
    $('#rateOut').textContent = `${prefs.rate.toFixed(1)}배`;
    savePrefs();
  });
  $$('#sizeSeg button').forEach((b) => b.addEventListener('click', () => {
    prefs.size = b.dataset.size;
    savePrefs();
    applyPrefs();
    for (const x of $$('#sizeSeg button')) x.setAttribute('aria-checked', String(x === b));
  }));
  $$('#simulSeg button').forEach((b) => b.addEventListener('click', () => {
    prefs.simul = b.dataset.simul === '1';
    savePrefs();
    for (const x of $$('#simulSeg button')) x.setAttribute('aria-checked', String(x === b));
    if (run.engine) setStatus(statusText());
  }));
  $('#keySave').addEventListener('click', () => {
    const v = $('#sonioxKey').value.trim();
    if (!v) { toast('키를 넣어 주세요'); $('#sonioxKey').focus(); return; }
    if (v.length < 16 || /\s/.test(v)) { toast('키 모양이 이상해요. Soniox 콘솔에서 다시 복사해 주세요'); return; }
    store.set(KEY, v);
    $('#sonioxKey').value = '';
    prefs.engine = 'soniox';
    savePrefs();
    applyPrefs();
    paintKeyBox();
    paintEngineInfo();
    paintPauseNote();
    if (run.engine) stop();
    toast('키를 이 기기에 저장했어요. 이제 고속 모드로 들어요');
  });
  $('#sonioxKey').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#keySave').click(); } });
  $('#keyDel').addEventListener('click', () => {
    store.del(KEY);
    if (run.kind === 'soniox' && run.engine) stop();
    applyPrefs();
    paintKeyBox();
    paintEngineInfo();
    paintPauseNote();
    toast('저장된 키를 지웠어요');
    setTimeout(ensureSrc, 2700);
  });

  /* ---------- 시작 ---------- */

  TTS.init();
  if (prefs.src === 'auto' && !fastReady()) { prefs.src = 'ko'; savePrefs(); }
  applyPrefs();
  loadHistory();
  if (!BrowserEngine.ok() && !(prefs.engine === 'soniox' && sonioxKey())) {
    setStatus('이 브라우저는 음성인식 미지원');
  }
})();
