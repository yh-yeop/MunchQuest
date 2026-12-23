// 캐릭터 저장소. Server 는 load · save 만 부른다 (어디에 적는지는 모른다).
// 여기 것은 메모리에만 있다 — 서버가 켜져 있는 동안은 나갔다 와도 그대로, 서버가 꺼지면 사라진다. 시험 · 방장 브라우저도 이걸 쓴다.
export class MemoryStore {
  constructor() { this.chars = new Map(); }   // who → JSON 문자열 (꺼낸 쪽이 고쳐도 저장본은 그대로)
  load(who) { const s = this.chars.get(who); return s ? JSON.parse(s) : null; }
  save(char) { this.chars.set(char.who, JSON.stringify(char)); }
}
