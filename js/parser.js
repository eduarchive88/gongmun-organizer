// 공문 해석기: 파일 이름과 본문 글자(좌표 포함)에서 문서 정보·기한·출장을 뽑는다.
// 브라우저 API를 쓰지 않는 순수 함수만 둔다. (tests/parser.test.mjs)

const nospace = s => s.replace(/\s+/g, '');
const pad = n => String(n).padStart(2, '0');
const DAYS = '일월화수목금토';
const weekday = iso => DAYS[new Date(iso + 'T00:00:00Z').getUTCDay()];

function makeIso(y, m, d) {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/* ---------- 파일 이름 ---------- */

/** 같은 파일을 다시 받을 때 붙는 " (1)"을 뗀다. */
export const stripCopyMark = name => name.replace(/\s\(\d{1,2}\)(?=\.[^.]+$)/, '');

/** K-에듀파인의 다른 저장 형식: "제목 [문서번호 (본문)]", "제목 (문서번호 (본문))", 앞에 "발신부서명_"이 붙기도 한다. */
function parseTail(base, ext) {
  const m = base.match(/^(.+?)\s*[[(]\s*([^[\]()]+?-\s*\d+)\s*\((본문|첨부[^()]*|시행문|문서정보)\)\s*([^[\]()]*)[\])]$/);
  if (!m) return null;
  const dept = m[1].match(/^([^_]{2,30}(?:청|과|실|원|부|교|센터|담당|단|국|관))_(.+)$/);
  const mark = nospace(m[3]);
  return { key: nospace(m[2]), mark, kind: mark === '본문' ? 'body' : 'attach', sender: (m[4] || dept?.[1] || '').trim(), title: (dept ? dept[2] : m[1]).trim(), ext };
}

/**
 * "(○○고등학교-4462 (본문) 경기도교육청 교육역량과) [제출] 제목.pdf" 를 나눈다.
 * 형식이 아니면 null.
 */
export function parseFileName(raw) {
  const name = stripCopyMark(raw.normalize('NFC'));
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const tail = parseTail(base, ext);
  if (tail) return tail;
  if (base[0] !== '(') return null;
  let depth = 0, end = -1;
  for (let i = 0; i < base.length; i++) {
    if (base[i] === '(') depth++;
    else if (base[i] === ')' && --depth === 0) { end = i; break; }
  }
  if (end < 0) return null;
  const m = base.slice(1, end).trim().match(/^(.+?-\s*\d+)\s*(?:\(([^()]*)\))?\s*(.*)$/);
  if (!m) return null;
  const mark = nospace(m[2] || '');
  return {
    key: nospace(m[1]),
    mark, // 파일 이름에 남길 구분: 본문, 첨부 등
    kind: !mark || mark.includes('본문') ? 'body' : 'attach',
    sender: m[3].trim(),
    title: base.slice(end + 1).trim() || base,
    ext,
  };
}

/** 윈도우 폴더·파일 이름으로 쓸 수 있게 다듬는다. */
export function safeName(s, max = 90) {
  let t = [...s.normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim()]
    .slice(0, max).join('').replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(t)) t = '_' + t;
  return t || '제목 없음';
}

/* ---------- 글자 조각 → 줄 ---------- */

/** pages: [[{x,y,w,h,s}]] (y는 위쪽이 큰 PDF 좌표) → [{page,y,h,segs:[{x,w,t}],t}] */
export function buildLines(pages) {
  const out = [];
  pages.forEach((items, page) => {
    const rows = [];
    for (const it of items.filter(i => i.s.trim()).sort((a, b) => b.y - a.y)) {
      const row = rows.at(-1);
      if (row && Math.abs(row.y - it.y) <= 3) row.items.push(it);
      else rows.push({ y: it.y, items: [it] });
    }
    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x);
      const segs = [];
      let right = 0, h = 0;
      for (const it of row.items) {
        const size = it.h || 10, gap = it.x - right, seg = segs.at(-1);
        h = Math.max(h, size);
        if (!seg || gap > size * 1.8) segs.push({ x: it.x, w: it.w, t: it.s });
        else { seg.t += (gap > size * 0.25 ? ' ' : '') + it.s; seg.w = it.x + it.w - seg.x; }
        right = it.x + it.w;
      }
      segs.forEach(s => { s.t = s.t.replace(/\s+/g, ' ').trim(); });
      out.push({ page, y: row.y, h, items: row.items, segs, t: segs.map(s => s.t).join(' ') });
    }
  });
  return out;
}

/* ---------- 날짜 ---------- */

const DATE = /(?<![\d.\-])(?:(20\d{2}|[’'‘`]\d{2})\s*[년.\-\/]\s*)?(1[0-2]|0?[1-9])\s*([월.\-\/])\s*(3[01]|[12]\d|0?[1-9])(?!\d)\s*([일.])?\s*(?:[(（]\s*([월화수목금토일])(?:요일)?\s*[)）])?/g;
const TIME = /(오전|오후)?\s*(\d{1,2})\s*(?::\s*(\d{2})|시\s*(?:(\d{1,2})\s*분|(반))?)/;

function readTime(s) {
  const m = s.match(TIME);
  if (!m) return '';
  let h = +m[2];
  if (m[1] === '오후' && h < 12) h += 12;
  if (m[1] === '오전' && h === 12) h = 0;
  return h < 24 ? `${pad(h)}:${m[3] || pad(m[5] ? 30 : +(m[4] || 0))}` : '';
}

/** 한 줄에서 날짜(기간 포함)를 찾는다. base: 연도를 짐작할 기준일 */
export function findDates(text, base) {
  const found = [];
  for (const m of text.matchAll(DATE)) {
    const [all, yy, mo, sep, dd, , wd] = m;
    const after = text.slice(m.index + all.length);
    const before = text.slice(0, m.index);
    if (/-\s*\d+\s*[(（]\s*$/.test(before)) continue; // 문서번호 뒤 날짜
    // 연도가 없으면 목차 번호·소수와 헷갈리므로 날짜라는 증거가 있을 때만
    if (!yy && !wd && sep !== '월' && !/^\s*(까지|[~∼〜～])/.test(after) && !/[~∼〜～]\s*$/.test(before)) continue;
    let iso;
    if (yy) iso = makeIso(yy.length === 4 ? +yy : 2000 + +yy.slice(1), +mo, +dd);
    else {
      const y = +base.slice(0, 4);
      const order = +mo < +base.slice(5, 7) - 2 ? [y + 1, y] : [y, y + 1];
      const opts = order.map(v => makeIso(v, +mo, +dd)).filter(Boolean);
      iso = (wd && opts.find(o => weekday(o) === wd)) || opts[0];
    }
    if (iso) found.push({ iso, start: m.index, stop: m.index + all.length, badDay: !!wd && weekday(iso) !== wd });
  }
  const out = [];
  for (let i = 0; i < found.length; i++) {
    const f = { ...found[i], end: '' }, next = found[i + 1];
    const rest = text.slice(f.stop);
    const dayOnly = rest.match(/^\s*[~∼〜～]\s*(3[01]|[12]\d|0?[1-9])\s*(?:일|\.)?\s*(?:[(（][월화수목금토일][)）]|(?=까지))/);
    if (next && next.iso >= f.iso && /^[^~∼〜～]{0,14}[~∼〜～]\s*$/.test(text.slice(f.stop, next.start))) {
      f.end = next.iso; f.stop = next.stop; f.badDay ||= next.badDay; i++;
    } else if (dayOnly) {
      const e = makeIso(+f.iso.slice(0, 4), +f.iso.slice(5, 7), +dayOnly[1]);
      if (e && e >= f.iso) { f.end = e; f.stop += dayOnly[0].length; }
    }
    f.time = readTime(text.slice(f.stop, f.stop + 16).split(/[,;]/)[0]);
    out.push(f);
  }
  return out;
}

/* ---------- 링크 ---------- */

const URLS = /(?<![\w@.\-\/])(?:https?:\/\/|www\.|(?=(?:[a-z0-9-]+\.)+(?:kr|com|net|org|gle|ly|me|io|gg|us|do|app|page|site|link|be|ai|co)\/[!-~]))[!-;=?-~]+/gi;

/** http(s) 주소만 돌려준다. 그 밖(javascript: 등)은 빈 문자열 */
export function cleanUrl(raw) {
  let u = String(raw).trim().replace(/[.,;:!'"]+$/, '');
  for (const [o, c] of ['()', '[]', '{}']) while (u.endsWith(c) && u.split(c).length > u.split(o).length) u = u.slice(0, -1).replace(/[.,;:!'"]+$/, '');
  if (!/^[a-z][a-z0-9+.\-]*:/i.test(u)) u = 'https://' + u;
  try { const p = new URL(u); return /^https?:$/.test(p.protocol) && p.hostname.includes('.') ? p.href : ''; } catch { return ''; }
}

/** 본문 줄의 주소와 문서에 심어진 링크(extra: [{page,y,url}])를 모은다. */
function findLinks(lines, extra) {
  const edge = Math.max(0, ...lines.map(l => { const s = l.segs.at(-1); return s.x + s.w; }));
  const found = [];
  const add = (raw, label, sure) => {
    const url = cleanUrl(raw);
    if (!url) return;
    const same = found.find(f => f.url === url || (sure && !f.sure && url.startsWith(f.url)));
    if (same) { if (sure) Object.assign(same, { url, sure }); return; }
    found.push({ url, label: label.replace(OUTLINE, '').replace(/[\s:：(（\[<→▶-]+$/, '').trim().slice(0, 60), sure });
  };
  lines.forEach((L, i) => {
    for (const seg of L.segs) for (const m of seg.t.matchAll(URLS)) {
      let raw = m[0];
      // 오른쪽 끝에서 잘린 주소는 다음 줄과 잇는다
      const next = lines[i + 1];
      if (m.index + raw.length === seg.t.length && edge - (seg.x + seg.w) < L.h * 1.2 && next?.page === L.page && next.segs.length === 1) {
        const more = next.t.match(/^[!-;=?-~]+/)?.[0] || '';
        if (more && !OUTLINE.test(next.t) && !/^https?:/i.test(more)) raw += more;
      }
      const before = seg.t.slice(0, m.index);
      add(raw, before.trim() ? before : (lines[i - 1]?.t || ''), false);
    }
  });
  for (const x of extra) {
    const L = lines.filter(l => l.page === x.page).sort((a, b) => Math.abs(a.y - x.y) - Math.abs(b.y - x.y))[0];
    if (L && Math.abs(L.y - x.y) <= L.h * 1.5) add(x.url, L.t.replace(URLS, ''), true);
  }
  return found.map(({ url, label }) => ({ url, label }));
}

/* ---------- 본문 ---------- */

const FLAG_NAMES = ['제출', '출장', '자료집계', '자체계획수립', '위원회심의', '교육과정반영', '자체연수', '의견조사'];
const OUTLINE = /^(?:\d{1,2}[.)]|[가-하][.)]|[(（](?:\d{1,2}|[가-하])[)）]|[①-⑳]|[-–•·○◦ㅇ□■※*▶])\s*/;
const REF_LINE = /^(?:\d{1,2}\.\s*)?(?:관\s*련|근\s*거)\s*(?:[:：]|$|근거)/;
const DUE = /기한|마감|까지|이내/;
const ASK = /제출|신청|회신|등록|접수|모집|응모|입력|보고|응답|참여/;
const WHEN = /일시|일자|날짜|일정|기간|개최|시간/;
const SPAN = /(운영|사업|적용|교육|연수|활동|전시|행사|근무|계약)기간/;
const ONLINE = /온라인|비대면|원격|줌|zoom|유튜브|youtube|웨비나|화상/i;
const MEET = /출장|참석|연수|협의회|설명회|워크숍|워크샵|회의|대회|간담회|포럼|컨설팅|박람회|교육/;

const center = s => s.x + s.w / 2;
const nearest = (segs, x) => segs.reduce((a, b) => (Math.abs(center(b) - x) < Math.abs(center(a) - x) ? b : a));
const noTag = t => t.replace(/^(?:\s*[\[【(（][^\]】)）]{1,12}[\]】)）])+\s*/, '').trim() || t;
const topic = t => noTag(t).replace(/\s*(?:안내|알림|요청|통보|송부|협조)(?:\s*(?:안내|알림|요청))*\s*$/, '').trim() || t;

function labelOf(text) {
  const m = text.replace(OUTLINE, '').match(/^([^:：]{1,16}?)\s*[:：]/);
  return m && !/\d\s*$/.test(m[1]) ? nospace(m[1]) : '';
}

/** 날짜가 표 안에 있으면 머리글 줄을 찾는다. */
function tableHeader(lines, i, seg) {
  for (let j = i - 1; j >= 0 && j >= i - 14; j--) {
    const L = lines[j];
    if (L.page !== lines[i].page) break;
    if (L.segs.length < 2) continue;
    const cell = nearest(L.segs, center(seg));
    const key = nospace(cell.t);
    if (key.length <= 12 && !/\d/.test(key) && (DUE.test(key) || WHEN.test(key)) &&
        Math.abs(center(cell) - center(seg)) < Math.max(cell.w, seg.w)) return { line: L, j, cell, key };
  }
  return null;
}

/** 표에서 날짜와 같은 행, 주어진 머리글 열의 글자 */
function tableCell(lines, i, head, want) {
  const col = head.line.segs.find(s => s !== head.cell && want.test(nospace(s.t)));
  if (!col) return '';
  const inCol = L => L.segs.filter(s => nearest(head.line.segs, center(s)) === col).map(s => s.t);
  const same = inCol(lines[i]);
  if (same.length) return same.join(' ');
  return lines.filter((L, j) => j > head.j && L.page === lines[i].page && Math.abs(L.y - lines[i].y) <= L.h * 1.7)
    .flatMap(inCol).join(' ');
}

/** 업무 표시 표의 머리글 위치. 칸이 좁아 붙어 보일 수 있어 글자 단위로 계산한다. */
function flagColumns(line) {
  const chars = line.items.flatMap(it => [...it.s].map((c, i, a) => ({ c, x: it.x + it.w * i / a.length, w: it.w / a.length }))).filter(c => c.c.trim());
  const text = chars.map(c => c.c).join('');
  return FLAG_NAMES.filter(n => text.includes(n)).map(t => {
    const i = text.indexOf(t), last = chars[i + t.length - 1];
    return { t, x: chars[i].x, w: last.x + last.w - chars[i].x };
  });
}

const numbered = (all, word) => {
  const m = all.match(new RegExp(word + '\\s+(\\S[^()]{0,40}?-\\s*\\d+)\\s*\\(\\s*(20\\d{2})\\s*\\.\\s*(\\d{1,2})\\s*\\.\\s*(\\d{1,2})'));
  return m ? { no: nospace(m[1]), date: makeIso(+m[2], +m[3], +m[4]) || '' } : { no: '', date: '' };
};

/** @param pages 글자 조각  @param today 시행일을 못 찾을 때의 기준일(YYYY-MM-DD) */
export function parseDocument(pages, today) {
  const lines = buildLines(pages);
  const all = lines.map(l => l.t).join('\n');
  const issued = numbered(all, '시행'), received = numbered(all, '접수');
  const base = issued.date || received.date || today;

  // 제목 (여러 줄일 수 있음)
  let ti = lines.findIndex(l => /^제\s*목\s*\S/.test(l.t));
  let title = '', from = 0;
  if (ti >= 0) {
    title = lines[ti].t.replace(/^제\s*목\s*[:：]?\s*/, '');
    from = ti + 1;
    while (from < lines.length && from <= ti + 2 && !OUTLINE.test(lines[from].t) &&
           lines[from].segs[0].x > lines[ti].segs[0].x + 15 && lines[from].page === lines[ti].page) title += ' ' + lines[from++].t;
  }

  // 업무 표시 표 (제출·출장 …에 ○)
  const flagAt = lines.findIndex(l => FLAG_NAMES.filter(n => nospace(l.t).includes(n)).length >= 4);
  const flags = [];
  if (flagAt >= 0) {
    const cols = flagColumns(lines[flagAt]);
    for (const L of lines.slice(flagAt + 1, flagAt + 4)) {
      if (L.page !== lines[flagAt].page) break;
      for (const it of L.items) if (/^\s*[○◯〇●◎√✓✔OoVv]\s*$/.test(it.s)) flags.push(nearest(cols, center(it)).t);
    }
  }

  // 본문 끝: 업무 표시 표, 결재·발신 정보
  let to = lines.findIndex((l, i) => i >= from && /^(수신자\s|협조자|시행\s+\S+.*\()/.test(l.t));
  if (to < 0) to = lines.length;
  if (flagAt >= from) to = Math.min(to, flagAt);
  let body = lines.slice(from, to).filter(l => !/^본\s*문서는/.test(l.t) &&
    !/^\S{2,16}(교육감|교육장|학교장|장관|원장|관장|센터장|이사장|총장)(\s*\(?직인.*)?$/.test(l.t));
  const at = body.findIndex(l => /^붙\s*임/.test(l.t));
  const attachText = at >= 0 ? body.slice(at) : [];
  if (at >= 0) body = body.slice(0, at);

  const bodyText = body.map(l => l.t).join('\n');
  const hasTable = flagAt >= 0;
  const tripMark = flags.includes('출장');
  const tripWord = /출장\s*(조치|처리|신청|가능|명령|으로|을|협조|바랍)/.test(bodyText);

  // 핵심 항목·유의 사항
  const fields = [], notes = [];
  let open = null;
  for (const L of body) {
    if (REF_LINE.test(L.t)) { open = null; continue; }
    if (/^※/.test(L.t)) { notes.push(L.t.replace(/^※\s*/, '')); open = null; continue; }
    const k = L.segs.length === 1 || OUTLINE.test(L.t) ? labelOf(L.t) : '';
    if (k) { fields.push(open = { k, v: L.t.replace(/^[^:：]*[:：]\s*/, '') }); continue; }
    if (open && !OUTLINE.test(L.t) && L.segs.length === 1) open.v = `${open.v} ${L.t}`.trim(); else open = null;
  }

  // 기한·출장·일정
  const items = [];
  let inRef = false;
  body.forEach((L, i) => {
    if (REF_LINE.test(L.t)) inRef = true; else if (OUTLINE.test(L.t)) inRef = false;
    if (inRef) return;
    for (const seg of L.segs) for (const d of findDates(seg.t, base)) {
      if ((d.end || d.iso) < base) continue; // 시행일 이전은 배경 설명
      const head = tableHeader(body, i, seg);
      const label = labelOf(L.t) || (L.segs.length > 1 && !head ? nospace(L.segs[0].t) : '');
      const ctx = `${label} ${head?.key || ''}`;
      const after = seg.t.slice(d.stop, d.stop + 22);
      const place = (head && tableCell(body, i, head, /장소/)) ||
        (body.slice(Math.max(0, i - 4), i + 7).map(l => l.t.replace(OUTLINE, '').match(/^장\s*소\s*[:：]?\s*(.+)$/)?.[1]).find(Boolean) || '');
      const online = ONLINE.test(place) || (!place && ONLINE.test(title));

      let type;
      if (!SPAN.test(ctx) && (DUE.test(ctx) || /^[^~]{0,12}(까지|이내|한\s)/.test(after) || (ASK.test(ctx) && !/행사|대회일/.test(ctx)))) type = 'submit';
      else if ((WHEN.test(ctx) || place) && !online && (tripMark || tripWord || (!hasTable && place && MEET.test(title + bodyText)))) type = 'trip';
      else type = 'event';

      const cell = head && tableCell(body, i, head, /자료|서류|내용|구분|항목|대상|과정|행사|명$/);
      let name;
      if (cell) name = cell;
      else if (type === 'submit') {
        const verb = (ctx + seg.t).match(/제출|회신|신청|등록|입력|응답|참여|보고|집행/)?.[0] || '마감';
        // "참석자 명단을 5. 8.까지 제출" / "5. 8.까지 참석자 명단을 제출"
        const obj = seg.t.slice(0, d.start).replace(OUTLINE, '').match(/(?:^|[,.]\s*)([^,.:：]{2,30})[을를]\s*$/)?.[1] ||
          seg.t.slice(d.stop).match(/^\s*(?:\d{1,2}:\d{2}\s*)?까지\s+([^,.:：]{2,30}?)[을를]\s*(?:제출|회신|입력|등록)/)?.[1];
        const t = obj ? obj.trim() : topic(title || '공문');
        name = t.endsWith(verb) ? t : `${t} ${verb}`;
      } else if (type === 'trip') name = topic(title || '출장');
      else name = `${topic(title || '일정')}${label ? ` (${label})` : ''}`;

      items.push({ type, title: name, date: d.iso, end: d.end, time: d.time, place: type === 'submit' ? '' : place.slice(0, 60),
        source: L.t, guess: type === 'trip' && !tripMark && !tripWord, badDay: d.badDay, fromCell: !!cell });
    }
  });
  const kept = [];
  for (const it of items) {
    const due = x => x.end || x.date;
    const same = kept.find(k => k.type === it.type && due(k) === due(it) && (k.title === it.title || (it.type === 'submit' && !(k.fromCell && it.fromCell))));
    if (!same) kept.push(it);
    else if (it.fromCell && !same.fromCell) Object.assign(same, it);
  }
  kept.forEach(k => delete k.fromCell);

  const missing = [];
  const has = t => kept.some(k => k.type === t);
  if (!has('submit') && (flags.includes('제출') || /(제출|회신|신청)하여\s*주/.test(bodyText))) missing.push('제출 기한');
  if (!has('trip') && (tripMark || tripWord)) missing.push('출장 날짜');

  const senderLine = ti > 0 ? lines.slice(0, ti).find(l => l.segs.length === 1 && !/^(수신|\(경유)/.test(l.t) && /(청|학교|부|원|관|센터|회|단|시|도|군|구)$/.test(l.t)) : null;
  return {
    title, sender: senderLine?.t || '', docNo: issued.no, issued: issued.date, recvNo: received.no, received: received.date,
    phone: all.match(/전화\s*(0\d{1,2}[-)]\s*\d{3,4}-\d{4})/)?.[1] || '',
    open: all.match(/\/\s*((?:비공개|부분\s*공개|대국민\s*공개|공개)\s*(?:\([\d,\s]+\))?)/)?.[1] || '',
    links: findLinks([...body, ...attachText], pages.flatMap((p, page) => (p.links || []).map(l => ({ ...l, page })))),
    flags, fields, notes, items: kept, missing,
    text: [...body, ...attachText].map(l => l.t).join('\n'),
    readable: nospace(all).length > 30,
  };
}
