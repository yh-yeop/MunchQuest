// 화면 · 입력 · 세션(한 세계 / 방장 / 참가 / 혼자 연습). 넷코드는 server.js · client.js.
import { Server, TICK_HZ } from './server.js';
import { Client } from './client.js';
import { DT } from './sim.js';
import { getMap } from './map.js';
import { createRenderer, VW, VH } from './render.js';
import { unlock, sound, eventSound, falloff } from './sfx.js';
import { Bot } from './bot.js';
import { localPair } from './net/local.js';
import { withLatency } from './net/latency.js';
import { listenTabs, connectTabs } from './net/tabs.js';
import { listenPeer, connectPeer } from './net/peer.js';
import { connectWS } from './net/ws.js';
import { Online, WHY } from './net/online.js';
import { createWho } from './who.js';
import { boardText, newsLine, potWhy } from './board.js';
import { BOWL } from './data.js';
import { SERVER_URL } from './config.js';
import { $, store } from './dom.js';
import { spriteCount } from './sprites.js';
import { createSettings } from './settings.js';
import { createInput } from './input.js';

const NAME_KEY = 'munch:name', SOUND_KEY = 'munch:sound';
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // 헷갈리는 0 · 1 은 뺀다
const newCode = () => Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
const roomLabel = (room) => `방 ${room}`;
const LAG_PRESETS = [0, 50, 150, 300];
const params = new URLSearchParams(location.search);
// 시험용 서버 주소는 ws:// · wss:// 만 받는다
const serverFromUrl = /^wss?:\/\/[\w.:-]+\/?$/.test(params.get('server') || '') ? params.get('server') : '';
const serverUrl = serverFromUrl || SERVER_URL;

const renderer = createRenderer($('cv'));
renderer.setMap(getMap('town'));
let session = null;   // { kind, client, server?, bots, closers, room }
let entering = null;  // 들어가는 중인 연결 (Esc · 다른 버튼이면 그만둠)
let joining = 0;      // 연결을 기다리는 동안 버튼을 또 누르면 앞의 시도는 버린다 (안 그러면 유령 접속이 남음)
let fakeLag = 0;
let debug = false;
sound.on = store.get(SOUND_KEY) !== '0';
const who = createWho();
const settings = createSettings(renderer, serverUrl ? { who, playing: () => !!session } : {});

// ---------- 화면 크기: 정수 배율 ----------
function fit() {
  const cs = getComputedStyle(document.body);   // 노치 피하는 여백(safe-area)은 빼고
  const w = innerWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), h = innerHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const k = Math.min(w / VW, h / VH);
  const scale = k >= 2 ? Math.floor(k) : k;   // 2배 이상은 정수 배율, 그보다 작은 화면(폰)은 꽉 차게
  const st = $('screen').style;
  st.width = `${VW * scale}px`;
  st.height = `${VH * scale}px`;
  document.documentElement.style.setProperty('--k', String(Math.max(1, scale)));
}
addEventListener('resize', fit);
fit();

// ---------- 서버 틱: 탭이 뒤로 가도 덜 느려지게 워커 타이머로 ----------
function startTicker(fn, hz) {
  try {
    const src = `setInterval(() => postMessage(0), ${1000 / hz});`;
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    w.onmessage = fn;
    return () => w.terminate();
  } catch (e) {
    const id = setInterval(fn, 1000 / hz);
    return () => clearInterval(id);
  }
}

// ---------- 세션 ----------
const clientEvents = (e, x) => {
  if (e === 'closed') leave('연결이 끊겼어요');
  else if (e === 'full') leave('방이 꽉 찼어요');
  else if (e === 'bye') leave('방에서 나왔어요');
  else worldEvents(e, x);
};
// 한 세계에서만 오는 것들 (혼자 연습에도 있다): 소식판 · 남이 한 일
function worldEvents(e, x) {
  if (e === 'roster') updateHud();
  else if (e === 'stats') updatePot();
  else if (e === 'news') renderer.event({ k: 'news', text: newsLine(x) });
  else if (e === 'board') { boardData = x; const news = x.mine.length || x.log.length; if (!shownBoard && (news || x.first)) showBoard(true); shownBoard = true; }
}
let boardData = null, shownBoard = false;
function showBoard(on) {
  if (on && !boardData) return;
  $('board').hidden = !on;
  if (!on) return;
  const t = boardText(boardData, boardData.first);
  $('boardTitle').textContent = t.title;
  $('boardList').textContent = '';
  for (const l of t.lines) {
    const li = document.createElement('li');
    if (l.hot) li.className = 'hot';
    for (const s of [l.text, l.when]) if (s) { const x = document.createElement('span'); x.textContent = s; li.append(x); }
    $('boardList').append(li);
  }
  $('boardTip').textContent = t.tip;
  $('boardBoss').textContent = t.boss;
}
// 냄비 곁이면 단추 둘 (매 프레임 부르니 바뀔 때만 고친다)
let potSig = '';
function updatePot() {
  const c = session?.client, o = c?.map.pot, d = c?.stats.day;
  const near = !!(o && d && c.me && !c.me.down && Math.hypot(c.me.x - o.x, c.me.y - o.y) <= BOWL.near);
  const w = near ? potWhy(d, c.stats.bag) : null, sig = near ? JSON.stringify(w) : '';
  if (sig === potSig) return;
  potSig = sig;
  $('potBox').hidden = !near;
  if (!near) return;
  for (const [id, x] of [['potEat', w.eat], ['potLeave', w.leave]]) { $(id).textContent = x.text; $(id).disabled = !x.ok; }
}
// 냄비 · 도전에서 나온 일을 말로
function sayFor(e) {
  switch (e.k) {
    case 'ate': return { k: 'big', text: `${e.a}의 그릇을 먹었다!`, sub: '쓰러질 순간에 한 번 살려 줘요' };
    case 'left': return { k: 'big', text: '한 그릇 두었다!', sub: '다음에 온 사람이 네 이름을 볼 거예요' };
    case 'fight': return { k: 'say', text: `도전 시작! ${e.a}초` };
    case 'end': return { k: 'big', text: `이번 도전 끝 · 피해 ${e.a}`, sub: e.b ? `오늘 ${e.b}번 더 할 수 있어요` : '깎은 만큼 다음 사람에게 남아요' };
    case 'prize': return { k: 'say', text: `코인 ${e.a} · 버섯 갓 ${e.b}` };
    case 'tired': return { k: 'say', text: e.a === 'done' ? '오늘 몫은 끝났어요' : e.a === 'tries' ? '오늘 도전은 다 했어요. 새벽 5시에 다시' : '잠깐 숨 고르는 중이에요' };
    default: return null;
  }
}

function hostSession(kind, room) {
  if (session) return;
  entering?.stop();
  joining++;
  const server = new Server({ now: () => performance.now(), idleKick: 0 });
  const closers = [startTicker(() => server.update(), TICK_HZ)];
  const [a, b] = localPair();
  a.who = 'me';   // 방장 자신은 냄비 · 대왕버섯까지 다 된다
  server.connect(a);
  const client = new Client(withLatency(b, () => fakeLag), { name: myName(), onEvent: clientEvents });
  session = { kind, room, server, client, bots: [], closers, net: '' };
  if (kind === 'host') {
    const tabs = listenTabs(room, (c) => server.connect(c));
    closers.push(() => tabs.close());
    session.net = '탭 연결 준비 · 인터넷 연결 여는 중…';
    listenPeer(room, (c) => server.connect(c)).then((p) => {
      if (session && session.server === server) { closers.push(() => p.close()); session.net = '인터넷 · 탭 연결 열림'; updateHud(); }
      else p.close();
    }).catch((e) => {
      if (session && session.server === server) { session.net = `인터넷 연결 실패 (${e.type || e.message}) — 같은 브라우저 탭끼리만`; updateHud(); }
    });
  } else {
    for (let i = 1; i <= 3; i++) session.bots.push(new Bot(server, 150, i));
    fakeLag = 150;
    session.net = '혼자 연습 · 봇 3명 (지연 150ms)';
  }
  startPlay();
}

// 한 세계로. 끊기면 저절로 다시 붙고(online.js), 하던 데서 이어진다
function enterWorld() {
  if (session) return;
  joining++;
  showMsg('세계로 들어가는 중…');
  $('btnWorld').disabled = true;
  const link = new Online({
    connect: () => connectWS(serverUrl),
    client: (conn, onEvent) => new Client(withLatency(conn, () => fakeLag), { name: myName(), key: who.key, onEvent }),
    onEvent: (e, x) => worldEvents(e, x),
    onState: ({ s, client, tries, why }) => {
      $('btnWorld').disabled = s === 'joining';
      if (s === 'on') {
        const fresh = !session;
        session = { kind: 'online', room: '', client, link, bots: [], closers: [() => link.stop()], net: '' };
        if (fresh) { $('name').value = client.name; if (!who.shared) store.set(NAME_KEY, client.name); startPlay(); } else updateHud();
      }
      $('again').hidden = s !== 'again';
      if (s === 'again') $('againMsg').textContent = tries > 1 ? `다시 잇는 중… (${tries}번째)` : '연결이 끊겨서 다시 잇는 중…';
      if (s === 'off') { if (session) leave(WHY[why] ?? ''); else showMsg(WHY[why] ?? ''); }
    },
  });
  entering = link;
  link.start();
}

async function joinSession(room) {
  if (session) return;
  const ticket = ++joining;
  const stale = () => ticket !== joining || session;
  showMsg(`${roomLabel(room)} 찾는 중…`);
  let conn = null, net = '';
  try { conn = await connectTabs(room); net = '같은 브라우저 탭으로 연결'; }
  catch (e) {
    if (stale()) return;
    try { conn = await connectPeer(room); net = '인터넷(WebRTC)으로 연결'; }
    catch (e2) { if (!stale()) showMsg(`방을 못 찾았어요 (${e2.type || e2.message}). 코드를 확인하거나, 방장이 같은 네트워크 제한에 걸리지 않았는지 봐 주세요.`); return; }
  }
  if (stale()) { conn.close(); return; }
  const client = new Client(withLatency(conn, () => fakeLag), { name: myName(), onEvent: clientEvents });
  session = { kind: 'join', room, client, bots: [], closers: [() => conn.close()], net };
  startPlay();
}

function startPlay() {
  $('title').hidden = true;
  potSig = '?';
  $('hud').hidden = false;
  showMsg('');
  const q = linkParams(session.room);
  history.replaceState(null, '', location.pathname + (q && `?${q}`));
  for (const id of ['keys', 'net']) $(id).classList.remove('fade');
  clearTimeout(startPlay.t);
  startPlay.t = setTimeout(() => { for (const id of ['keys', 'net']) $(id).classList.add('fade'); }, 15000);
  updateHud();
}
// 초대 링크: 방이면 방 코드 (+ 시험용 서버를 주소로 받았으면 그것도). 한 세계는 주소 그대로
function linkParams(room) {
  const p = new URLSearchParams(room ? { room } : {});
  if (serverFromUrl) p.set('server', serverFromUrl);
  return p.toString();
}

function leave(reason) {
  if (!session) return;
  const s = session;
  session = null;
  showBoard(false); boardData = null; shownBoard = false;
  $('potBox').hidden = true;
  for (const c of s.closers) { try { c(); } catch (e) { /* 정리 중 오류 무시 */ } }
  $('hud').hidden = true;
  $('stick').hidden = true;
  $('again').hidden = true;
  $('title').hidden = false;
  const q = linkParams('');
  history.replaceState(null, '', location.pathname + (q && `?${q}`));
  showMsg(reason || '');
  fakeLag = 0;
  renderer.setMap(getMap('town'));
}

// ---------- 입력 ----------
const input = createInput({
  keys: settings.keys,
  playing: () => !!session,
  before: (e) => settings.capture(e),
  onKey: (e) => {
    if (e.code === 'F3' || e.code === 'Backquote') { e.preventDefault(); debug = !debug; updateHud(); }
    const n = { Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3 }[e.code];
    if (n !== undefined && debug) { fakeLag = LAG_PRESETS[n]; updateHud(); }
    if (e.code === 'KeyP' && debug) { session.client.predict = !session.client.predict; updateHud(); }
    if (e.code === 'KeyI' && debug) { session.client.interp = !session.client.interp; updateHud(); }
    if (e.code === 'KeyB' && debug && session.server) { session.bots.push(new Bot(session.server, 150, session.bots.length + 1)); }
    if (e.code === 'KeyM') { sound.on = !sound.on; store.set(SOUND_KEY, sound.on ? '1' : '0'); updateHud(); }
    if (e.code === 'Digit1' && !debug) $('potBox').hidden || $('potEat').click();
    if (e.code === 'Digit2' && !debug) $('potBox').hidden || $('potLeave').click();
    if (e.code === 'KeyB' && !debug) showBoard($('board').hidden);
    if (e.code === 'Escape') { if ($('board').hidden) leave(''); else showBoard(false); }
  },
});

// ---------- 화면 글자 ----------
function myName() { return ($('name').value || '').trim().slice(0, 12) || '손님'; }
function showMsg(t) { $('msg').textContent = t; $('msg').hidden = !t; }
function updateHud() {
  if (!session) return;
  const c = session.client;
  $('room').textContent = session.kind === 'online' ? '냠냠 세계' : session.room ? roomLabel(session.room) : '혼자 연습';
  const here = [...c.roster.values()].filter((p) => p.map === c.mapId).length;
  $('people').textContent = `여기 ${here}명 · 전체 ${c.roster.size}명`;
  $('copy').hidden = session.kind === 'solo';
  $('net').textContent = session.net;
  $('dbg').hidden = !debug;
  $('snd').textContent = sound.on ? '소리 켬' : '소리 끔';
}
function updateDebug() {
  if (!session || !debug) return;
  const c = session.client;
  $('dbg').textContent = [
    `왕복 ${Math.round(c.rtt)}ms · 가짜 지연 ${fakeLag} (1~4)`,
    `예측 ${c.predict ? '켬' : '끔'} (P) · 보간 ${c.interp ? '켬' : '끔'} (I)`,
    `스냅샷 ${Math.round(c.snapGap)}ms · 보간 ${Math.round(c.interpDelay)}ms`,
    `되맞춤 ${c.corrections} · 대기 입력 ${c.pending.length}`,
    `맵 ${c.mapId} · 몬스터 ${c.mobs.size} · 사람 ${c.others.size + 1}`,
    `프레임 ${cost.frame.toFixed(2)}ms (그리기 ${cost.draw.toFixed(2)})`,
    `스프라이트 캐시 ${spriteCount()}`,
    session.server ? `서버 틱 ${session.server.tick} · 봇 (B)` : '',
  ].filter(Boolean).join('\n');
}

// 사건이 난 곳이 나에게서 얼마나 가까운지 (소리 크기). 자리를 모르는 사건 · 내 사건은 1
function nearness(c, view, e) {
  if (e.mine || !c.me) return 1;
  let x = e.x, y = e.y;
  if (e.who && x === undefined) { const p = view.players.find((q) => q.id === e.who); if (p) { x = p.x; y = p.y; } }
  return x === undefined ? 1 : falloff(x - c.me.x, y - c.me.y);
}

// ---------- 루프 ----------
let last = performance.now(), acc = 0, dbgT = 0, flushT = 0;
const cost = { frame: 0, draw: 0 };   // 프레임 하나에 든 시간(ms, 지수 평균) — 디버그 패널
// 뒤로 간 탭은 타이머가 1초~1분에 한 번만 돌아 (가짜 지연) 스냅샷이 늦게 들어온다 — 돌아온 직후엔 끊김으로 보지 않는다
let wokeAt = 0;
addEventListener('visibilitychange', () => { if (!document.hidden) { wokeAt = performance.now(); session?.link?.retryNow(); } });
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (session) {
    const t0 = performance.now();
    const c = session.client;
    const cut = session.link && session.link.s !== 'on';   // 다시 잇는 중: 화면은 그대로 두고 입력만 쉰다
    acc += dt;
    while (acc >= DT && cut) acc -= DT;
    while (acc >= DT) {
      acc -= DT;
      c.input(...input.read());
      for (const b of session.bots) b.step();
    }
    // 입력은 묶어 보낸다 (예측은 그대로라 손맛은 같다). 한 세계는 10Hz — 무료 요청 한도를 아낀다. 쉬다가 처음 누른 것은 바로 간다
    flushT += dt;
    if (flushT >= (session.kind === 'online' ? 0.1 : 0.05) && (c.outbox.length || session.bots.length)) {
      flushT = 0;
      c.flush();
      for (const b of session.bots) b.client.flush();
    }
    if (session.link) session.link.watch(wokeAt);
    if (!session) { /* 방금 나왔음 */ }
    else if (!session.link && c.lastSnap && performance.now() - Math.max(c.lastSnap, wokeAt) > 5000) leave('서버와 연결이 끊겼어요');
    else {
      const view = c.view(dt);
      updatePot();
      for (const e of c.drain()) {
        if (e.k === 'map') { renderer.setMap(c.map); updateHud(); }
        renderer.event(sayFor(e) || e);
        if (e.k === 'part') c.askBoard();   // 소식판도 새로 받아 둔다
        eventSound(e, nearness(c, view, e));
      }
      const t1 = performance.now();
      renderer.draw(view, { auth: c.auth, debug, roster: c.roster, stats: c.stats, time: now / 1000, dt, meIdNow: c.id, fightLeft: Math.max(0, (c.fightEnd - performance.now()) / 1000) });
      const t2 = performance.now();
      cost.draw = cost.draw * 0.95 + (t2 - t1) * 0.05;
      cost.frame = cost.frame * 0.95 + (t2 - t0) * 0.05;
      dbgT += dt;
      if (dbgT > 0.25) { dbgT = 0; updateDebug(); }
    }
  }
  requestAnimationFrame(frame);
}

// 왕복 시간 재기 겸 살아 있다는 신호. 그리기 루프 밖에서 보낸다 — 뒤로 간 탭은 그리기가 멈추는데,
// 같은 브라우저 탭 연결의 방장은 6초 동안 말이 없으면 끊는다
let pings = 0;
setInterval(() => {
  if (!session) return;
  if (session.kind === 'online' && (pings++ % 5 || session.link.s !== 'on')) return;   // 서버 연결은 5초에 한 번이면 된다
  session.client.ping();
  for (const b of session.bots) b.client.ping();
}, 1000);

// ---------- 시작 화면 ----------
$('name').value = store.get(NAME_KEY) || '';
$('name').addEventListener('change', () => { if (!who.shared) store.set(NAME_KEY, myName()); });
addEventListener('online', () => session?.link?.retryNow());
if (params.get('room')) $('code').value = params.get('room').toUpperCase().slice(0, 4);
// 서버가 있으면 버튼 하나로 한 세계에, 없으면 방장 브라우저 방식(방 코드)
$('mode').textContent = serverUrl ? '모두 한 세계에서 만나요. 언제 와도 하던 데서 이어져요' : '서버 없음 · 방장 브라우저가 서버 (학교망에선 막힐 수 있음)';
$('sub').hidden = !!serverUrl;
$('btnWorld').hidden = $('sharedRow').hidden = !serverUrl;
$('btnHost').hidden = $('joinForm').hidden = !!serverUrl;
$('btnWorld').addEventListener('click', () => { unlock(); if (!who.shared) store.set(NAME_KEY, myName()); enterWorld(); });
$('shared').checked = who.shared;
$('shared').addEventListener('change', () => {
  who.setShared($('shared').checked);
  if (who.shared) store.set(NAME_KEY, '');
  showMsg(who.shared ? '탭을 닫으면 이 기기에서 지워져요. 설정에서 이어하기 코드를 적어 두세요' : '');
});
$('name').addEventListener('keydown', (e) => { if (e.key === 'Enter' && serverUrl) $('btnWorld').click(); });
$('btnHost').addEventListener('click', () => {
  unlock();
  store.set(NAME_KEY, myName());
  hostSession('host', newCode());
});
$('btnNews').addEventListener('click', () => { showBoard($('board').hidden); });
$('boardClose').addEventListener('click', () => showBoard(false));
$('potEat').addEventListener('click', () => session?.client.pot('eat'));
$('potLeave').addEventListener('click', () => session?.client.pot('leave'));
$('againNow').addEventListener('click', () => session?.link?.retryNow());
$('againLeave').addEventListener('click', () => leave(''));
$('btnSolo').addEventListener('click', () => { unlock(); store.set(NAME_KEY, myName()); hostSession('solo', ''); });
$('joinForm').addEventListener('submit', (e) => {
  e.preventDefault();
  unlock();
  const code = $('code').value.trim().toUpperCase();
  if (code.length !== 4) { showMsg('방 코드는 4글자예요'); return; }
  store.set(NAME_KEY, myName());
  joinSession(code);
});
$('copy').addEventListener('click', async () => {
  const q = linkParams(session.room);
  const url = `${location.origin}${location.pathname}${q && `?${q}`}`;
  try { await navigator.clipboard.writeText(url); $('copy').textContent = '복사됨'; }
  catch (e) { prompt('이 주소를 친구에게 보내세요', url); }
  setTimeout(() => { $('copy').textContent = '초대 링크 복사'; }, 1500);
});
$('snd').addEventListener('click', () => { unlock(); sound.on = !sound.on; store.set(SOUND_KEY, sound.on ? '1' : '0'); updateHud(); });
$('btnLeave').addEventListener('click', () => leave(''));
if (params.get('room')) $('code').focus(); else if (!serverUrl || !who.known || !$('name').value) $('name').focus(); else $('btnWorld').focus();

document.fonts.load('12px Galmuri11').catch(() => {}).finally(() => requestAnimationFrame(frame));

// 디버그 · 자동 테스트용
window.__munch = { cost, spriteCount, get session() { return session; }, hostSession, joinSession, enterWorld, who, leave, set lag(v) { fakeLag = v; } };
