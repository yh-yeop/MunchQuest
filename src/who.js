// 기기 열쇠: 계정 없이 "이 기기의 캐릭터"를 알아보는 12글자. 이 글자가 곧 이어하기 코드다 (다른 기기에 넣으면 같은 캐릭터).
// 서버에는 해시만 남는다 (worker/). 아는 사람은 누구나 그 캐릭터로 들어올 수 있으니 화면에는 눌러야 보인다.
const CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // 헷갈리는 0 · 1 · I · L · O 는 뺐다
const LEN = 12;
const KEY = 'munch:key';

export function newKey(random = (a) => crypto.getRandomValues(a)) {
  let out = '';
  while (out.length < LEN) for (const b of random(new Uint8Array(24))) if (b < 248 && out.length < LEN) out += CHARS[b % 31];   // 248 = 31 × 8: 고르게
  return out;
}
// 손으로 친 코드: 소문자 · 빈칸 · 줄표는 봐준다. 모양이 아니면 null
export function parseKey(s) {
  const k = String(s || '').toUpperCase().replace(/[\s-]/g, '');
  return k.length === LEN && [...k].every((c) => CHARS.includes(c)) ? k : null;
}
export const showKey = (k) => k.replace(/(.{4})(?=.)/g, '$1-');

// 어디에 남길지: 보통은 local(이 기기에 계속), 같이 쓰는 PC면 session(탭을 닫으면 사라짐)
export function createWho({ local = area('localStorage'), session = area('sessionStorage') } = {}) {
  const read = (s) => { try { return parseKey(s?.getItem(KEY)); } catch (e) { return null; } };
  const write = (s, v) => { try { if (v) s.setItem(KEY, v); else s.removeItem(KEY); } catch (e) { /* 저장이 막힌 환경: 이 탭에서만 */ } };
  let shared = !!read(session);
  let key = read(session) || read(local);
  const put = () => { write(session, shared ? key : null); write(local, shared ? null : key); };
  return {
    get key() { if (!key) { key = newKey(); put(); } return key; },
    get known() { return !!key; },
    get shared() { return shared; },
    setShared(on) { shared = on; if (key) put(); },
    use(code) { const k = parseKey(code); if (!k) return false; key = k; put(); return true; },
  };
}
function area(name) { try { return globalThis[name]; } catch (e) { return null; } }
