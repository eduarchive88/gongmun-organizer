import { kvGet, kvSet, kvClear, allowed, ask, loadList, saveList } from './store.js';
import { onlyMine, cleanUrl } from './parser.js';
import { organize, listSource, writeSummary, schoolOf, TYPES } from './organize.js';

const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => iso(new Date());
const utc = s => Date.parse(s + 'T00:00:00Z');
const daysTo = s => Math.round((utc(s) - utc(today())) / 864e5);
const wd = s => '일월화수목금토'[new Date(utc(s)).getUTCDay()];
const nice = s => (s ? `${+s.slice(0, 4) === new Date().getFullYear() ? '' : s.slice(0, 4) + '. '}${+s.slice(5, 7)}. ${+s.slice(8)}.(${wd(s)})` : '');
const supported = 'showDirectoryPicker' in window;

const S = { src: null, dest: null, data: { docs: [], removed: [] }, ready: false, srcReady: false, tab: 'todo', q: '', showDone: false, showOld: false,
  month: today().slice(0, 7), day: '', others: [], set: { started: false, keepNumber: false, opener: false, name: '', school: '', newSchool: false }, docId: null, edit: null, opened: false };

/* ---------- 상태 ---------- */
const say = (msg, bad) => { const p = $('#status'); p.textContent = msg; p.className = bad ? 'bad' : ''; };
const fail = e => { if (e?.name !== 'AbortError') { console.error(e); say(e?.message || '문제가 생겼습니다.', true); } };
// 여러 탭에서 동시에 목록을 고치지 않도록 한 번에 하나씩
const locked = fn => navigator.locks.request('gongmun-list', fn);

// 같은 github.io 주소의 다른 앱과 섞이지 않게 localStorage 대신 전용 저장소를 쓴다
const saveSet = async part => { Object.assign(S.set, part); await kvSet('settings', S.set); };

async function connect() {
  S.ready = await allowed(S.dest, 'readwrite');
  S.srcReady = await allowed(S.src, 'read');
  if (S.ready) S.data = await loadList(S.dest);
  else if (S.dest) S.data = (await kvGet('cache')) || S.data;
  await watch();
}

let busy = false;
async function run(getEntries, include) {
  if (busy) return;
  if (!S.ready) { say('먼저 저장할 폴더를 연결하세요.', true); return; }
  busy = true; $('#scan').disabled = true; say('공문을 동기화하는 중입니다.');
  try {
    await locked(async () => {
      const entries = await getEntries();
      S.data = await loadList(S.dest);
      const { school, newSchool } = S.set;
      const r = await organize(S.dest, S.data, entries, { keepNumber: S.set.keepNumber, school, newSchool, include, today: today(),
        onProgress: (i, n) => say(`공문 정리 중 ${i}/${n}`) });
      if (newSchool && S.set.school === school) await saveSet({ newSchool: false });
      S.others = include ? S.others.filter(n => !include.has(n)) : r.others;
      const t = new Date();
      const ok = r.files ? `새 공문 ${r.added}건, 파일 ${r.files}개를 정리했습니다.` : r.reread ? `공문 ${r.reread}건의 할 일과 링크를 새로 읽었습니다.` : '새로 정리할 공문이 없습니다.', tail = include ? '' : ' 새 공문은 자동으로 동기화됩니다.';
      say(r.failed.length ? `${ok} 처리하지 못한 파일 ${r.failed.length}개: ${r.failed.slice(0, 3).join(', ')}` : `${ok} (${pad(t.getHours())}:${pad(t.getMinutes())} 확인)${tail}`, r.failed.length > 0);
    });
  } catch (e) { fail(e); } finally { busy = false; render(); }
}
// 가져올 폴더에 파일이 생기면 윈도우가 알려 준다. 폴더를 되풀이해 읽지 않아 느려지지 않는다
let watcher = null, watched = null, waiting = false, bell = 0;
async function watch() {
  const src = S.srcReady ? S.src : null;
  if (watcher && watched === src) return;
  watcher?.disconnect(); watcher = null; watched = src;
  if (!src || !('FileSystemObserver' in self)) return;
  try {
    const w = new FileSystemObserver(records => {
      if (records.some(r => r.type === 'errored')) { w.disconnect(); if (watcher === w) watcher = null; }
      clearTimeout(bell); bell = setTimeout(auto, 800);
    });
    await w.observe(src, { recursive: true });
    watcher = w;
  } catch (e) { console.info('폴더 알림을 쓸 수 없어 1분마다 확인합니다', e); }
}

let seen = new Set(); // 지난번 확인 때 있던 파일 이름
const scan = () => run(async () => { const l = await listSource(S.src, S.dest); seen = new Set(l.map(e => e.name)); return l; });

async function change(docId, fn) {
  if (!S.ready) { say('폴더를 다시 연결해야 고칠 수 있습니다.', true); return; }
  await locked(async () => {
    S.data = await loadList(S.dest);
    const d = S.data.docs.find(x => x.id === docId);
    if (!d) return;
    fn(d);
    await saveList(S.dest, S.data);
    if (S.data.docs.includes(d)) await writeSummary(S.dest, d);
  });
  render();
}

/* ---------- 화면 ---------- */
const due = i => i.end || i.date;
const isTodo = i => i.type !== 'event';
const itemsOf = d => onlyMine(d.items, S.set.name);
const allItems = () => S.data.docs.flatMap(d => itemsOf(d).map(i => ({ ...i, doc: d })));
const dday = s => { const n = daysTo(s); return n === 0 ? '오늘' : n > 0 ? `D-${n}` : `${-n}일 지남`; };
const span = i => (i.date ? `${nice(i.date)}${i.end ? ' ~ ' + nice(i.end) : ''}${i.time ? ' ' + i.time : ''}` : '날짜 확인 필요');
// 출장은 전날(주말이면 금요일)까지 신청해야 하는 것으로 안내
function applyBy(s) { let t = utc(s) - 864e5; while ([0, 6].includes(new Date(t).getUTCDay())) t -= 864e5; return new Date(t).toISOString().slice(0, 10); }

// 주소를 그대로 보여 주어 어디로 가는지 알고 누르게 한다
const linkList = d => (d.links || []).map(l => ({ ...l, url: cleanUrl(l.url) })).filter((l, n, a) => l.url && a.findIndex(x => x.url === l.url) === n);
const linkHtml = (l, short) => `<a class="go" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" title="${esc(l.url)}"><b>${esc(l.label || '링크 열기')}</b><span>${esc(short ? new URL(l.url).hostname : l.url)}</span></a>`;
const linksOf = d => { const a = linkList(d); return a.length ? `<div class="links">${a.slice(0, 3).map(l => linkHtml(l, true)).join('')}${a.length > 3 ? `<small>외 ${a.length - 3}개는 공문을 눌러 보세요</small>` : ''}</div>` : ''; };

// 제출은 마감만, 나머지는 기간을 보여 준다
const when = i => (!i.date ? i.dateText || '날짜 확인 필요' : i.type === 'submit' ? `${i.end && daysTo(i.date) > 0 ? nice(i.date) + '부터 ' : ''}${nice(due(i))}${i.time ? ' ' + i.time : ''}까지` : span(i));
function line(i, mixed) {
  const late = isTodo(i) && !i.done && i.date && daysTo(due(i)) < 0;
  const hints = [i.type === 'trip' && i.date && !i.done && !late && `출장 신청은 ${nice(applyBy(i.date))}까지`, i.guess && '출장 표시는 없지만 참석 일정으로 보입니다. 공문을 확인하세요.', i.badDay && `공문에 적힌 날짜와 요일이 서로 다릅니다. ${i.other ? `첨부에는 ${nice(i.other)}로 적혀 있습니다.` : '공문을 확인하세요.'}`].filter(Boolean);
  const text = `<span class="name"><i class="tag ${esc(i.type)}">${TYPES[i.type]}</i>${esc(i.brief || i.title)}${i.place ? `<small>${esc(i.place)}</small>` : ''}${i.from ? '<small>첨부파일에서 찾은 날짜</small>' : ''}</span><span class="when">${esc(when(i))}${late && mixed === true ? ' <em>지남</em>' : ''}</span>`;
  return `<li class="line ${i.done ? 'done' : ''} ${isTodo(i) ? '' : 'ref'}">${isTodo(i) ? `<label class="check"><input type="checkbox" data-act="done" data-doc="${esc(i.doc.id)}" data-id="${esc(i.id)}" ${i.done ? 'checked' : ''} ${S.ready ? '' : 'disabled'}>${text}</label>` : `<div class="check"><span></span>${text}</div>`}${hints.map(h => `<p class="hint">${esc(h)}</p>`).join('')}</li>`;
}

// 신청 기한이 지났어도 출장이 남았으면 앞으로 할 일이다. 남은 일이 없으면 가장 최근에 지난 일로 자리를 정한다.
const urgent = items => { const l = items.filter(i => isTodo(i) && !i.done && i.date).sort(byDue); return l.find(i => daysTo(due(i)) >= 0) || l.at(-1); };

/** 공문 하나를 한 묶음으로: 남은 날, 제목, 할 일, 참고 일정, 링크 */
function card(d, items, mark, note = '') {
  const first = urgent(items), n = first && daysTo(due(first));
  const all = items.filter(isTodo), todo = all.length > 5 ? all.slice(0, 4) : all, rest = all.slice(todo.length), ref = items.filter(i => !isTodo(i)), many = ref.length > 3 && todo.length > 0;
  const row = i => line(i, n >= 0);
  const more = (name, list) => `<details><summary>${name} ${list.length}개</summary><ul class="lines-list">${list.map(row).join('')}</ul></details>`;
  return `<li class="item ${first ? (n < 0 ? 'late' : n <= 3 ? 'soon' : '') : ''}"><span class="dday">${mark || (first ? dday(due(first)) : '')}</span>
    <div><button class="what" data-act="doc" data-id="${esc(d.id)}"><b>${esc(d.title)}</b><span class="from">${esc([d.sender, d.received ? `접수 ${nice(d.received)}` : ''].filter(Boolean).join(' · '))}</span></button>
      ${note ? `<p class="hint">${esc(note)}</p>` : ''}
      ${items.length ? `<ul class="lines-list">${todo.map(row).join('')}${many ? '' : ref.map(row).join('')}</ul>` : ''}
      ${rest.length ? more('할 일 더 보기', rest) : ''}${many ? more('참고 일정', ref) : ''}
      ${linksOf(d)}</div></li>`;
}

// 달력 칸에는 앞의 [협조]나 연도를 빼고 무슨 일인지부터 보이게 적는다
const short = t => t.replace(/^(?:\s*(?:\[[^\]]*\]|\([^)]*\)|20\d\d\s*학년도|20\d\d\s*년도?|20\d\d(?=\s)|경기도교육청(?=\s)))+\s*/, '') || t;
// '당첨자 발표'처럼 이름만으로 모를 일에는 공문 제목을 덧붙인다
const named = i => { const t = short(i.title); return t.length < 26 && !i.doc.title.includes(t.slice(0, 6)) ? [t + i.note, short(i.doc.title)].join(' · ') : t + i.note; };
const RANK = { submit: 0, trip: 1, event: 2 };
// 그날 적을 일인지. 제출은 마감일에만, 일주일 넘는 일정은 시작하는 날과 끝나는 날에만 적는다
const isLong = i => i.type !== 'submit' && (utc(due(i)) - utc(i.date)) / 864e5 > 7;
const onDay = (i, s) => !!i.date && (i.type === 'submit' ? due(i) === s : isLong(i) ? s === i.date || s === due(i) : i.date <= s && s <= due(i));
function calendar() {
  const [y, m] = S.month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1)), n = new Date(Date.UTC(y, m, 0)).getUTCDate(), lead = first.getUTCDay();
  const items = allItems().filter(i => i.date);
  let cells = '';
  for (let k = 0; k < Math.ceil((lead + n) / 7) * 7; k++) {
    const s = new Date(Date.UTC(y, m - 1, 1 - lead + k)).toISOString().slice(0, 10), [, mm, d] = s.split('-').map(Number);
    const on = items.filter(i => onDay(i, s)).map(i => ({ ...i, note: isLong(i) ? (s === due(i) ? ' 끝' : ' 시작') : '' }))
      .sort((a, b) => !!a.done - !!b.done || RANK[a.type] - RANK[b.type] || (a.time || '').localeCompare(b.time || ''));
    const chip = i => `<button class="chip ${i.type} ${i.done ? 'done' : ''}" data-act="doc" data-id="${esc(i.doc.id)}" title="${esc(`${i.doc.title}\n${TYPES[i.type]}: ${i.brief || i.title} ${when(i)}`)}"><span><b>${TYPES[i.type]}${i.type === 'trip' && i.time && s === i.date ? ' ' + esc(i.time) : ''}</b> ${esc(named(i))}</span></button>`;
    cells += `<div class="day ${mm !== m ? 'out' : ''} ${s < today() ? 'past' : ''} ${s === today() ? 'today' : ''} ${s === S.day ? 'sel' : ''}" data-act="day" data-v="${s}"><div class="dayhead"><button class="date" data-act="day" data-v="${s}" aria-label="${mm}월 ${d}일 ${on.length ? `${on.length}건` : '일정 없음'}">${mm !== m ? `${mm}. ` : ''}${d}${s === today() ? '<span> 오늘</span>' : ''}</button><button class="plus" data-act="day" data-v="${s}" hidden></button></div>${on.map(chip).join('')}</div>`;
  }
  return `<section class="cal" aria-label="달력"><div class="cal-head"><button data-act="month" data-v="-1" aria-label="이전 달">‹</button><h2>${y}년 ${m}월</h2><button data-act="month" data-v="1" aria-label="다음 달">›</button></div>
    <div class="grid week">${[...'일월화수목금토'].map(x => `<span>${x}</span>`).join('')}</div><div class="grid days">${cells}</div></section>`;
}

/** 칸 높이에 들어가는 만큼만 보이고 나머지는 '몇 건 더'로 줄인다 */
const PANES = matchMedia('(min-width:1000px) and (min-height:540px)');
function fit() {
  for (const cell of document.querySelectorAll('.day')) {
    const chips = [...cell.querySelectorAll('.chip')], plus = cell.querySelector('.plus');
    cell.classList.remove('tight'); plus.hidden = true;
    chips.forEach((c, n) => { c.hidden = !PANES.matches && n >= 5; });
    const over = () => cell.scrollHeight > cell.clientHeight + 1;
    if (PANES.matches && over()) {
      cell.classList.add('tight');
      for (let n = chips.length - 1; n >= 0 && over(); n--) chips[n].hidden = true;
    }
    const hid = chips.filter(c => c.hidden).length;
    if (hid) { plus.hidden = false; plus.textContent = `${hid}건 더`; }
  }
}
addEventListener('resize', fit);
document.fonts?.ready.then(fit);

// 기한이 없어 할 일로 잡히지 않은 링크 공문
const linkOnly = d => !d.checked && d.status === 'ok' && !d.missing.length && linkList(d).length > 0 && !d.items.some(isTodo);

const byDue = (a, b) => (due(a) || '').localeCompare(due(b) || '') || (a.time || '').localeCompare(b.time || '');
const othersBox = () => (S.others.length ? `<details class="others"><summary>공문 이름 형식이 아니어서 넣지 않은 파일 ${S.others.length}개</summary><ul>${S.others.slice(0, 100).map(n => `<li>${esc(n)} <button data-act="include" data-v="${esc(n)}">공문으로 정리</button></li>`).join('')}</ul></details>` : '');
function todoView() {
  const sec = (name, list, note = '', count = list.length) => (list.length ? `<section><h2>${name} <small>${count}</small></h2>${note ? `<p class="note">${note}</p>` : ''}<ul>${list.join('')}</ul></section>` : '');
  const own = (d, keep) => itemsOf(d).filter(keep).map(i => ({ ...i, doc: d })).sort(byDue);
  const docs = S.data.docs;
  let left;
  const dayCards = s => docs.map(d => [d, own(d, i => onDay(i, s))]).filter(x => x[1].length).sort((a, b) => b[1].some(isTodo) - a[1].some(isTodo) || byDue(a[1][0], b[1][0]));
  if (S.day) {
    const on = dayCards(S.day);
    left = `<div class="dayname"><h2>${nice(S.day)} 할 일 <small>${on.length}</small></h2><button data-act="day" data-v="${S.day}">오늘로 돌아가기</button></div>` + (on.length ? `<ul class="oneday">${on.map(([d, l]) => card(d, l)).join('')}</ul>` : '<p class="empty">이날은 일정이 없습니다.</p>');
  } else {
    const why = d => (d.checked ? '' : d.status === 'unread' ? '본문을 읽지 못했습니다. 공문을 열어 직접 입력하세요.' : d.status === 'nobody' ? '본문 파일 없이 첨부만 있습니다.' : d.missing.length ? `${d.missing.join(', ')}을 찾지 못했습니다. 공문을 확인하세요.` : '');
    // 공문은 가장 급한 할 일을 기준으로 한 번만 나온다
    const late = [], now = [], week = [], later = [], undated = [], check = [], linked = [], events = [], old = [];
    const LATE = 3; // 지난 공문은 최근 것만 보이고 나머지는 접는다
    const rows = docs.map(d => {
      const list = own(d, i => !i.done && (isTodo(i) || (i.date && daysTo(due(i)) >= 0)));
      return { d, list, first: urgent(list) };
    }).sort((a, b) => byDue(a.first || a.list[0] || {}, b.first || b.list[0] || {}));
    const isToday = d => rows.some(x => x.d === d && x.first && due(x.first) === today());
    for (const [d, l] of dayCards(today())) if (!isToday(d)) now.push(card(d, l));
    for (const { d, list, first } of rows) {
      if (first && due(first) === today()) now.unshift(card(d, list, '', why(d)));
      else if (first) { const n = daysTo(due(first)); (n < 0 ? (why(d) || list.some(i => isTodo(i) && !i.date) ? late : old) : n <= 7 ? week : later).push(card(d, list, '', why(d))); }
      else if (list.some(isTodo)) undated.push(card(d, list, '확인', why(d)));
      else if (why(d)) check.push(card(d, list, '확인', why(d)));
      else if (linkOnly(d)) linked.push(card(d, list, '링크', /신청|모집|제출|조사|설문/.test(d.title) ? '기한은 찾지 못했습니다.' : ''));
      else if (list.length) events.push(card(d, list, '참고'));
    }
    old.reverse();
    const hidden = old.length > LATE + 1 ? old.length - LATE : 0;
    late.push(...(hidden && !S.showOld ? old.slice(0, LATE) : old));
    const nLate = late.length + (hidden && !S.showOld ? hidden : 0);
    const done = docs.map(d => [d, own(d, i => i.done)]).filter(x => x[1].length), nDone = done.reduce((n, x) => n + x[1].length, 0);
    left = (docs.length ? `<section><h2>오늘 할 일 <small>${nice(today())}</small></h2>${now.length ? `<ul class="oneday">${now.join('')}</ul>` : '<p class="empty">오늘은 할 일이 없습니다.</p>'}</section>` : '') +
      sec('7일 안에 할 일', week) + sec('기한이 지났습니다', late, '', nLate) + (hidden ? `<p class="filter more"><button data-act="toggle-old">${S.showOld ? '지난 공문 접기' : `지난 공문 ${hidden}건 더 보기`}</button></p>` : '') +
      sec('그다음 할 일', later) + sec('날짜 없는 할 일', undated) + sec('직접 확인할 공문', check) + sec('링크가 있는 공문', linked) + sec('참고 일정', events) +
      (nDone ? `<button data-act="toggle-done">${S.showDone ? '완료한 일 숨기기' : `완료한 일 ${nDone}건 보기`}</button>${S.showDone ? sec('완료', done.map(([d, l]) => card(d, l, '완료'))) : ''}` : '');
    if (!docs.length) left = `<section><h2>아직 정리한 공문이 없습니다</h2><p class="note">K-에듀파인에서 이렇게 내려받으면 여기에 정리됩니다.</p>${guideBox()}</section>`;
  }
  return docs.length ? `<div class="board"><div id="list" tabindex="-1">${left}${othersBox()}</div>${calendar()}</div>` : left + othersBox();
}

const docRows = () => {
  const q = S.q.trim().toLowerCase();
  const list = S.data.docs.filter(d => !q || [d.title, d.sender, d.docNo, d.recvNo, d.text, ...(d.links || []).map(l => l.url), ...d.files.map(f => f.name)].join(' ').toLowerCase().includes(q))
    .sort((a, b) => (b.received || b.issued || b.addedAt).localeCompare(a.received || a.issued || a.addedAt));
  return list.map(d => `<tr><td data-l="제목"><button class="link strong" data-act="doc" data-id="${esc(d.id)}">${esc(d.title)}</button></td>
    <td data-l="보낸 곳">${esc(d.sender)}</td><td data-l="공문번호">${esc(d.docNo || '-')}<small>${esc(d.issued ? `시행 ${d.issued}` : '')}</small></td>
    <td data-l="접수번호">${esc(d.recvNo || '-')}<small>${esc(d.received ? `접수 ${d.received}` : '')}</small></td>
    <td data-l="폴더"><button class="link" data-act="open" data-id="${esc(d.id)}">폴더 열기</button></td></tr>`).join('') || '<tr><td colspan="5">찾는 공문이 없습니다.</td></tr>';
};
const docsView = () => `<div class="search"><label for="q">공문 찾기</label><input id="q" type="search" value="${esc(S.q)}" placeholder="제목, 문서번호, 보낸 곳, 본문 내용"></div>
  <div class="tablewrap"><table><thead><tr><th>제목</th><th>보낸 곳</th><th>공문번호·시행일</th><th>접수번호·접수일</th><th>폴더</th></tr></thead><tbody id="rows">${docRows()}</tbody></table></div>`;

const FOLDER = '<svg viewBox="0 0 24 20" aria-hidden="true"><path d="M1 3a2 2 0 0 1 2-2h6l2 3h10a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2z" fill="currentColor"/></svg>';
const PAGE = '<svg viewBox="0 0 16 20" aria-hidden="true"><path d="M1 1h9l5 5v13H1z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10 1v5h5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
const sample = () => (S.set.keepNumber ? '(○○학교-4462 (본문) 교육청 교육과) 예산 교부 알림.pdf' : '(본문) 예산 교부 알림.pdf');

// 왼쪽에서 가져와 오른쪽에 저장한다. 설명 대신 폴더 그림으로 보여 준다.
const row1 = (icon, t) => `<li>${icon}<span>${t}</span></li>`;
function folderBox(first) {
  const pick = (act, h) => `<div class="picked"><button data-act="${act}" ${h ? '' : 'class="primary"'}>${h ? '바꾸기' : '폴더 고르기'}</button>${h ? `<span>지정한 폴더: <b>‘${esc(h.name)}’</b></span>` : ''}</div>`;
  return `<div class="flow">
    <section class="from"><h3>${FOLDER}가져올 폴더</h3><p>공문을 내려받는 전용 폴더</p>
      <ul class="tree">${row1(FOLDER, '예: 바탕 화면 › 받은 공문')}${row1(PAGE, '(○○학교-4462 (본문) …) 예산….pdf')}${row1(PAGE, '(○○학교-4470 (본문) …) 연수….pdf')}</ul>
      <small>바탕 화면에 새 폴더를 만들어 고르세요. 다른 파일은 보지 않도록 전용 폴더만 씁니다.</small>${pick('pick-src', S.src)}
    </section>
    <div class="arrow" aria-hidden="true"><svg viewBox="0 0 40 24"><path d="M2 12h34M26 3l10 9-10 9" fill="none" stroke="currentColor" stroke-width="3"/></svg></div>
    <section class="to"><h3>${FOLDER}저장할 폴더</h3><p>공문별로 정리되는 폴더</p>
      <ul class="tree">${row1(FOLDER, '예: 바탕 화면 › 공문 정리')}${row1(FOLDER, '예산 교부 알림')}<li>${PAGE}<span id="sample">${esc(sample())}</span></li></ul>
      <small>브라우저가 수정 허용을 물으면 허용하세요. 정리한 공문을 넣기 위해서입니다.</small>${pick('pick-dest', S.dest)}
    </section></div>
  <label class="opt"><input type="checkbox" id="keep" data-act="keep" ${S.set.keepNumber ? 'checked' : ''}><span>파일 이름에 문서번호 남기기</span></label>
  ${first ? `<p><button class="primary big" data-act="start" ${S.dest && S.src ? '' : 'disabled'}>정리 시작</button></p>` : ''}`;
}

/* ---------- 공문 내려받는 방법 ---------- */
const DISK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3h15l3 3v15H3z" fill="#2f5d8a"/><path d="M7 3h9v6H7z" fill="#fff"/><path d="M6 13h12v8H6z" fill="#dfe9f2"/><path d="M13 4h2v4h-2z" fill="#2f5d8a"/></svg>';
const guideBox = () => `<ol class="guide">
  <li><p>공문 오른쪽 위 <b>디스켓</b> 누르기</p><div class="mock" aria-hidden="true"><div class="bar"><span>문서관리카드조회</span><i class="hit">${DISK}</i></div><div class="paper"><u></u><u></u><u></u></div></div></li>
  <li><p><b>본문·첨부파일</b>, <b>PDF</b> 고르고 확인</p><div class="mock" aria-hidden="true"><div class="bar"><span>파일저장</span><i class="okbtn">확인</i></div><div class="lines"><span>☑ 본문 &nbsp;☑ 첨부파일</span><span>◉ 배포(PDF 형식)</span><span>◉ (문서번호 (본문)) 제목</span></div></div></li>
  <li><p><b>가져올 폴더</b> 고르고 확인</p><div class="mock" aria-hidden="true"><div class="bar"><span>폴더 찾아보기</span></div><div class="lines"><span class="ic">${FOLDER}바탕 화면</span><span class="ic sel">${FOLDER}예: 받은 공문</span></div></div>${S.src ? `<small>내가 지정한 폴더: ‘${esc(S.src.name)}’</small>` : ''}</li>
</ol><p class="note">이 화면을 열어 두면 받은 공문이 자동으로 정리됩니다. PDF로 받아야 기한과 출장을 찾을 수 있습니다.</p>`;

// 가장 최근에 받은 공문의 접수번호 '○○중학교-123'에서 읽는다. 학교를 옮기면 새 학교 공문부터 바뀐다
const mySchool = () => S.data.docs.map(d => [d.received || d.addedAt?.slice(0, 10) || '', schoolOf(d.recvNo)]).filter(x => x[1]).sort((a, b) => b[0].localeCompare(a[0]))[0]?.[1] || '';
const schoolSaid = () => {
  const auto = mySchool();
  if (S.set.school) return `직접 적은 학교로 찾고 있어요. 비우고 저장하면 자동으로 돌아가요.${auto ? ` (공문에서 찾은 학교: ${auto})` : ''}`;
  return auto ? '받은 공문에서 자동으로 찾았어요. 틀리면 고쳐서 저장하세요.' : '비워 두면 받은 공문에서 자동으로 찾아요.';
};
const nameBox = () => `<section class="band"><h3><small>선택</small>우리 학교·내 이름</h3>
  <p>첨부 표에서 우리 학교와 내 일정을 찾을 때 씁니다.</p>
  <form class="myname"><label for="myschool">학교</label><input id="myschool" name="myschool" value="${esc(S.set.school || mySchool())}" placeholder="예: ○○중학교" autocomplete="off" maxlength="30">
  <p class="note" id="school-said" role="status">${esc(schoolSaid())}</p>
  <label for="myname">이름</label><input id="myname" name="myname" value="${esc(S.set.name || '')}" placeholder="예: 홍길동" autocomplete="off" maxlength="20"><button class="primary">저장</button></form>
  <p class="note" id="name-said" role="status">${S.set.name ? `‘${esc(S.set.name)}’ 선생님 일정으로 보고 있습니다.` : '이름은 이 PC에만 저장됩니다.'}</p></section>`;

/* ---------- 폴더 바로 열기 (선택) ---------- */
const OPENER = 'helper/open-folder-setup.cmd';
// opener: true는 폴더만 열던 예전 파일, 2는 첨부까지, 3은 창이 번쩍이지 않는 파일
const canRun = () => S.set.opener >= 2;
const openerBox = () => `<section class="band b3" id="opener"><h3><small>${canRun() ? '켜짐' : '선택'}</small>폴더·첨부 바로 열기</h3>
  ${canRun() ? `<div class="reset"><p>폴더는 탐색기로, 첨부파일은 내 PC에서 쓰던 프로그램으로 열립니다.</p><button data-act="opener-off">끄기</button></div>${S.set.opener === 2 ? `<p class="note">열 때 파란 창이 잠깐 보이나요? <a href="${OPENER}" download="공문 바로 열기.cmd" data-act="opener-new">새 파일을 받아</a> 더블클릭하고 [예]를 누르면 사라져요.</p>` : ''}` : `
  ${S.set.opener ? '<p><b>첨부파일도 열 수 있게 바뀌었어요. 파일을 다시 받아 실행해 주세요.</b></p>' : ''}
  <p>한 번만 설치하면 <b>두 가지가 함께</b> 켜져요.</p>
  <ul class="gets"><li>${FOLDER}<span><b>폴더 열기</b>공문 폴더가 탐색기로 열려요</span></li><li>${PAGE}<span><b>첨부파일 열기</b>PDF·한글·엑셀이 내 PC에서 쓰던 프로그램으로 열려요</span></li></ul>
  <ol class="steps"><li><a href="${OPENER}" download="공문 바로 열기.cmd">파일 받기</a></li><li>받은 파일을 더블클릭하고 <b>저장할 폴더</b> 고르기<small>예: 바탕 화면 › 공문 정리</small><small>내가 지정한 폴더: ‘${esc(S.dest?.name)}’</small></li><li><button data-act="opener-try">열어 보기</button><small>탐색기가 열리면 성공! 첨부파일 열기도 함께 켜집니다.</small></li></ol>
  ${S.opened ? '<p class="ask" role="status">탐색기가 열렸나요? <button class="primary" data-act="opener-yes">네</button> <button data-act="opener-no">아니요</button></p>' : ''}
  <p class="note">윈도우 경고가 나오면 [추가 정보] → [실행]을 누르세요. 개인이 만든 파일이라 나옵니다.<br>브라우저가 열어도 되는지 물으면 ‘항상 허용’에 체크하고 여세요.</p>
  <p class="note">설치하지 않아도 정리와 할 일은 그대로 쓸 수 있어요. 그때는 PDF가 인터넷 창에서 열리고, 한글·엑셀은 내려받기가 돼요.</p>
  <ul class="safe-list"><li>저장할 폴더 안의 공문만 열어요</li><li>공문 내용을 읽거나 보내지 않아요</li><li>한 번 더 실행하면 지울 수 있어요</li></ul>`}</section>`;
const launch = (folder, file) => { location.href = file ? `gongmun://file/${encodeURIComponent(folder)}/${encodeURIComponent(file)}` : 'gongmun://open/' + encodeURIComponent(folder); };
// PC 프로그램으로 여는 형식. helper/open-folder-setup.cmd의 목록과 같아야 한다
const RUN = /\.(?:hwp|hwpx|hml|cell|show|xls|xlsx|csv|doc|docx|ppt|pptx|rtf|txt|pdf|html|htm|zip|png|jpg|jpeg|gif|bmp|webp|mp4|avi|mov|wmv|mp3|wav|m4a)$/i;

/* ---------- 앱으로 설치 (설정에만 둔다) ---------- */
let installer = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installer = e; });
const appSaid = t => { const p = $('#app-said'); if (p) { p.textContent = t; p.hidden = false; } };
addEventListener('appinstalled', () => { installer = null; appSaid('설치했습니다. 바탕 화면의 ‘공문 정리함’으로 여세요.'); });
const appBox = () => (matchMedia('(display-mode: standalone)').matches ? '' : `<section class="band" id="app"><h3><small>선택</small>바탕 화면에 앱으로 설치</h3>
    <div class="reset"><p>아이콘으로 바로 열고, 폴더 연결도 유지돼요.</p><button data-act="install">설치</button></div><p class="note" id="app-said" role="status" hidden></p></section>`);

const link = (url, icon, name, badge = '') => `<a href="${url}" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>${name}${badge}</a>`;
const FOOTER = `<footer><p>경기도 지구과학 교사 <b>뀨짱</b>이 만들었어요</p><nav aria-label="만든 사람 링크">
  ${link('https://open.kakao.com/o/s7hVU65h', '<path d="M12 3C6.5 3 2 6.6 2 11c0 2.8 1.8 5.3 4.6 6.7L5.6 21.5l4.2-2.7c.7.1 1.5.2 2.2.2 5.5 0 10-3.6 10-8s-4.5-8-10-8z" fill="#fae100" stroke="#3b1e1e" stroke-width="1"/>', '문의하기')}
  ${link('https://eduarchive.tistory.com/', '<path d="M3 5c3-1 6-1 9 1 3-2 6-2 9-1v14c-3-1-6-1-9 1-3-2-6-2-9-1zM12 6v14" fill="none" stroke="currentColor" stroke-width="1.8"/>', '교육자료 아카이브')}
  ${link('https://www.youtube.com/@edubeat?sub_confirmation=1', '<rect x="1.5" y="4.5" width="21" height="15" rx="4.5" fill="#f00"/><path d="M10 8.8v6.4l5.6-3.2z" fill="#fff"/>', '에듀비트', '<em class="yt">구독</em>')}
  ${link('https://www.instagram.com/kkyuzzangs/', '<rect x="2" y="2" width="20" height="20" rx="6" fill="#d62976"/><circle cx="12" cy="12" r="4.5" fill="none" stroke="#fff" stroke-width="2"/><circle cx="17.5" cy="6.5" r="1.4" fill="#fff"/>', 'kkyuzzangs', '<em class="ig">팔로우</em>')}
</nav></footer>`;

function render() {
  for (const t of ['todo', 'docs']) $(`#tab-${t}`).setAttribute('aria-current', S.tab === t ? 'page' : 'false');
  $('#scan').disabled = busy || !S.ready || !S.srcReady;
  const m = $('#main');
  if (!supported) { m.innerHTML = '<div class="setup"><h2>Chrome이나 Edge에서 열어 주세요</h2><p>이 브라우저는 폴더에 파일을 정리하는 기능을 지원하지 않습니다. PC용 Chrome, Edge, 웨일에서 사용할 수 있습니다.</p></div>'; return; }
  if (!S.dest || !S.src || !S.set.started) { m.innerHTML = `<div class="setup"><h2>받은 공문을 폴더별로 정리하고<br>할 일을 뽑아 드려요</h2>${folderBox(true)}<p class="safe">공문은 이 PC 밖으로 나가지 않고, 원본도 그대로 남습니다.</p></div>`; return; }
  const need = !S.ready || (S.src && !S.srcReady);
  const y = scrollY, top = $('#list')?.scrollTop || 0;
  document.body.classList.toggle('panes', S.tab === 'todo' && S.data.docs.length > 0);
  m.innerHTML = (need ? `<div class="banner"><span>폴더 연결을 허용해 주세요. 이때 <b>‘방문할 때마다 허용’</b>을 고르면 다음부터 묻지 않습니다.</span><button class="primary" data-act="reconnect">폴더 연결</button></div>` : '') +
    (S.tab === 'todo' ? todoView() : docsView() + othersBox());
  scrollTo(0, y);
  if ($('#list')) $('#list').scrollTop = top;
  fit();
  if ($('#dlg').open && S.docId) renderDoc();
}

function renderDoc() {
  const d = S.data.docs.find(x => x.id === S.docId), D = $('#dlg');
  if (!d) { D.close(); return; }
  const meta = [['보낸 곳', d.sender], ['공문번호', d.docNo], ['시행일', nice(d.issued)], ['접수번호', d.recvNo], ['접수일', nice(d.received)], ['전화', d.phone], ['공개 구분', d.open], ['업무 표시', d.flags.join(', ')]].filter(x => x[1]);
  const form = i => `<form class="edit" data-id="${esc(i.id || '')}">
    <label>종류<select name="type" id="e-type">${Object.entries(TYPES).map(([k, v]) => `<option value="${k}" ${k === i.type ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <label class="wide">할 일<input name="title" id="e-title" required value="${esc(i.title)}"></label>
    <label>날짜<input name="date" id="e-date" type="date" value="${esc(i.date)}"></label><label>끝나는 날<input name="end" id="e-end" type="date" value="${esc(i.end)}"></label>
    <label>시각<input name="time" id="e-time" type="time" value="${esc(i.time)}"></label><label>장소<input name="place" id="e-place" value="${esc(i.place)}"></label>
    <div class="wide"><button class="primary">저장</button> <button type="button" data-act="cancel-edit">취소</button>${i.id ? ` <button type="button" data-act="del-item" data-id="${esc(i.id)}">삭제</button>` : ''}</div></form>`;
  const pos = D.scrollTop;
  D.innerHTML = `<div class="dlg-head"><h2>${esc(d.title)}</h2><button data-act="close" aria-label="닫기">닫기</button></div>
    <ul class="files">${d.files.map(f => `<li><button data-act="file" data-id="${esc(d.id)}" data-v="${esc(f.name)}">${PAGE}<span>${esc(f.name)}</span><b>${VIEW[extOf(f.name)] || (canRun() && RUN.test(f.name)) ? '열기' : '내려받기'}</b></button></li>`).join('')}</ul>
    ${!canRun() && d.files.some(f => RUN.test(f.name)) ? '<p class="note runhint">PDF·한글·엑셀을 내 PC 프로그램으로 바로 열 수 있어요. <button class="link" data-act="opener-show">켜는 방법</button></p>' : ''}
    <button class="where" data-act="open" data-id="${esc(d.id)}">${FOLDER}<span><small>저장된 위치</small>저장할 폴더 ‘${esc(S.dest?.name || '')}’ › ${esc(d.folder)}</span><b>${S.set.opener ? '폴더 열기' : '바로 열기 켜기'}</b></button>
    <h3>할 일과 일정</h3>
    ${d.missing.length && !d.checked ? `<p class="hint">${esc(d.missing.join(', '))}을 찾지 못했습니다. 공문을 보고 추가하세요. <button data-act="checked">확인했음</button></p>` : ''}
    ${d.status !== 'ok' && !d.checked ? `<p class="hint">${d.status === 'nobody' ? '본문 파일이 없습니다.' : '본문 글자를 읽지 못했습니다(스캔본이거나 잠긴 파일).'} <button data-act="checked">확인했음</button></p>` : ''}
    <ul class="ditems">${[...d.items].sort(byDue).map(i => (S.edit === i.id ? `<li>${form(i)}</li>` : `<li><i class="tag ${esc(i.type)}">${TYPES[i.type]}</i><div><b>${esc(i.title)}</b><span>${esc(when(i))}${i.place ? ' · ' + esc(i.place) : ''}${i.done ? ' · 완료' : ''}</span>${i.source ? `<q>${esc(i.source)}</q>` : ''}${i.from ? `<small>첨부에서 찾음: ${esc(i.from)}</small>` : ''}</div><button data-act="edit" data-id="${esc(i.id)}">고치기</button></li>`)).join('') || '<li>찾은 일정이 없습니다.</li>'}</ul>
    ${S.edit === 'new' ? form({ type: 'submit', title: '', date: '', end: '', time: '', place: '' }) : '<button data-act="edit" data-id="new">할 일 추가</button>'}
    ${linkOnly(d) ? '<p class="note">기한이 없는 링크 공문입니다. <button data-act="checked">확인했음</button></p>' : ''}
    ${linkList(d).length ? `<h3>링크</h3><div class="links">${linkList(d).map(l => linkHtml(l)).join('')}</div>` : ''}
    ${d.fields.length ? `<h3>주요 내용</h3><dl>${d.fields.map(f => `<dt>${esc(f.k)}</dt><dd>${esc(f.v)}</dd>`).join('')}</dl>` : ''}
    ${d.notes.length ? `<h3>유의 사항</h3><ul class="notes">${d.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    <details><summary>문서 정보</summary><dl>${meta.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl></details>
    ${d.text ? `<details><summary>본문 전체</summary><pre>${esc(d.text)}</pre></details>` : ''}
    <p class="danger"><button data-act="remove">목록에서 빼기</button> <small>정리된 폴더와 파일은 그대로 남습니다.</small></p>`;
  D.scrollTop = pos;
}

function settings() {
  S.docId = null;
  $('#dlg').innerHTML = `<div class="dlg-head"><h2>설정</h2><button data-act="close">닫기</button></div>
    <section class="band b1"><h3><i>1단계</i>폴더 정하기</h3>${folderBox(false)}</section>
    <section class="band b2" id="guide"><h3><i>2단계</i>K-에듀파인에서 공문 내려받기</h3>${guideBox()}</section>
    ${nameBox()}
    ${S.dest ? openerBox() : ''}
    ${appBox()}
    <section class="band"><h3>처음부터 다시 설정</h3>
    <div class="reset"><p>정리된 파일과 할 일은 남습니다.</p><button data-act="reset">설정 초기화</button></div></section>
    ${FOOTER}`;
  if (!$('#dlg').open) $('#dlg').showModal();
}

/* ---------- 파일·폴더 열기 ---------- */
const extOf = n => n.split('.').pop().toLowerCase();
const VIEW = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', txt: 'text/plain;charset=utf-8' };
function show(file) {
  const type = VIEW[extOf(file.name)]; // 그 밖의 형식(html 등)은 이 페이지 권한으로 열리지 않게 내려받기만 한다
  const url = URL.createObjectURL(new Blob([file], { type: type || 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  if (type) { a.target = '_blank'; a.rel = 'noopener'; } else a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 6e5);
  if (!type) say(`${file.name}: 브라우저에서 볼 수 없는 형식이라 내려받았습니다.`);
}
const needReady = async () => { if (!S.ready) { await reconnect(); } if (!S.ready) throw new Error('폴더 연결을 허용해야 열 수 있습니다.'); };
const gone = e => { throw e.name === 'NotFoundError' ? new Error('저장할 폴더에서 찾을 수 없습니다. 이름을 바꾸거나 옮겼는지 확인하세요.') : e; };

async function openFile(d, name) {
  await needReady();
  const dir = await S.dest.getDirectoryHandle(d.folder).catch(gone);
  show(await (await dir.getFileHandle(name).catch(gone)).getFile());
}

async function reconnect() {
  if (S.dest) await ask(S.dest, 'readwrite');
  if (S.src) await ask(S.src, 'read');
  await connect(); render();
}

async function pick(which) {
  let h;
  try { h = await showDirectoryPicker({ id: which, mode: which === 'dest' ? 'readwrite' : 'read'}); }
  catch (e) {
    if (e.name === 'AbortError') say('다운로드·바탕 화면 자체는 고를 수 없습니다. 그 안에 새 폴더를 만들어 고르세요.');
    throw e;
  }
  const other = which === 'dest' ? S.src : S.dest;
  if (other && await h.isSameEntry(other)) throw new Error('가져올 폴더와 저장할 폴더는 서로 다른 폴더여야 합니다.');
  if (which === 'src' && S.dest && await S.dest.resolve(h)) throw new Error('저장할 폴더 안의 폴더는 가져올 폴더로 쓸 수 없습니다.');
  if (which === 'dest') await loadList(h); // 손상된 목록이면 여기서 알린다
  S[which] = h;
  if (which === 'dest') { S.data = { docs: [], removed: [] }; await kvSet('cache', S.data); await saveSet({ opener: false }); }
  await kvSet(which, h);
  await connect(); say(''); render();
  if ($('#dlg').open) settings();
}

async function reset() {
  if (busy) throw new Error('정리가 끝난 뒤 초기화하세요.');
  if (!confirm('이 브라우저의 설정과 폴더 연결을 지우고 처음부터 다시 할까요?\n정리된 폴더와 파일은 그대로 남습니다.')) return;
  await locked(kvClear);
  location.reload();
}

/* ---------- 동작 ---------- */
const docOf = id => S.data.docs.find(d => d.id === id);
const showDoc = id => { S.docId = id; S.edit = null; renderDoc(); if (!$('#dlg').open) $('#dlg').showModal(); $('#dlg').scrollTop = 0; };
const acts = {
  tab: t => { S.tab = t.dataset.v; render(); },
  scan, settings: () => settings(), reconnect: async () => { await reconnect(); if (S.ready && S.srcReady) scan(); },
  'pick-src': () => pick('src'), 'pick-dest': () => pick('dest'),
  start: async () => { await saveSet({ started: true }); navigator.storage.persist?.().catch(() => {}); await reconnect(); scan(); },
  keep: async t => { const saved = saveSet({ keepNumber: t.checked }); $('#sample').textContent = sample(); await saved; },
  done: t => change(t.dataset.doc, d => { const i = d.items.find(x => x.id === t.dataset.id); if (i) i.done = t.checked; }),
  doc: t => { showDoc(t.dataset.id); },
  close: () => $('#dlg').close(),
  reset: () => reset(),
  // 켠 사람은 탐색기로, 아닌 사람은 켜는 방법으로 안내한다
  open: t => { if (S.set.opener) return launch(docOf(t.dataset.id).folder); settings(); $('#opener').scrollIntoView(); },
  install: async () => {
    if (!installer) return appSaid('이미 설치했다면 바탕 화면이나 시작 메뉴에서 여세요. 아니면 주소창 오른쪽의 설치 아이콘을 누르세요.');
    const p = installer; installer = null; // 설치 창은 한 번만 부를 수 있다
    await p.prompt();
    if ((await p.userChoice)?.outcome === 'dismissed') appSaid('설치하지 않았습니다. 다시 하려면 새로고침한 뒤 누르세요.');
  },
  'opener-new': () => saveSet({ opener: 3 }),
  'opener-show': () => { settings(); $('#opener').scrollIntoView(); },
  'opener-try': () => { launch(''); S.opened = true; settings(); $('#opener').scrollIntoView(); },
  'opener-yes': async () => { S.opened = false; await saveSet({ opener: 3 }); render(); settings(); $('#opener').scrollIntoView(); },
  'opener-no': () => { S.opened = false; settings(); $('#opener').scrollIntoView(); $('#opener .steps').insertAdjacentHTML('afterend', '<p class="hint" role="status">받은 파일을 더블클릭했는지 확인하세요. 윈도우 경고가 나오면 [추가 정보] → [실행]을 누릅니다. 학교 PC가 막으면 이 기능만 쓸 수 없습니다.</p>'); },
  'opener-off': async () => { await saveSet({ opener: false }); render(); settings(); say('바로 열기를 껐습니다. PC에서도 지우려면 받은 파일을 다시 실행하세요.'); },
  file: t => {
    const d = docOf(t.dataset.id), n = t.dataset.v;
    // 켜 두었으면 PDF까지 모두 윈도우 기본 프로그램으로 연다. 크롬은 2,048자가 넘는 주소를 넘기지 못한다
    if (canRun() && RUN.test(n) && encodeURIComponent(d.folder + n).length < 1950) return launch(d.folder, n);
    return openFile(d, n);
  },
  month: t => { const [y, m] = S.month.split('-').map(Number); S.month = new Date(Date.UTC(y, m - 1 + +t.dataset.v, 1)).toISOString().slice(0, 7); render(); },
  day: t => { S.day = S.day === t.dataset.v ? '' : t.dataset.v; render(); if (PANES.matches) $('#list').scrollTop = 0; else if (S.day) $('#list').scrollIntoView({ block: 'start' }); },
  'toggle-old': () => { S.showOld = !S.showOld; render(); },
  'toggle-done': () => { S.showDone = !S.showDone; render(); },
  include: t => run(() => listSource(S.src, S.dest), new Set([t.dataset.v])),
  edit: t => { S.edit = t.dataset.id; renderDoc(); $('#e-title')?.focus(); },
  'cancel-edit': () => { S.edit = null; renderDoc(); },
  'del-item': t => { S.edit = null; return change(S.docId, d => { const i = d.items.find(x => x.id === t.dataset.id); if (i?.source) (d.dropped ||= []).push(i.source); d.items = d.items.filter(x => x !== i); }); },
  checked: () => change(S.docId, d => { d.checked = true; }),
  remove: async () => { if (!confirm('이 공문을 목록에서 뺄까요? 할 일도 함께 사라집니다. 정리된 파일은 남습니다.')) return;
    const id = S.docId; $('#dlg').close();
    await change(id, d => { S.data.removed.push(...d.files.map(f => f.id)); S.data.docs = S.data.docs.filter(x => x !== d); }); },
};
const BOXES = ['keep', 'done'];
const act = async t => { try { await acts[t.dataset.act](t); } catch (e) { fail(e); if (t.type === 'checkbox') render(); } };
document.addEventListener('click', e => { const t = e.target.closest('[data-act]'); if (t && !BOXES.includes(t.dataset.act)) act(t); });
document.addEventListener('change', e => {
  if (BOXES.includes(e.target.dataset.act)) act(e.target);
});
document.addEventListener('input', e => { if (e.target.id === 'q') { S.q = e.target.value; $('#rows').innerHTML = docRows(); } });
/** 학교를 고치면 첨부 표를 다시 읽는다. 폴더가 끊겨 있으면 다음 동기화 때 한다 */
async function applySchool() {
  while (busy) await new Promise(r => setTimeout(r, 200));
  if (S.set.newSchool && S.ready) await (S.srcReady ? scan() : run(async () => []));
}
document.addEventListener('submit', async e => {
  if (e.target.matches('.myname')) {
    e.preventDefault();
    const f = e.target, typed = f.myschool.value.replace(/\s+/g, '');
    if (typed && !/^[가-힣A-Za-z0-9·]{2,}$/.test(typed)) { $('#school-said').textContent = '학교 이름만 적어 주세요. (예: ○○중학교)'; f.myschool.focus(); return; }
    const school = typed === mySchool() ? '' : typed, changed = school !== (S.set.school || '');
    await saveSet({ name: f.myname.value.replace(/\s+/g, ''), ...(changed && { school, newSchool: true }) });
    render();
    f.myschool.value = f.myschool.defaultValue = school || mySchool(); f.myname.value = S.set.name;
    $('#school-said').textContent = schoolSaid();
    if (changed) applySchool();
    $('#name-said').textContent = S.set.name ? `저장했습니다. ‘${S.set.name}’ 선생님 일정으로 봅니다.` : '저장했습니다. 이름이 없어 모두 보여 줍니다.';
    return;
  }
  e.preventDefault();
  const v = Object.fromEntries(new FormData(e.target)), id = e.target.dataset.id;
  if (v.end && (!v.date || v.end <= v.date)) v.end = '';
  S.edit = null;
  change(S.docId, d => {
    const i = d.items.find(x => x.id === id);
    if (i) Object.assign(i, v, { guess: false, badDay: false, brief: '', mine: true }); else d.items.push({ ...v, id: crypto.randomUUID(), done: false, source: '' });
  }).catch(fail);
});
$('#dlg').addEventListener('close', () => { S.docId = null; S.edit = null; auto(); });
// 창 바깥을 누르면 닫는다. 글자를 끌어 고르다 바깥에서 놓은 것은 닫지 않는다
let downOutside = false;
const outside = e => { const r = $('#dlg').getBoundingClientRect(); return e.target === $('#dlg') && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom); };
$('#dlg').addEventListener('pointerdown', e => { downOutside = outside(e); });
$('#dlg').addEventListener('click', e => {
  if (!downOutside || !outside(e)) return;
  const typed = S.edit || ($('#myname') && ($('#myname').value.trim() !== (S.set.name || '') || $('#myschool').value !== $('#myschool').defaultValue));
  if (!typed || confirm('적던 내용을 저장하지 않고 닫을까요?')) $('#dlg').close();
});

// 파일을 화면에 떨어뜨렸을 때 브라우저가 이 화면을 닫고 파일을 여는 것을 막는다
for (const n of ['dragover', 'drop']) addEventListener(n, e => e.preventDefault());

/* ---------- 시작 ---------- */
// 화면이 열려 있는 동안 가져올 폴더를 살펴보다가 새 파일이 생기면 저절로 정리한다
const idle = () => supported && S.ready && S.srcReady && S.set.started && !busy && !$('#dlg').open && document.activeElement?.id !== 'q';
let checking = false;
async function auto() {
  if (checking || !idle()) { waiting = true; return; }
  checking = true; waiting = false;
  try {
    const fresh = async () => { const l = (await listSource(S.src, S.dest)).filter(e => !seen.has(e.name)); return (await Promise.all(l.map(async e => `${e.name}|${(await e.getFile()).size}`))).sort().join('\n'); };
    // 내려받는 중인 파일을 건드리지 않게, 2초 동안 그대로일 때 정리한다
    for (let now = await fresh(), before = ''; now; ) {
      if (now === before) { if (idle()) await scan(); break; }
      before = now;
      await new Promise(r => setTimeout(r, 2000));
      now = await fresh();
    }
  } catch (e) {
    console.warn('자동 확인 실패', e);
    if (e.name === 'NotAllowedError') { await connect().catch(() => {}); render(); }
  } finally { checking = false; }
}
addEventListener('focus', auto);
// 평소에는 아무것도 읽지 않는다. 할 일이 밀렸을 때만, 알림이 없는 브라우저에서는 1분에 한 번 확인한다
let ticks = 0;
setInterval(() => { if (waiting ? idle() : !watcher && !document.hidden && ++ticks % 12 === 0) auto(); }, 5000);
if (supported) {
  try {
    const set = await kvGet('settings');
    S.src = (await kvGet('src')) || null; S.dest = (await kvGet('dest')) || null;
    // settings가 없던 이전 버전에서 쓰던 브라우저는 그대로 이어 쓴다
    if (set) Object.assign(S.set, set); else if (S.dest) await saveSet({ started: true, keepNumber: localStorage.keepNumber === '1' });
    await connect();
  } catch (e) { fail(e); }
}
render(); if (idle()) scan();
