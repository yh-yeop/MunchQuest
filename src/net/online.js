// 한 세계에 붙어 있기: 처음 들어가고, 끊기면 저절로 다시 붙는다. 화면(DOM)은 모른다.
// 붙을 때마다 Client 를 새로 만든다 — 어디까지 했는지는 서버가 안다 (기기 열쇠로 찾음).
export const RETRY_MS = [500, 1000, 2000, 4000, 8000, 15000];   // 그 뒤로는 15초마다
export const GIVE_UP_MS = 120000;   // 이만큼 안 붙으면 시작 화면으로
const FIRST_TRIES = 2;              // 처음 들어갈 때는 두 번까지만 (오래 기다리게 하지 않고 알려 준다)
const SILENT_MS = 5000;             // 소식(스냅샷)이 이만큼 없으면 끊긴 것으로 본다

// connect(): Promise<연결>, client(연결, onEvent): Client 를 만든다
// onState(상태): { s: 'joining' | 'on' | 'again' | 'off', client, tries, why }
export class Online {
  constructor({ connect, client, onState = () => {}, onEvent = () => {}, now = () => performance.now(),
    schedule = (f, ms) => setTimeout(f, ms), cancel = (t) => clearTimeout(t) }) {
    Object.assign(this, { connect, makeClient: client, onState, onEvent, now, schedule, cancel });
    this.s = 'off'; this.client = null; this.conn = null;
    this.tries = 0; this.since = 0; this.timer = null; this.turn = 0; this.been = false;
  }

  start() { this.s = 'joining'; this.been = false; this.tries = 0; this.since = this.now(); this.emit(); this.attempt(); }

  emit(why = null) { this.onState({ s: this.s, client: this.client, tries: this.tries, why }); }

  async attempt() {
    this.cancel(this.timer); this.timer = null;
    const turn = ++this.turn;   // 늦게 온 앞 시도의 결과는 버린다
    this.tries++;
    let conn;
    try { conn = await this.connect(); }
    catch (e) { if (turn === this.turn) this.lost(turn); return; }
    if (turn !== this.turn || this.s === 'off') { conn.close(); return; }
    this.conn = conn;
    this.openedAt = this.now();
    let bye = null;
    this.makeClient(conn, (e, x) => {
      if (turn !== this.turn) return;
      if (e === 'bye' || e === 'full') { bye = e === 'full' ? 'full' : x; this.stop(bye); }
      else if (e === 'closed') { if (!bye) this.lost(turn); }
      else if (e === 'welcome') { this.client = x; this.s = 'on'; this.been = true; this.tries = 0; this.emit(); }
      else this.onEvent(e, x);
    });
  }

  // 끊김: 조금씩 늘려 가며 다시
  lost(turn) {
    if (turn !== this.turn || this.s === 'off') return;
    this.turn++;
    this.drop();
    if (this.s === 'on') { this.s = 'again'; this.since = this.now(); this.tries = 0; }
    if (!this.been && this.tries >= FIRST_TRIES) { this.stop('noserver'); return; }
    if (this.now() - this.since > GIVE_UP_MS) { this.stop('lost'); return; }
    this.emit();
    this.timer = this.schedule(() => this.attempt(), RETRY_MS[Math.min(this.tries, RETRY_MS.length - 1)]);
  }

  // 기다리지 말고 지금 (버튼 · 인터넷이 돌아옴 · 탭으로 돌아옴)
  retryNow() { if (this.s === 'again' && this.timer) this.attempt(); }

  // 매 프레임: 연결은 열려 있는데 소식이 없는 경우. awake: 화면이 다시 켜진 시각 (뒤로 간 탭은 늦게 받는다)
  watch(awake = 0) {
    if (!this.conn || this.s === 'off') return;
    const heard = Math.max(this.openedAt, this.s === 'on' ? this.client.lastSnap : 0, awake);
    if (this.now() - heard > SILENT_MS) this.lost(this.turn);
  }

  drop() { const c = this.conn; this.conn = null; if (c) { try { c.close(); } catch (e) { /* 이미 닫힘 */ } } }

  // 스스로 나가기 · 서버가 이유를 말하고 내보냄: 다시 붙지 않는다
  stop(why = 'left') {
    if (this.s === 'off') return;
    this.turn++;
    this.cancel(this.timer); this.timer = null;
    this.s = 'off';
    this.drop();
    this.client = null;
    this.emit(why);
  }
}

export const WHY = {
  left: '', lost: '연결이 끊겼어요. 다시 들어오면 하던 데서 이어져요',
  noserver: '서버에 연결하지 못했어요. 인터넷을 확인하고 잠시 뒤 다시 해 보세요',
  replaced: '다른 곳에서 같은 캐릭터로 들어와서 여기는 나왔어요',
  idle: '10분 동안 가만히 있어서 쉬러 나왔어요. 다시 들어오면 이어져요',
  full: '지금은 세계가 꽉 찼어요. 조금 뒤에 다시 와 주세요',
  quota: '오늘 서버가 쓸 수 있는 만큼을 다 썼어요. 아침 9시에 다시 열려요',
  name: '이미 다른 사람이 쓰는 이름이에요. 다른 이름을 골라 주세요',
  badname: '그 이름은 쓸 수 없어요. 다른 이름을 골라 주세요',
  save: '서버가 저장을 못 하고 있어서 잠깐 닫았어요. 조금 뒤에 다시 와 주세요',
  old: '새 버전이 나왔어요. 새로 고침하면 돼요',
};
