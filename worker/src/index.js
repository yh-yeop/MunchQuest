// 권위 서버. wss://<worker>/world 로 붙으면 하나뿐인 세계(Durable Object 하나)로 넘긴다.
// 게임 규칙은 브라우저 방장 모드와 같은 ../../src/server.js — 한 코드로 두 곳에서 돈다.
import { Server, TICK_HZ } from '../../src/server.js';
import { SqlStore } from './store.js';

const ALLOWED_ORIGINS = new Set([
  'https://yh-yeop.github.io',
  'http://127.0.0.1:8765',
  'http://localhost:8765',
]);
const WORLD = 'world-1';           // 바꾸면 새 세계가 된다 (저장된 캐릭터도 따로)
const NEAR = 'apac-ne';            // 한국 가까이. 처음 만들 때 한 번만 듣고, 그 뒤로는 자리를 옮기지 않는다
const MAX_CONNS = 60;              // 접속 자리 50 + 갈아타는 중인 것
const MAX_MSG_BYTES = 8 * 1024;
const MAX_MSGS_PER_SEC = 30;       // 클라이언트는 입력 10번 + ping. 넘치면 끊음 (무료 요청 한도 보호)
const MAX_WAITING = 40;            // 열쇠를 확인하는 동안 미뤄 둘 메시지
export const DAY_LIMIT = 90000;    // 무료 한도는 하루 100,000 요청 (들어온 메시지 20개 = 1). 여기서 새로 들어오는 것만 막는다

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/') return new Response('munchquest ok\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    if (url.pathname !== '/world') return new Response('not found\n', { status: 404 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('websocket only\n', { status: 426 });
    const origin = req.headers.get('Origin');
    if (!ALLOWED_ORIGINS.has(origin)) return new Response('forbidden origin\n', { status: 403 });
    return env.ROOMS.get(env.ROOMS.idFromName(WORLD), { locationHint: NEAR }).fetch(req);
  },
};

// 기기 열쇠는 그대로 적지 않고 해시만 쓴다
export async function whoOf(key) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('munch:' + key));
  return [...new Uint8Array(d)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// 하루에 쓴 요청 어림 (날짜는 UTC — 한국 아침 9시에 새로 센다)
export class Usage {
  constructor(old = null) { this.day = old?.day || 0; this.conns = old?.conns || 0; this.msgs = old?.msgs || 0; }
  toJSON() { return { day: this.day, conns: this.conns, msgs: this.msgs }; }
  roll() { const d = Math.floor(Date.now() / 86400000); if (d !== this.day) { this.day = d; this.conns = 0; this.msgs = 0; } }
  get used() { this.roll(); return this.conns + Math.ceil(this.msgs / 20); }
}

// 이름이 Room 인 까닭: 이미 올린 적이 있으면 클래스 이름을 바꿀 때 옮기는 절차가 따로 든다. 하는 일은 세계 하나
export class Room {
  constructor(state) {
    this.store = new SqlStore(state.storage);
    this.store.sweep(Date.now());
    this.server = new Server({ store: this.store, needWho: true, now: () => Date.now() });   // Worker 의 시계는 I/O · 타이머 사이에만 가지만 틱 간격 재기엔 충분
    this.usage = new Usage(this.store.get('usage'));   // 서버가 다시 켜져도 오늘 쓴 만큼은 이어서 센다
    this.timer = null;
  }

  async fetch() {
    const [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    const res = new Response(null, { status: 101, webSocket: client });
    const refuse = (m) => { ws.send(JSON.stringify(m)); ws.close(1000, 'bye'); return res; };
    this.usage.roll();
    this.usage.conns++;
    if (this.usage.used > DAY_LIMIT) return refuse({ t: 'bye', why: 'quota' });
    if (this.server.conns.size >= MAX_CONNS) return refuse({ t: 'full' });

    const handlers = [], closers = [];
    let closed = false, windowStart = Date.now(), count = 0;
    let waiting = null;   // 열쇠를 해시하는 동안 온 메시지 (순서를 지킨다)
    const finish = () => {
      if (closed) return;
      closed = true;
      for (const f of closers) f();
      if (this.server.conns.size === 0) this.stop();
    };
    const conn = {
      who: null,
      send: (msg) => { if (!closed) { try { ws.send(JSON.stringify(msg)); } catch (e) { finish(); } } },
      onMessage: (f) => handlers.push(f),
      onClose: (f) => closers.push(f),
      close: () => { try { ws.close(1000, 'bye'); } catch (e) { /* 이미 닫힘 */ } finish(); },
    };
    const pass = (msg) => { if (!closed) for (const f of handlers) f(msg); };
    const cut = () => { try { ws.close(1008, 'too much'); } catch (err) { /* 무시 */ } finish(); };
    ws.addEventListener('message', (e) => {
      if (closed) return;
      const now = Date.now();
      this.usage.roll();
      this.usage.msgs++;
      if (now - windowStart >= 1000) { windowStart = now; count = 0; }
      if (++count > MAX_MSGS_PER_SEC || typeof e.data !== 'string' || e.data.length > MAX_MSG_BYTES) { cut(); return; }
      let msg;
      try { msg = JSON.parse(e.data); } catch (err) { return; }
      if (waiting) { if (waiting.push(msg) > MAX_WAITING) cut(); return; }
      if (msg && msg.t === 'hello' && typeof msg.key === 'string' && conn.who === null) {
        const { key, ...rest } = msg;   // 열쇠는 여기까지만
        waiting = [rest];
        whoOf(key.slice(0, 64)).then((who) => {
          conn.who = who;
          const q = waiting;
          waiting = null;
          for (const m of q) pass(m);
        }, finish);
        return;
      }
      pass(msg);
    });
    // 상대가 먼저 닫으면 닫기 응답을 보내야 상대 소켓이 '닫는 중'에 멈춰 있지 않는다
    ws.addEventListener('close', () => { try { ws.close(1000, 'bye'); } catch (err) { /* 이미 닫힘 */ } finish(); });
    ws.addEventListener('error', finish);
    this.server.connect(conn);
    this.start();
    return res;
  }

  start() {
    if (this.timer) return;
    let n = 0;
    this.timer = setInterval(() => { this.server.update(); if (++n % (TICK_HZ * 60) === 0) this.saveUsage(); }, 1000 / TICK_HZ);
  }
  stop() { if (this.timer) this.saveUsage(); clearInterval(this.timer); this.timer = null; }
  saveUsage() { try { this.store.put('usage', this.usage); } catch (e) { /* 다음에 다시. 세는 값이라 조금 틀려도 된다 */ } }
}
