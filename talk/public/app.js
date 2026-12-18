'use strict';
/*
 * 나만의 통역 — 화면과 엔진
 *
 * 흐름: 마이크 → 음성인식(말하는 동안 글자) → 번역(영어 + 중국어/한국어) → 자막 → 문장이 끝나면 음성으로 읽기
 *
 * 엔진 두 가지
 *  1) 무료: 브라우저 음성인식(Web Speech API) + 번역
 *     - 크롬 PC는 브라우저 안 번역(Translator API, 기기 안에서 바로)
 *     - 그 밖에는 이 사이트 서버의 무료 번역(/api/translate)
 *  2) Soniox 고속: 마이크 소리를 16kHz로 바꿔 Soniox 실시간 번역에 바로 보냄(영어용, 음성 언어용 두 줄기)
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

  /* ---------- 설정 ---------- */

  const PREFS = 'talk:prefs';
  const KEY = 'talk:sonioxKey';
  const HIST = 'talk:history';
  const DEF = { src: 'ko', voice: true, en: true, orig: true, size: 'm', rate: 1.0, pause: true, engine: 'free' };
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 저장 불가 */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* 저장 불가 */ } },
  };
  const prefs = (() => {
    let p = {};
    try { p = JSON.parse(store.get(PREFS) || '{}') || {}; } catch (e) { p = {}; }
    const o = { ...DEF, ...p };
    if (o.src !== 'zh') o.src = 'ko';
    if (!['s', 'm', 'l'].includes(o.size)) o.size = 'm';
    o.rate = Math.min(1.6, Math.max(0.7, Number(o.rate) || 1));
    if (o.engine !== 'soniox') o.engine = 'free';
    return o;
  })();
  const savePrefs = () => store.set(PREFS, JSON.stringify(prefs));
  const sonioxKey = () => (store.get(KEY) || '').trim();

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
          const r = await fetch('/api/translate', {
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

  const TTS = {
    voices: [],
    queue: 0,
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
      if (!TTS.ok || !text) return;
      const u = new SpeechSynthesisUtterance(text);
      u.lang = LANG[lang].tts;
      const v = TTS.pick(lang);
      if (v) u.voice = v;
      u.rate = prefs.rate;
      TTS.queue++;
      u.onstart = () => {
        if (prefs.pause && run.engine) run.engine.pause();
        if (seg && seg.el) seg.el.classList.add('speaking');
        $('#micBtn').classList.toggle('paused', !!(prefs.pause && run.engine));
      };
      const done = () => {
        TTS.queue = Math.max(0, TTS.queue - 1);
        if (seg && seg.el) seg.el.classList.remove('speaking');
        if (!TTS.queue) {
          $('#micBtn').classList.remove('paused');
          if (run.engine) run.engine.resume();
        }
      };
      u.onend = done;
      u.onerror = done;
      speechSynthesis.speak(u);
    },
    stop() {
      if (!TTS.ok) return;
      TTS.queue = 0;
      speechSynthesis.cancel();
      $$('.seg.speaking').forEach((el) => el.classList.remove('speaking'));
      $('#micBtn').classList.remove('paused');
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
  function addSeg(src, orig, tr = {}) {
    const stick = nearBottom();
    const seg = { id: ++segId, src, orig, tr: { ...tr }, at: Date.now() };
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
      store.set(HIST, JSON.stringify(history.slice(-120).map((s) => ({ src: s.src, orig: s.orig, tr: s.tr, at: s.at }))));
    }, 600);
  }
  function loadHistory() {
    let list = [];
    try { list = JSON.parse(store.get(HIST) || '[]') || []; } catch (e) { list = []; }
    for (const s of list) {
      if (!s || (s.src !== 'ko' && s.src !== 'zh') || typeof s.orig !== 'string') continue;
      const seg = addSeg(s.src, s.orig, s.tr && typeof s.tr === 'object' ? s.tr : {});
      seg.at = s.at || seg.at;
    }
    toBottom(true);
  }

  // 지금 말하는 중인 문장
  const live = { src: 'ko', orig: '', tr: {} };
  function paintLive() {
    const box = $('#live');
    const has = !!live.orig.trim();
    box.hidden = !has;
    if (!has) return;
    const v = voiceOf(live.src);
    $('.orig', box).textContent = live.orig;
    $('.orig', box).lang = live.src;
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
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i];
          const text = res[0] ? res[0].transcript : '';
          if (res.isFinal) {
            if (!done.has(i)) { done.add(i); this.lastInterim = ''; this.cb.onFinal(text); }
          } else interim += text;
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

  class SonioxEngine {
    constructor(src, key, cb) {
      this.src = src;
      this.key = key;
      this.cb = cb;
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
      this.streams = targetsOf(this.src).map((t, i) => this.open(t, i));
      this.keepTimer = setInterval(() => {
        if (!this.paused) return;
        for (const s of this.streams) if (s.ready && s.ws.readyState === 1) s.ws.send(JSON.stringify({ type: 'keepalive' }));
      }, 5000);
      this.cb.onState('listening');
    }
    open(target, idx) {
      const s = { target, idx, ws: null, ready: false, queue: [], finO: '', finT: '', nfO: '', nfT: '', t0: null, t1: null, last: null };
      const cfg = {
        model: 'stt-rt-v6',
        audio_format: 'pcm_s16le',
        sample_rate: 16000,
        num_channels: 1,
        language_hints: [this.src],
        language_hints_strict: true,
        enable_endpoint_detection: true,
        max_endpoint_delay_ms: 500,
        translation: { type: 'one_way', target_language: target },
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
        if (s.finO.trim()) this.endSeg(s);
        if (!this.stopped && !s.errored) { s.errored = true; this.cb.onError('soniox', { code: ev.code, message: ev.reason }); }
      };
      s.ws = ws;
      return s;
    }
    onAudio(d) {
      if (d && typeof d.peak === 'number') this.cb.onLevel(this.paused ? 0 : d.peak);
      if (this.stopped || this.paused || !d || !d.pcm) return;
      for (const s of this.streams) {
        if (s.ready && s.ws.readyState === 1) s.ws.send(d.pcm);
        else if (s.queue.length < 40) s.queue.push(d.pcm); // 연결되는 동안 4초까지 모아 뒀다가 보냄
      }
    }
    onMsg(s, m) {
      if (m.error_code || m.error_message) {
        s.errored = true;
        this.cb.onError('soniox', { code: m.error_code, type: m.error_type, message: m.error_message });
        return;
      }
      let nfO = '';
      let nfT = '';
      for (const tk of m.tokens || []) {
        const text = tk.text || '';
        if (text === '<end>' || text === '<fin>') { if (tk.is_final) this.endSeg(s); continue; }
        const isT = tk.translation_status === 'translation';
        if (tk.is_final) {
          if (isT) {
            // 문장을 끝낸 뒤 늦게 온 번역은 방금 끝난 문장에 붙여요
            if (!s.finO && !s.nfO && s.last && Date.now() - s.last.at < 4000) this.lateTr(s, text);
            else s.finT += text;
          } else {
            s.finO += text;
            if (tk.start_ms != null) { if (s.t0 == null) s.t0 = tk.start_ms; s.t1 = tk.end_ms != null ? tk.end_ms : tk.start_ms; }
          }
        } else if (isT) nfT += text;
        else nfO += text;
      }
      s.nfO = nfO;
      s.nfT = nfT;
      this.emitLive();
      if (m.finished) { if (s.finO.trim()) this.endSeg(s); s.finished = true; }
    }
    emitLive() {
      const [a, b] = this.streams;
      const orig = a ? a.finO + a.nfO : '';
      const tr = {};
      if (a) tr[a.target] = (a.finT + a.nfT).trim();
      if (b) tr[b.target] = (b.finT + b.nfT).trim();
      this.cb.onInterim(orig, tr);
    }
    endSeg(s) {
      const seg = { orig: s.finO.trim(), tr: s.finT.trim(), t0: s.t0, t1: s.t1, at: Date.now() };
      s.finO = '';
      s.finT = '';
      s.t0 = null;
      s.t1 = null;
      if (!seg.orig && !seg.tr) return;
      s.last = seg;
      if (s.idx === 0) {
        // 영어 쪽이 문장을 끝내면 화면에 한 줄 추가, 미리 끝난 음성 언어 쪽이 있으면 붙여요
        const out = this.cb.onFinal(seg.orig, { [s.target]: seg.tr });
        if (out) { out.t0 = seg.t0; out.t1 = seg.t1; }
        seg.out = out;
        const j = this.bestPending(seg);
        if (out && j >= 0) {
          const p = this.pending.splice(j, 1)[0];
          p.out = out;
          this.cb.onAttach(out, this.streams[1].target, p.tr, true); // 이미 읽어 준 문장
        }
      } else {
        // 음성 언어 쪽은 끝나는 즉시 읽어 주고(가장 빠르게), 같은 때에 말한 영어 문장 줄에 붙여요
        this.cb.onSpeak(seg.tr, s.target);
        const target = this.cb.findSeg(seg.t0, seg.t1, s.target);
        if (target) this.cb.onAttach(target, s.target, seg.tr, true);
        else { this.pending.push(seg); if (this.pending.length > 5) this.pending.shift(); }
        seg.out = target || null;
      }
      this.emitLive();
    }
    lateTr(s, text) {
      const seg = s.last;
      seg.tr += text;
      if (seg.out) this.cb.onAttach(seg.out, s.target, seg.tr.trim(), true);
      else if (s.idx === 1) { const p = this.pending.find((x) => x === seg); if (p) p.tr = seg.tr; }
    }
    // 같은 때에 말한(시간이 겹치는) 문장을 찾고, 없으면 먼저 온 것부터
    bestPending(seg) {
      if (!this.pending.length) return -1;
      let best = 0;
      let bestOv = 0;
      this.pending.forEach((p, i) => {
        const ov = overlap(seg.t0, seg.t1, p.t0, p.t1);
        if (ov > bestOv) { bestOv = ov; best = i; }
      });
      return best;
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

  const run = { engine: null, kind: '', src: 'ko', interimTimer: 0, interimSeq: 0, lastInterimText: '', wake: null };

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
    run.src = src;
    run.kind = kind;
    live.src = src;
    TTS.unlock();
    const mic = $('#micBtn');
    mic.setAttribute('aria-pressed', 'true');
    mic.setAttribute('aria-label', '듣기 멈추기');
    setStatus('준비하는 중…');
    const cb = {
      onState: (st) => { if (st === 'listening' && run.engine) setStatus(statusText()); },
      onInterim: (orig, tr) => onInterim(orig, tr),
      onFinal: (orig, tr) => onFinal(orig, tr),
      onError: (code, info) => onEngineError(code, info),
      onLevel: (p) => { mic.style.setProperty('--lvl', Math.min(1, p * 3).toFixed(2)); },
      onSpeak: (text, lang) => { if (prefs.voice) TTS.speak(text, lang, null); },
      onAttach: (seg, lang, text, spoken) => attachTr(seg, lang, text, spoken),
      findSeg: (t0, t1, lang) => findSegByTime(t0, t1, lang),
    };
    if (kind === 'soniox') {
      run.engine = new SonioxEngine(src, sonioxKey(), cb);
      run.engine.start().catch((e) => { console.log('soniox start', e); onEngineError('soniox', { message: String(e && e.message || e) }); });
    } else {
      // 브라우저 번역기는 사용자가 누른 순간에 준비해야 받을 수 있어요(크롬 PC)
      T.prepare(src).then(() => { if (run.engine) setStatus(statusText()); });
      run.engine = new BrowserEngine(src, cb);
      run.engine.start();
    }
    keepAwake(true);
  }

  function stop() {
    const e = run.engine;
    run.engine = null;
    if (e) e.stop();
    clearTimeout(run.interimTimer);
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
    if (run.kind === 'soniox') return `듣는 중 · ${LANG[run.src].name} (고속)`;
    return `듣는 중 · ${LANG[run.src].name}${T.isLocal(run.src) ? ' · 기기 번역' : ''}`;
  }

  // 지금 말하는 중: 글자는 바로, 번역은 잠깐씩 모아서
  function onInterim(orig, tr) {
    live.orig = orig || '';
    if (tr) {
      live.tr = { ...tr };
      paintLive();
      return;
    }
    paintLive();
    const text = live.orig.trim();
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
  function onFinal(orig, tr) {
    const text = String(orig || '').trim();
    const src = run.src;
    run.interimSeq++;
    run.lastInterimText = '';
    clearTimeout(run.interimTimer);
    clearLive();
    if (!text && !(tr && Object.values(tr).some(Boolean))) return null;
    const seg = addSeg(src, text, tr || {});
    if (run.kind !== 'soniox') translateSeg(seg);
    return seg;
  }

  async function translateSeg(seg) {
    const v = voiceOf(seg.src);
    const out = await T.translate(seg.orig, seg.src, targetsOf(seg.src));
    Object.assign(seg.tr, out);
    updateSeg(seg);
    if (out[v] && prefs.voice) TTS.speak(out[v], v, seg);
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
    const cand = history.slice(-6).filter((s) => !s.tr[lang] && s.src === run.src);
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
      toast(`이 브라우저는 ${LANG[run.src].name} 음성인식을 지원하지 않아요. 크롬을 쓰거나 Soniox 고속 모드를 써 주세요`, 6000);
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

  function applyPrefs() {
    document.body.dataset.size = prefs.size;
    document.body.classList.toggle('no-en', !prefs.en);
    document.body.classList.toggle('no-orig', !prefs.orig);
    for (const b of $$('.dir button')) b.setAttribute('aria-checked', String(b.dataset.src === prefs.src));
    const v = voiceOf(prefs.src);
    $('#voiceLabel').textContent = `${LANG[v].name}로 읽어 주기`;
    $('#voiceBtn').setAttribute('aria-pressed', String(prefs.voice));
    const fast = prefs.engine === 'soniox' && !!sonioxKey();
    const badge = $('#engineBadge');
    badge.textContent = fast ? 'Soniox 고속' : '무료';
    badge.classList.toggle('fast', fast);
  }

  $$('.dir button').forEach((b) => b.addEventListener('click', () => {
    if (prefs.src === b.dataset.src) return;
    const wasOn = !!run.engine;
    if (wasOn) stop();
    prefs.src = b.dataset.src;
    savePrefs();
    applyPrefs();
    toast(`${LANG[prefs.src].name}로 말하기 → ${targetsOf(prefs.src).map((t) => LANG[t].name).join(' · ')}`);
    if (wasOn) start();
  }));

  $('#voiceBtn').addEventListener('click', () => {
    prefs.voice = !prefs.voice;
    savePrefs();
    applyPrefs();
    if (!prefs.voice) TTS.stop();
    toast(prefs.voice ? `${LANG[voiceOf(prefs.src)].name} 번역을 소리로 읽어 줘요` : '소리로 읽기를 껐어요');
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
    for (const b of $$('.seg3 button', d)) b.setAttribute('aria-checked', String(b.dataset.size === prefs.size));
    $('#enOn').checked = prefs.en;
    $('#origOn').checked = prefs.orig;
    $('#rate').value = prefs.rate;
    $('#rateOut').textContent = `${prefs.rate.toFixed(1)}배`;
    $('#pauseOn').checked = prefs.pause;
    $('#sonioxKey').value = '';
    paintKeyBox();
    paintEngineInfo();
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
      lines.push(sonioxKey() ? 'Soniox 고속 모드로 들어요. 말하는 도중에 번역이 나와요.' : 'Soniox 키를 넣으면 고속 모드로 바뀌어요. 그 전에는 무료 방식으로 들어요.');
      if (!SonioxEngine.ok()) lines.push('이 브라우저는 고속 모드에 필요한 기능이 없어요.');
    } else {
      lines.push(BrowserEngine.ok() ? '브라우저 음성인식으로 들어요.' : '이 브라우저는 음성인식을 지원하지 않아요. 크롬이나 사파리를 써 주세요.');
      lines.push('Translator' in self ? '번역: 이 기기 안에서(크롬 PC, 처음 한 번 모델을 받아요).' : '번역: 무료 서버 번역.');
    }
    $('#engineInfo').textContent = lines.join(' ');
  }

  $('#setBtn').addEventListener('click', openSettings);
  $('#setDlg').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  $('#setDlg').addEventListener('change', (e) => {
    const t = e.target;
    if (t.name === 'engine') {
      prefs.engine = t.value;
      paintKeyBox();
      paintEngineInfo();
      if (t.value === 'soniox' && !sonioxKey()) setTimeout(() => $('#sonioxKey').focus(), 0);
    } else if (t.id === 'enOn') prefs.en = t.checked;
    else if (t.id === 'origOn') prefs.orig = t.checked;
    else if (t.id === 'pauseOn') prefs.pause = t.checked;
    else return;
    savePrefs();
    applyPrefs();
    if (t.name === 'engine' && run.engine) { stop(); toast('방식을 바꿨어요. 마이크를 다시 눌러 주세요'); }
  });
  $('#rate').addEventListener('input', (e) => {
    prefs.rate = Number(e.target.value);
    $('#rateOut').textContent = `${prefs.rate.toFixed(1)}배`;
    savePrefs();
  });
  $$('.seg3 button').forEach((b) => b.addEventListener('click', () => {
    prefs.size = b.dataset.size;
    savePrefs();
    applyPrefs();
    for (const x of $$('.seg3 button')) x.setAttribute('aria-checked', String(x === b));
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
    toast('저장된 키를 지웠어요');
  });

  /* ---------- 시작 ---------- */

  TTS.init();
  applyPrefs();
  loadHistory();
  if (!BrowserEngine.ok() && !(prefs.engine === 'soniox' && sonioxKey())) {
    setStatus('이 브라우저는 음성인식 미지원');
  }
})();
