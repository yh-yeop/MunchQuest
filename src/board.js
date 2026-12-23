// 소식판 글: 서버가 준 것(board · news · me.day)을 사람 말로. 화면(DOM)은 모른다
import { BOSS, BOWL } from './data.js';
import { iga, eul, eun } from './josa.js';

export function ago(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}시간 전` : `${Math.floor(h / 24)}일 전`;
}
const people = (names) => (names.length > 3 ? `${names.slice(0, 2).join(', ')} 외 ${names.length - 2}명이` : names.length ? iga(names.join(', ')) : '누군가');
const part = (i) => BOSS.parts[i];

export function mineLine(e) {
  if (e.broke.length) return `${iga(e.name)} 네 그릇을 먹고 대왕버섯의 ${eul(part(e.broke.at(-1)))} 부쉈어요!`;
  if (e.saved) return `네 그릇이 ${eul(e.name)} 쓰러질 뻔한 데서 살렸어요!`;
  return `${iga(e.name)} 네 그릇을 먹었어요`;
}
export function logLine(e) {
  if (e.k === 'part') return e.i === 2 ? `${people(e.names)} ${e.n}번째 대왕버섯을 쓰러뜨렸어요` : `${people(e.names)} 대왕버섯의 ${eul(part(e.i))} 부쉈어요`;
  if (e.k === 'left') return `${iga(e.name)} 냄비에 한 그릇 두고 갔어요`;
  return '';
}
export function bossLine(b) {
  const pct = Math.max(1, Math.round(b.hp / BOSS.hp * 100)), last = b.by.at(-1);
  const now = `${b.n}번째 대왕버섯 · ${part(b.part)} ${pct}% 남음`;
  return last?.length ? `${now} (${eun(part(b.part - 1))} ${people(last)} 부쉈어요)` : now;
}
// { title, lines: [{ text, when, hot }], boss, tip }
export function boardText(b, first = false) {
  if (first) {
    return { title: '냠냠 세계에 온 걸 환영해요', boss: bossLine(b.boss), tip: '', lines: [
      { text: '냄비에서 한 그릇 먹어요. 쓰러질 순간에 한 번 살려 줘요' },
      { text: `동쪽 버섯 언덕 끝의 대왕버섯에게 도전해요. 하루 ${BOSS.tries}번, 깎은 만큼 다음 사람에게 남아요` },
      { text: `사냥해서 모은 재료 ${BOWL.cost}개로 다음 사람 몫을 한 그릇 둬요` }] };
  }
  const lines = [...b.mine.map((e) => ({ text: mineLine(e), when: ago(b.now - e.at), hot: true })), ...b.log.slice().reverse().map((e) => ({ text: logLine(e), when: ago(b.now - e.at) }))];
  return { title: '네가 없는 동안', boss: bossLine(b.boss), lines: lines.length ? lines : [{ text: '아직 조용했어요. 오늘 첫 소식은 네가 만들 차례예요' }], tip: b.more ? `그 밖에 ${b.more}가지 일이 더 있었어요` : '' };
}
export function newsLine(e) { return e.k === 'part' ? `${people(e.names)} ${e.i === 2 ? '대왕버섯을 쓰러뜨렸어요!' : `대왕버섯의 ${eul(part(e.i))} 부쉈어요!`}` : logLine(e); }
// 화면 오른쪽 위 "오늘" 세 줄: [글, 했는지]
export function todoList(d) {
  if (!d) return [];
  return [['한 그릇 먹기', !!d.eat], [d.done || !d.tries && !d.fight ? '대왕버섯' : `대왕버섯 (${d.tries}번 남음)`, !!d.done || (!d.tries && !d.fight)], ['한 그릇 두기', !!d.left]];
}
export const potWhy = (d, bag) => {   // 냄비 단추 두 개: 글 · 눌러도 되는지
  const have = Object.values(bag || {}).reduce((s, n) => s + n, 0);
  return {
    eat: d.bowl ? { text: `${d.bowl}의 그릇을 들고 있어요`, ok: false } : d.eat ? { text: '오늘은 먹었어요', ok: false } : { text: `${d.pot}의 그릇 먹기`, ok: true },
    leave: d.left ? { text: '오늘은 두었어요', ok: false } : have < BOWL.cost ? { text: `한 그릇 두기 (재료 ${have}/${BOWL.cost})`, ok: false } : { text: `한 그릇 두기 (재료 ${BOWL.cost}개)`, ok: true },
  };
};
