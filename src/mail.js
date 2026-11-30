/*
 * 인증 메일 보내기 (Gmail SMTP)
 * - Cloudflare 비밀 변수 SMTP_USER(보내는 Gmail 주소)와 SMTP_PASS(Gmail 앱 비밀번호 16자리)가 있어야 메일이 나가요.
 * - Cloudflare Workers의 TCP 소켓으로 smtp.gmail.com:465(처음부터 암호화)에 바로 붙어서 보냅니다.
 * - SMTP_HOST / SMTP_PORT / SMTP_TLS=off 는 시험용(내 컴퓨터의 가짜 메일 서버)으로만 씁니다.
 */

const enc = new TextEncoder();

export const mailReady = (env) => !!(env && (env.MAILER || (env.SMTP_USER && env.SMTP_PASS)));

export async function sendMail(env, msg) {
  if (env.MAILER) return env.MAILER(msg); // 테스트에서 넣는 가짜 우체통
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('SMTP 시간 초과')), 20000); });
  try {
    return await Promise.race([smtpSend(env, msg), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function smtpSend(env, { to, subject, text }) {
  const user = String(env.SMTP_USER).trim();
  const pass = String(env.SMTP_PASS).replace(/\s+/g, ''); // 앱 비밀번호는 4자리씩 띄어 쓴 채로 복사되는 경우가 많아요
  const host = env.SMTP_HOST || 'smtp.gmail.com';
  const port = Number(env.SMTP_PORT || 465);
  const { connect } = await import('cloudflare:sockets');
  const sock = connect({ hostname: host, port }, { secureTransport: env.SMTP_TLS === 'off' ? 'off' : 'on' });
  const w = sock.writable.getWriter();
  const r = sock.readable.getReader();
  const dec = new TextDecoder();
  let buf = '';

  // 여러 줄 응답("250-…" … "250 …")을 끝 줄까지 읽어서 돌려줘요.
  const reply = async () => {
    for (;;) {
      const lines = buf.split('\r\n');
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3}(?: |$)/.test(lines[i])) {
          buf = lines.slice(i + 1).join('\r\n');
          return { code: Number(lines[i].slice(0, 3)), text: lines.slice(0, i + 1).join(' / ') };
        }
      }
      const { value, done } = await r.read();
      if (done) throw new Error('SMTP 연결이 끊겼어요');
      buf += dec.decode(value, { stream: true });
    }
  };
  const send = (line) => w.write(enc.encode(line + '\r\n'));
  const expect = async (codes, step) => {
    const x = await reply();
    if (!codes.includes(x.code)) throw new Error(`SMTP ${step} 실패: ${x.text.slice(0, 300)}`);
    return x;
  };

  try {
    await expect([220], '연결');
    await send('EHLO multiview');
    await expect([250], 'EHLO');
    await send('AUTH PLAIN ' + b64(`\0${user}\0${pass}`));
    await expect([235], '로그인');
    await send(`MAIL FROM:<${user}>`);
    await expect([250], 'MAIL FROM');
    await send(`RCPT TO:<${to}>`);
    await expect([250, 251], 'RCPT TO');
    await send('DATA');
    await expect([354], 'DATA');
    await w.write(enc.encode(buildMessage(user, to, subject, text) + '\r\n.\r\n'));
    await expect([250], '보내기');
    await send('QUIT');
    await reply().catch(() => null);
  } finally {
    try { await w.close(); } catch (e) { /* 이미 닫힘 */ }
    try { sock.close(); } catch (e) { /* 이미 닫힘 */ }
  }
}

export function buildMessage(from, to, subject, text) {
  const id = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return [
    `From: ${encWords('나만의 멀티뷰')} <${from}>`,
    `To: <${to}>`,
    `Subject: ${encWords(subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${id}@${from.split('@')[1] || 'multiview'}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(text).match(/.{1,76}/g).join('\r\n'),
  ].join('\r\n');
}

// 한글 제목·이름: 짧은 조각으로 나눠서 =?UTF-8?B?…?= 로 (한 조각 75자 제한)
function encWords(s) {
  const parts = [];
  let cur = '';
  for (const ch of s) {
    if (enc.encode(cur + ch).length > 39) { parts.push(cur); cur = ''; }
    cur += ch;
  }
  if (cur) parts.push(cur);
  return parts.map((p) => `=?UTF-8?B?${b64(p)}?=`).join('\r\n ');
}

function b64(s) {
  const u = enc.encode(s);
  let bin = '';
  for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(bin);
}
