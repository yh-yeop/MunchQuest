// 받침에 따라 바뀌는 말 (이/가 · 을/를 · 은/는). 한글이 아니면 '이(가)' 대신 받침 없는 쪽으로 읽는다
const last = (w) => { const c = w.charCodeAt(w.length - 1) - 0xac00; return c >= 0 && c < 11172 ? c % 28 : /[0136789lmnr]$/i.test(w) ? 1 : 0; };
export const josa = (w, withEnd, without) => w + (last(w) ? withEnd : without);
export const iga = (w) => josa(w, '이', '가');
export const eul = (w) => josa(w, '을', '를');
export const eun = (w) => josa(w, '은', '는');
