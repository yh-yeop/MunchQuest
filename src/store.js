// 저장소. Server 는 아래 네 가지만 부른다 (어디에 적는지는 모른다). 진짜 서버는 worker/src/store.js 의 SqlStore.
//   load(who) → 캐릭터 | null · owner(nameKey) → who | null · world() → 세계 | null
//   commit({ chars, world }) → 한 번에 모두 적거나, 못 적으면 던진다 (반만 적히는 일이 없어야 한다)
// 여기 것은 메모리에만 있다 — 시험 · 방장 브라우저 · 혼자 연습용.
export class MemoryStore {
  constructor() { this.chars = new Map(); this.names = new Map(); this.w = null; this.commits = 0; this.fail = false; }
  load(who) { const s = this.chars.get(who); return s ? JSON.parse(s) : null; }   // 꺼낸 쪽이 고쳐도 저장본은 그대로
  owner(key) { return this.names.get(key) ?? null; }
  world() { return this.w ? JSON.parse(this.w) : null; }
  commit({ chars = [], world = null }) {
    if (this.fail) throw new Error('저장 실패 (시험)');
    this.commits++;
    for (const c of chars) {
      for (const [k, w] of this.names) if (w === c.who && k !== c.nameKey) this.names.delete(k);
      this.names.set(c.nameKey, c.who);
      this.chars.set(c.who, JSON.stringify(c));
    }
    if (world) this.w = JSON.stringify(world);
  }
}
