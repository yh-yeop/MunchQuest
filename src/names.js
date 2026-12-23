// 이름: 세계에서 하나뿐이라 "민수가 뿔을 부쉈어요"의 민수는 늘 같은 사람이다.
// 거르기는 작게 — 흔한 욕 몇 개와 사칭만. 빠져나가는 말은 있다 (친구끼리 하는 게임이라 여기까지)
export const COOK = '주방장';   // 아무도 안 남겼을 때 냄비를 채우는 사람
const RESERVED = [COOK, '운영자', '관리자', '시스템', 'admin', 'system'];
const BAD = ['시발', '씨발', '씨바', '시바알', 'ㅅㅂ', 'ㅆㅂ', '병신', 'ㅂㅅ', '지랄', 'ㅈㄹ', '좆', '존나', '개새', '새끼', '미친놈', '미친년', '니애미', '느금', '보지', '자지', '섹스', 'fuck', 'shit', 'bitch', 'nigg', 'sex'];

export const cleanName = (s) => (typeof s === 'string' ? s.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u00a0\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff<>]/g, ' ').replace(/ +/g, ' ').trim().slice(0, 12).trim() : '');
// 같은 이름인지 견주는 꼴: 띄어쓰기 · 대소문자 · 전각만 다른 것은 같은 이름
export const nameKey = (s) => s.normalize('NFKC').toLowerCase().replace(/[\s._\-~*'"`,!?]/g, '');
export function nameOk(s) {
  const k = nameKey(s);
  return !!k && !RESERVED.includes(k) && !BAD.some((b) => k.includes(b));
}
