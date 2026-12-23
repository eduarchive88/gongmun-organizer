import { kvGet, kvSet, allowed, ask, loadList, saveList } from './store.js';
import { cleanUrl } from './parser.js';
import { organize, listSource, writeSummary, TYPES } from './organize.js';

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

const S = { src: null, dest: null, data: { docs: [], removed: [] }, ready: false, srcReady: false, tab: 'todo', q: '', showDone: false,
  month: today().slice(0, 7), day: '', others: [], keepNumber: localStorage.keepNumber === '1', helper: localStorage.helper === '1', docId: null, edit: null };

/* ---------- 상태 ---------- */
const say = (msg, bad) => { const p = $('#status'); p.textContent = msg; p.className = bad ? 'bad' : ''; };
const fail = e => { if (e?.name !== 'AbortError') { console.error(e); say(e?.message || '문제가 생겼습니다.', true); } };
// 여러 탭에서 동시에 목록을 고치지 않도록 한 번에 하나씩
const locked = fn => navigator.locks.request('gongmun-list', fn);

async function connect() {
  S.ready = await allowed(S.dest, 'readwrite');
  S.srcReady = await allowed(S.src, 'read');
  if (S.ready) S.data = await loadList(S.dest);
  else if (S.dest) S.data = (await kvGet('cache')) || S.data;
}

let busy = false;
async function run(getEntries, include) {
  if (busy) return;
  if (!S.ready) { say('먼저 정리 폴더를 연결하세요.', true); return; }
  busy = true; $('#scan').disabled = true; say('공문을 확인하는 중입니다.');
  try {
    await locked(async () => {
      const entries = await getEntries();
      S.data = await loadList(S.dest);
      const r = await organize(S.dest, S.data, entries, { keepNumber: S.keepNumber, include, today: today(),
        onProgress: (i, n) => say(`공문 정리 중 ${i}/${n}`) });
      S.others = include ? S.others.filter(n => !include.has(n)) : r.others;
      const t = new Date();
      const ok = r.files ? `새 공문 ${r.added}건, 파일 ${r.files}개를 정리했습니다.` : '새로 정리할 공문이 없습니다.';
      say(r.failed.length ? `${ok} 처리하지 못한 파일 ${r.failed.length}개: ${r.failed.slice(0, 3).join(', ')}` : `${ok} (${pad(t.getHours())}:${pad(t.getMinutes())} 확인)`, r.failed.length > 0);
    });
  } catch (e) { fail(e); } finally { busy = false; render(); }
}
const scan = () => run(() => listSource(S.src, S.dest));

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
const allItems = () => S.data.docs.flatMap(d => d.items.map(i => ({ ...i, doc: d })));
const dday = s => { const n = daysTo(s); return n === 0 ? '오늘' : n > 0 ? `D-${n}` : `${-n}일 지남`; };
const span = i => (i.date ? `${nice(i.date)}${i.end ? ' ~ ' + nice(i.end) : ''}${i.time ? ' ' + i.time : ''}` : '날짜 확인 필요');
// 출장은 전날(주말이면 금요일)까지 신청해야 하는 것으로 안내
function applyBy(s) { let t = utc(s) - 864e5; while ([0, 6].includes(new Date(t).getUTCDay())) t -= 864e5; return new Date(t).toISOString().slice(0, 10); }

// 주소를 그대로 보여 주어 어디로 가는지 알고 누르게 한다
const linkList = d => (d.links || []).map(l => ({ ...l, url: cleanUrl(l.url) })).filter(l => l.url);
const linkHtml = (l, short) => `<a class="go" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" title="${esc(l.url)}"><b>${esc(l.label || '링크 열기')}</b><span>${esc(short ? new URL(l.url).hostname : l.url)}</span></a>`;
const linksOf = d => { const a = linkList(d); return a.length ? `<div class="links">${a.slice(0, 3).map(l => linkHtml(l, true)).join('')}${a.length > 3 ? `<small>외 ${a.length - 3}개는 공문을 눌러 보세요</small>` : ''}</div>` : ''; };

function row(i) {
  const late = isTodo(i) && !i.done && i.date && daysTo(due(i)) < 0, soon = i.date && !i.done && daysTo(due(i)) >= 0 && daysTo(due(i)) <= 3;
  const extra = i.type === 'trip' && i.date && !i.done && !late ? `출장 신청은 ${nice(applyBy(i.date))}까지` : '';
  return `<li class="item ${i.done ? 'done' : ''} ${late ? 'late' : soon ? 'soon' : ''}">
    ${isTodo(i) ? `<label class="check"><input type="checkbox" data-act="done" data-doc="${esc(i.doc.id)}" data-id="${esc(i.id)}" ${i.done ? 'checked' : ''} ${S.ready ? '' : 'disabled'}><span>${i.type === 'trip' ? '신청함' : '완료'}</span></label>` : '<span class="check"></span>'}
    <span class="dday">${i.date ? dday(due(i)) : '확인'}</span>
    <div><button class="what" data-act="doc" data-id="${esc(i.doc.id)}"><b><i class="tag ${esc(i.type)}">${TYPES[i.type]}</i>${esc(i.title)}</b>
      <span>${esc(span(i))}${i.place ? ' · ' + esc(i.place) : ''}</span>
      <span class="from">${esc(i.doc.title)}</span>
      ${extra ? `<span class="hint">${esc(extra)}</span>` : ''}${i.guess ? '<span class="hint">출장 표시는 없지만 참석 일정으로 보입니다. 공문을 확인하세요.</span>' : ''}${i.badDay ? '<span class="hint">공문에 적힌 날짜와 요일이 맞지 않습니다.</span>' : ''}</button>${i.done ? '' : linksOf(i.doc)}</div></li>`;
}

function calendar() {
  const [y, m] = S.month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1)), n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const items = allItems().filter(i => i.date);
  let cells = '<span></span>'.repeat(first.getUTCDay());
  for (let d = 1; d <= n; d++) {
    const s = `${S.month}-${pad(d)}`, on = items.filter(i => (i.type === 'submit' ? due(i) === s : i.date <= s && s <= due(i)));
    const names = on.map(i => `${TYPES[i.type]} ${i.title}`).join(', ');
    cells += `<button data-act="day" data-v="${s}" class="${s === today() ? 'today' : ''} ${s === S.day ? 'sel' : ''}" aria-label="${m}월 ${d}일 ${esc(names || '일정 없음')}" title="${esc(names)}">${d}<em>${['submit', 'trip', 'event'].filter(t => on.some(i => i.type === t && !i.done)).map(t => `<i class="${t}"></i>`).join('')}</em></button>`;
  }
  return `<section class="cal" aria-label="달력"><div class="cal-head"><button data-act="month" data-v="-1" aria-label="이전 달">‹</button><h2>${y}년 ${m}월</h2><button data-act="month" data-v="1" aria-label="다음 달">›</button></div>
    <div class="grid week">${[...'일월화수목금토'].map(x => `<span>${x}</span>`).join('')}</div><div class="grid">${cells}</div>
    <p class="legend"><i class="submit"></i>제출 <i class="trip"></i>출장 <i class="event"></i>일정</p></section>`;
}

// 기한이 없어 할 일로 잡히지 않은 링크 공문
const linkOnly = d => !d.checked && d.status === 'ok' && !d.missing.length && linkList(d).length > 0 && !d.items.some(isTodo);

function todoView() {
  const sort = (a, b) => (due(a) || '').localeCompare(due(b) || '') || (a.time || '').localeCompare(b.time || '');
  const items = allItems(), open = items.filter(i => !i.done);
  const sec = (name, list, note = '') => (list.length ? `<section><h2>${name} <small>${list.length}</small></h2>${note ? `<p class="note">${note}</p>` : ''}<ul>${list.map(row).join('')}</ul></section>` : '');
  let left;
  if (S.day) {
    const on = items.filter(i => i.date && i.date <= S.day && S.day <= due(i)).sort(sort);
    left = `<p class="filter">${nice(S.day)} 일정만 보는 중 <button data-act="day" data-v="${S.day}">전체 보기</button></p>` + (sec(nice(S.day), on) || '<p class="empty">이날은 일정이 없습니다.</p>');
  } else {
    const t = open.filter(i => isTodo(i) && i.date).sort(sort), n = i => daysTo(due(i));
    const check = S.data.docs.filter(d => !d.checked && (d.missing.length || d.status !== 'ok'));
    const linked = S.data.docs.filter(linkOnly);
    const why = d => (d.status === 'unread' ? '본문을 읽지 못했습니다. 공문을 열어 직접 입력하세요.' : d.status === 'nobody' ? '본문 파일 없이 첨부만 있습니다.' : `${d.missing.join(', ')}을 찾지 못했습니다.`);
    const events = open.filter(i => i.type === 'event' && i.date && daysTo(due(i)) >= 0).sort(sort);
    const done = items.filter(i => i.done).sort((a, b) => sort(b, a));
    left = sec('기한이 지났습니다', t.filter(i => n(i) < 0)) + sec('7일 안에 할 일', t.filter(i => n(i) >= 0 && n(i) <= 7)) + sec('그다음 할 일', t.filter(i => n(i) > 7)) +
      sec('날짜 없는 할 일', open.filter(i => isTodo(i) && !i.date)) +
      (check.length ? `<section><h2>직접 확인할 공문 <small>${check.length}</small></h2><ul>${check.map(d => `<li class="item"><span class="check"></span><span class="dday">확인</span><div><button class="what" data-act="doc" data-id="${esc(d.id)}"><b>${esc(d.title)}</b><span>${esc(why(d))}</span></button>${linksOf(d)}</div></li>`).join('')}</ul></section>` : '') +
      (linked.length ? `<section><h2>링크가 있는 공문 <small>${linked.length}</small></h2><ul>${linked.map(d => `<li class="item"><span class="check"></span><span class="dday">링크</span><div><button class="what" data-act="doc" data-id="${esc(d.id)}"><b>${esc(d.title)}</b><span>기한은 찾지 못했습니다.</span></button>${linksOf(d)}</div></li>`).join('')}</ul></section>` : '') +
      sec('참고 일정', events) +
      (done.length ? `<button data-act="toggle-done">${S.showDone ? '완료한 일 숨기기' : `완료한 일 ${done.length}건 보기`}</button>${S.showDone ? sec('완료', done) : ''}` : '');
    if (!left) left = `<p class="empty">${S.data.docs.length ? '남은 할 일이 없습니다.' : '아직 정리한 공문이 없습니다. 받은 폴더에 공문을 내려받고 [새 공문 정리]를 누르거나, 공문 파일을 이 화면에 끌어다 놓으세요.'}</p>`;
  }
  return `<div class="split"><div>${left}</div>${calendar()}</div>`;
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

const folderBox = first => `
  <div class="folders">
    <div><h3>받은 폴더</h3><p>${S.src ? `<b>${esc(S.src.name)}</b> 연결됨` : '공문을 한꺼번에 내려받는 폴더'}</p><button data-act="pick-src">${S.src ? '바꾸기' : '받은 폴더 고르기'}</button></div>
    <div><h3>정리 폴더</h3><p>${S.dest ? `<b>${esc(S.dest.name)}</b> 연결됨` : '공문별 폴더가 만들어질 곳'}</p><button data-act="pick-dest">${S.dest ? '바꾸기' : '정리 폴더 고르기'}</button></div>
  </div>
  <p class="note">Chrome은 다운로드·바탕 화면·문서 폴더 자체는 고르지 못하게 막습니다. 그 안에 ‘공문’ 같은 폴더를 만들어 고르세요. 받은 폴더를 연결하지 않고 파일을 화면에 끌어다 놓아도 됩니다.</p>
  <label class="opt"><input type="checkbox" id="keep" data-act="keep" ${S.keepNumber ? 'checked' : ''}><span><b>파일 이름에 문서번호 남기기</b><br>끄면 ‘(○○고등학교-4462 (본문) …)’ 부분을 뺀 이름으로 저장합니다. 번호와 날짜는 공문함에서 언제든 볼 수 있습니다. 이미 정리한 파일은 바뀌지 않습니다.</span></label>
  ${first ? '<p><button class="primary big" data-act="start" ' + (S.dest ? '' : 'disabled') + '>정리 시작</button></p>' : ''}`;

function render() {
  for (const t of ['todo', 'docs']) $(`#tab-${t}`).setAttribute('aria-current', S.tab === t ? 'page' : 'false');
  $('#scan').disabled = busy || !S.ready || !S.srcReady; $('#add-files').disabled = busy || !S.ready;
  const m = $('#main');
  if (!supported) { m.innerHTML = '<div class="setup"><h2>Chrome이나 Edge에서 열어 주세요</h2><p>이 브라우저는 폴더에 파일을 정리하는 기능을 지원하지 않습니다. PC용 Chrome, Edge, 웨일에서 사용할 수 있습니다.</p></div>'; return; }
  if (!S.dest || !localStorage.started) { m.innerHTML = `<div class="setup"><h2>받은 공문을 폴더별로 정리하고, 언제까지 무엇을 할지 모아 봅니다</h2><p>공문은 이 컴퓨터 안에서만 처리되고 어디로도 전송되지 않습니다. 원본 파일도 그대로 둡니다.</p>${folderBox(true)}</div>`; return; }
  const need = !S.ready || (S.src && !S.srcReady);
  const y = scrollY;
  m.innerHTML = (need ? '<div class="banner"><span>브라우저를 다시 열어 폴더 연결이 끊겼습니다. 다음부터 묻지 않게 하려면 ‘방문할 때마다 허용’을 고르세요.</span><button class="primary" data-act="reconnect">폴더 다시 연결</button></div>' : '') +
    (S.tab === 'todo' ? todoView() : docsView()) +
    (S.others.length ? `<details class="others"><summary>공문 이름 형식이 아니어서 넣지 않은 파일 ${S.others.length}개</summary><ul>${S.others.slice(0, 100).map(n => `<li>${esc(n)} <button data-act="include" data-v="${esc(n)}">공문으로 정리</button></li>`).join('')}</ul></details>` : '');
  scrollTo(0, y);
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
    <button class="path" data-act="open" data-id="${esc(d.id)}"><span>${esc(S.dest?.name || '정리 폴더')} › ${esc(d.folder)}</span><b>폴더 열기</b></button>
    <h3>할 일과 일정</h3>
    ${d.missing.length && !d.checked ? `<p class="hint">${esc(d.missing.join(', '))}을 찾지 못했습니다. 공문을 보고 추가하세요. <button data-act="checked">확인했음</button></p>` : ''}
    ${d.status !== 'ok' && !d.checked ? `<p class="hint">${d.status === 'nobody' ? '본문 파일이 없습니다.' : '본문 글자를 읽지 못했습니다(스캔본이나 hwp 형식).'} <button data-act="checked">확인했음</button></p>` : ''}
    <ul class="ditems">${d.items.map(i => (S.edit === i.id ? `<li>${form(i)}</li>` : `<li><i class="tag ${esc(i.type)}">${TYPES[i.type]}</i><div><b>${esc(i.title)}</b><span>${esc(span(i))}${i.place ? ' · ' + esc(i.place) : ''}${i.done ? ' · 완료' : ''}</span>${i.source ? `<q>${esc(i.source)}</q>` : ''}</div><button data-act="edit" data-id="${esc(i.id)}">고치기</button></li>`)).join('') || '<li>찾은 일정이 없습니다.</li>'}</ul>
    ${S.edit === 'new' ? form({ type: 'submit', title: '', date: '', end: '', time: '', place: '' }) : '<button data-act="edit" data-id="new">할 일 추가</button>'}
    ${linkOnly(d) ? '<p class="note">기한이 없는 링크 공문입니다. <button data-act="checked">확인했음</button></p>' : ''}
    ${linkList(d).length ? `<h3>링크</h3><div class="links">${linkList(d).map(l => linkHtml(l)).join('')}</div>` : ''}
    <h3>파일</h3><ul class="files">${d.files.map(f => `<li><button class="link" data-act="file" data-id="${esc(d.id)}" data-v="${esc(f.name)}">${esc(f.name)}</button><small>${f.kind === 'body' ? '본문' : '첨부'}</small></li>`).join('')}</ul>
    <h3>문서 정보</h3><dl>${meta.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    ${d.fields.length ? `<h3>주요 내용</h3><dl>${d.fields.map(f => `<dt>${esc(f.k)}</dt><dd>${esc(f.v)}</dd>`).join('')}</dl>` : ''}
    ${d.notes.length ? `<h3>유의 사항</h3><ul class="notes">${d.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    ${d.text ? `<details><summary>본문 전체</summary><pre>${esc(d.text)}</pre></details>` : ''}
    <p class="danger"><button data-act="remove">목록에서 빼기</button> <small>정리된 폴더와 파일은 그대로 남습니다.</small></p>`;
  D.scrollTop = pos;
}

function settings() {
  S.docId = null;
  $('#dlg').innerHTML = `<div class="dlg-head"><h2>설정</h2><button data-act="close">닫기</button></div>${folderBox(false)}
    <h3>폴더를 탐색기로 바로 열기</h3>
    <p>웹페이지는 윈도우 탐색기를 직접 열 수 없습니다. 기본 상태에서는 [폴더 열기]가 해당 폴더 위치의 파일 선택 창을 띄우고, 고른 파일을 엽니다. 도우미를 한 번 설치하면 탐색기가 바로 열립니다.</p>
    <ol><li><a href="helper/install-folder-opener.cmd" download>도우미 내려받기</a></li><li>실행해서 위와 같은 정리 폴더를 고릅니다. 윈도우 경고가 나오면 [추가 정보] → [실행]을 누릅니다.</li><li>아래 항목을 켭니다.</li></ol>
    <label class="opt"><input type="checkbox" id="helper" data-act="helper" ${S.helper ? 'checked' : ''}><span><b>도우미를 설치했습니다</b><br>[폴더 열기]를 누르면 탐색기로 엽니다.</span></label>`;
  if (!$('#dlg').open) $('#dlg').showModal();
}

/* ---------- 파일·폴더 열기 ---------- */
const VIEW = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', txt: 'text/plain;charset=utf-8' };
function show(file) {
  const type = VIEW[file.name.split('.').pop().toLowerCase()]; // 그 밖의 형식(html 등)은 이 페이지 권한으로 열리지 않게 내려받기만 한다
  const url = URL.createObjectURL(new Blob([file], { type: type || 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  if (type) { a.target = '_blank'; a.rel = 'noopener'; } else a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 6e5);
  if (!type) say(`${file.name}: 브라우저에서 볼 수 없는 형식이라 내려받았습니다. 원본 위치에서 열려면 [폴더 열기]를 쓰세요.`);
}
const needReady = async () => { if (!S.ready) { await reconnect(); } if (!S.ready) throw new Error('폴더 연결을 허용해야 열 수 있습니다.'); };
const gone = e => { throw e.name === 'NotFoundError' ? new Error('정리 폴더에서 찾을 수 없습니다. 이름을 바꾸거나 옮겼는지 확인하세요.') : e; };

async function openFolder(d) {
  if (S.helper) { location.href = 'gongmun://open/' + encodeURIComponent(d.folder); return; }
  await needReady();
  const dir = await S.dest.getDirectoryHandle(d.folder).catch(gone);
  const [h] = await showOpenFilePicker({ startIn: dir });
  show(await h.getFile());
}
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
  const h = await showDirectoryPicker({ id: which, mode: which === 'dest' ? 'readwrite' : 'read' });
  const other = which === 'dest' ? S.src : S.dest;
  if (other && await h.isSameEntry(other)) throw new Error('받은 폴더와 정리 폴더는 서로 다른 폴더여야 합니다.');
  if (which === 'src' && S.dest && await S.dest.resolve(h)) throw new Error('정리 폴더 안의 폴더는 받은 폴더로 쓸 수 없습니다.');
  if (which === 'dest') await loadList(h); // 손상된 목록이면 여기서 알린다
  S[which] = h;
  if (which === 'dest') { S.data = { docs: [], removed: [] }; await kvSet('cache', S.data); }
  await kvSet(which, h);
  await connect(); say(''); render();
  if ($('#dlg').open) settings();
}

/* ---------- 동작 ---------- */
const docOf = id => S.data.docs.find(d => d.id === id);
const acts = {
  tab: t => { S.tab = t.dataset.v; render(); },
  scan, settings, reconnect: async () => { await reconnect(); if (S.ready && S.srcReady) scan(); },
  'pick-files': () => $('#file-input').click(),
  'pick-src': () => pick('src'), 'pick-dest': () => pick('dest'),
  start: async () => { localStorage.started = '1'; await reconnect(); if (S.srcReady) scan(); },
  keep: t => { S.keepNumber = t.checked; localStorage.keepNumber = t.checked ? '1' : '0'; },
  helper: t => { S.helper = t.checked; localStorage.helper = t.checked ? '1' : '0'; },
  done: t => change(t.dataset.doc, d => { const i = d.items.find(x => x.id === t.dataset.id); if (i) i.done = t.checked; }),
  doc: t => { S.docId = t.dataset.id; S.edit = null; renderDoc(); if (!$('#dlg').open) $('#dlg').showModal(); $('#dlg').scrollTop = 0; },
  close: () => $('#dlg').close(),
  open: t => openFolder(docOf(t.dataset.id)),
  file: t => openFile(docOf(t.dataset.id), t.dataset.v),
  month: t => { const [y, m] = S.month.split('-').map(Number); S.month = new Date(Date.UTC(y, m - 1 + +t.dataset.v, 1)).toISOString().slice(0, 7); render(); },
  day: t => { S.day = S.day === t.dataset.v ? '' : t.dataset.v; render(); },
  'toggle-done': () => { S.showDone = !S.showDone; render(); },
  include: t => run(() => listSource(S.src, S.dest), new Set([t.dataset.v])),
  edit: t => { S.edit = t.dataset.id; renderDoc(); $('#e-title')?.focus(); },
  'cancel-edit': () => { S.edit = null; renderDoc(); },
  'del-item': t => { S.edit = null; return change(S.docId, d => { d.items = d.items.filter(i => i.id !== t.dataset.id); }); },
  checked: () => change(S.docId, d => { d.checked = true; }),
  remove: async () => { if (!confirm('이 공문을 목록에서 뺄까요? 할 일도 함께 사라집니다. 정리된 파일은 남습니다.')) return;
    const id = S.docId; $('#dlg').close();
    await change(id, d => { S.data.removed.push(...d.files.map(f => f.id)); S.data.docs = S.data.docs.filter(x => x !== d); }); },
};
const BOXES = ['keep', 'helper', 'done'];
const act = async t => { try { await acts[t.dataset.act](t); } catch (e) { fail(e); if (t.type === 'checkbox') render(); } };
document.addEventListener('click', e => { const t = e.target.closest('[data-act]'); if (t && !BOXES.includes(t.dataset.act)) act(t); });
document.addEventListener('change', e => {
  if (BOXES.includes(e.target.dataset.act)) act(e.target);
  else if (e.target.id === 'file-input') { addFiles([...e.target.files]); e.target.value = ''; }
});
document.addEventListener('input', e => { if (e.target.id === 'q') { S.q = e.target.value; $('#rows').innerHTML = docRows(); } });
document.addEventListener('submit', e => {
  e.preventDefault();
  const v = Object.fromEntries(new FormData(e.target)), id = e.target.dataset.id;
  if (v.end && (!v.date || v.end <= v.date)) v.end = '';
  S.edit = null;
  change(S.docId, d => {
    const i = d.items.find(x => x.id === id);
    if (i) Object.assign(i, v, { guess: false, badDay: false }); else d.items.push({ ...v, id: crypto.randomUUID(), done: false, source: '' });
  }).catch(fail);
});
$('#dlg').addEventListener('close', () => { S.docId = null; S.edit = null; });

/* ---------- 끌어다 놓기 ---------- */
// 직접 고른 파일은 이름 형식이 달라도 공문으로 본다
const addFiles = files => files.length && run(async () => files.map(f => ({ name: f.name, getFile: async () => f })), new Set(files.map(f => f.name)));
const hasFiles = e => e.dataTransfer?.types.includes('Files');
addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); $('#drop').hidden = !S.ready; } });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('#drop').hidden = true; });
addEventListener('drop', e => { if (hasFiles(e)) { e.preventDefault(); $('#drop').hidden = true; addFiles([...e.dataTransfer.files]); } });

/* ---------- 시작 ---------- */
let lastAuto = 0;
const auto = () => { if (S.ready && S.srcReady && localStorage.started && !$('#dlg').open && Date.now() - lastAuto > 5000) { lastAuto = Date.now(); scan(); } };
addEventListener('focus', auto); // 공문을 내려받고 이 화면으로 돌아오면 자동 정리
if (supported) {
  try { S.src = (await kvGet('src')) || null; S.dest = (await kvGet('dest')) || null; await connect(); } catch (e) { fail(e); }
}
render(); auto();
