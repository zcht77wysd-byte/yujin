/*
 * 나만의 통역 — 서버
 * - 화면 파일은 저장소의 public/talk/ 에 있어요(멀티뷰 사이트의 /talk/ 주소로 나가요)
 * - /api/translate : 무료 서버 번역(Cloudflare Workers AI의 m2m100). 크롬 PC처럼 브라우저 안에서
 *   번역이 되면 이 서버는 안 쓰고, 휴대폰 등에서만 써요.
 * - 음성은 서버를 거치지 않아요(무료 모드: 브라우저 음성인식, 고속 모드: 브라우저 → Soniox 직접).
 */

const LANGS = new Set(['ko', 'zh', 'en']);
const MAX_TEXT = 600;

// 통역 앱의 서버 기능. sub는 '/api/' 뒤의 이름이에요(translate, health).
// 멀티뷰 서버(src/worker.js)가 /talk/api/… 로 들어온 요청을 여기로 넘겨요.
export function talkApi(req, env, sub) {
  if (sub === 'translate') return translateRoute(req, env);
  if (sub === 'health') return json({ ok: true, ai: !!env.AI });
  return json({ error: 'not_found' }, 404);
}

// 통역 앱만 따로 올릴 때(talk/wrangler.jsonc)
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) return talkApi(req, env, url.pathname.slice(5));
    return env.ASSETS.fetch(req);
  },
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function translateRoute(req, env) {
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const origin = req.headers.get('origin');
  if (origin && origin !== new URL(req.url).origin) return json({ error: 'bad_origin' }, 403);
  if (!env.AI) return json({ error: 'ai_off' }, 503);
  let b;
  try { b = await req.json(); } catch (e) { return json({ error: 'bad_json' }, 400); }
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  const from = String(b.from || '');
  const to = Array.isArray(b.to) ? [...new Set(b.to.map(String))] : [];
  if (!text) return json({ error: 'empty' }, 400);
  if (text.length > MAX_TEXT) return json({ error: 'too_long' }, 413);
  if (!LANGS.has(from) || !to.length || to.length > 2 || to.some((t) => !LANGS.has(t) || t === from)) return json({ error: 'bad_lang' }, 400);

  const out = {};
  try {
    await Promise.all(to.map(async (t) => {
      out[t] = await m2m(env, text, from, t);
    }));
  } catch (e) {
    const msg = String(e && e.message || e);
    console.log('translate error', msg);
    // 하루 무료 한도를 넘으면 Workers AI가 막아요
    if (isQuota(e)) return json({ error: 'quota' }, 429);
    return json({ error: 'ai_failed' }, 502);
  }
  return json({ ok: true, out });
}

// Cloudflare 안내에는 언어를 'ko' 같은 코드로도, 'korean' 같은 이름으로도 적어 놓아서
// 코드로 먼저 해 보고, 안 되면(오류·빈 결과) 이름으로 한 번 더 해요. 한도 초과는 바로 넘겨요.
const LANG_NAME = { ko: 'korean', zh: 'chinese', en: 'english' };
const MODEL = '@cf/meta/m2m100-1.2b';
async function m2m(env, text, from, to) {
  let first;
  try {
    const r = cleanOut(pick(await env.AI.run(MODEL, { text, source_lang: from, target_lang: to })));
    if (r) return r;
  } catch (e) {
    if (isQuota(e)) throw e;
    first = e;
  }
  const r = cleanOut(pick(await env.AI.run(MODEL, { text, source_lang: LANG_NAME[from], target_lang: LANG_NAME[to] })));
  if (!r && first) throw first;
  return r;
}
const pick = (r) => r && (r.translated_text ?? (r.result && r.result.translated_text));
const isQuota = (e) => /4006|limit|quota|neuron/i.test(String(e && e.message || e));

function cleanOut(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}
