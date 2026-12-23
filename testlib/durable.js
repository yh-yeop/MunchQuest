// Durable Object 흉내: Node 만으로 worker/src/index.js 를 그대로 돌린다 (시험 · tools/dev-server.mjs).
// 진짜와 다른 점: 요청 한도 · 잠들기 · 출력 문(저장이 끝나야 메시지가 나가는 것)은 없다.
export class PairSocket {
  constructor() { this.l = {}; this.early = []; this.accepted = false; this.closed = null; this.peer = null; }
  accept() { this.accepted = true; }
  // 듣는 쪽이 붙기 전에 온 것은 모아 뒀다 준다 (진짜도 그렇다)
  addEventListener(t, f) {
    (this.l[t] ||= []).push(f);
    const e = this.early.filter((x) => x.t === t);
    if (e.length) { this.early = this.early.filter((x) => x.t !== t); for (const x of e) f(x.e); }
  }
  emit(t, e = {}) { if (this.l[t]) for (const f of this.l[t]) f(e); else this.early.push({ t, e }); }
  send(d) { if (this.closed) throw new Error('closed'); this.peer.emit('message', { data: d }); }
  close(code = 1000, reason = '') { if (this.closed) throw new Error('already closed'); this.closed = { code, reason }; this.peer.emit('close', { code, reason }); }
}
export class WebSocketPair { constructor() { const a = new PairSocket(), b = new PairSocket(); a.peer = b; b.peer = a; this[0] = a; this[1] = b; } }

// Node 의 Response 는 101 을 못 만든다
const Real = globalThis.Response;
export class DurableResponse extends Real {
  constructor(body, init = {}) {
    super(init.status === 101 ? null : body, init.status === 101 ? { ...init, status: 200 } : init);
    if (init.status === 101) { Object.defineProperty(this, 'status', { value: 101 }); this.webSocket = init.webSocket; }
  }
}
export function installGlobals() { globalThis.WebSocketPair = WebSocketPair; globalThis.Response = DurableResponse; }

// 저장소 흉내: node:sqlite 위에 ctx.storage.sql.exec · transactionSync 만. file 을 주면 파일에 남는다 (서버를 껐다 켜 보기)
export async function sqlState(file = ':memory:') {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  const stat = { rows: 0 };
  const storage = {
    sql: {
      exec(q, ...a) {
        if (/^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)/i.test(q)) throw new Error('진짜에서는 sql.exec 로 트랜잭션을 못 연다');
        const s = db.prepare(q);
        if (/^\s*SELECT/i.test(q)) { const r = s.all(...a).map((x) => ({ ...x })); return { toArray: () => r }; }
        stat.rows += Number(s.run(...a).changes);
        return { toArray: () => [] };
      },
    },
    transactionSync(f) {
      db.exec('BEGIN');
      try { const r = f(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
  return { storage, stat, close: () => db.close() };
}
