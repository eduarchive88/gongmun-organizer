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

const DATE = /(?<![\d.\-])(?:(20\d{2}|[’'‘`]\s?\d{2}|2\d(?=\s*\.\s*(?:1[0-2]|0?[1-9])\s*\.\s*(?:3[01]|[12]\d|0?[1-9])(?!\d)))\s*[년.\-\/]\s*)?(1[0-2]|0?[1-9])\s*([월.\-\/])\s*(3[01]|[12]\d|0?[1-9])(?!\d)\s*([일.])?\s*(?:[(（]\s*([월화수목금토일])(?:요일)?\s*[)）])?/g;
const TIME = /(오전|오후)?\s*(\d{1,2})\s*(?::\s*(\d{2})|시(?!간)\s*(?:(\d{1,2})\s*분|(반))?)/;

const RANGE = /^(?:[^~∼〜～]{0,14}[~∼〜～]\s*\.?|\s*(?:\d{1,2}(?::\d{2}|시))?\s*부터)\s*$/; // 두 날짜 사이가 이러면 한 기간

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
    if (yy) iso = makeIso(yy.length === 4 ? +yy : 2000 + +yy.slice(-2), +mo, +dd);
    else {
      // "8. 2. ~ 10. 21."의 끝 날짜는 시작 날짜 뒤에서 찾는다
      const p = found.at(-1), tied = p && RANGE.test(text.slice(p.stop, m.index));
      const y = +(tied ? p.iso : base).slice(0, 4);
      const order = tied ? [y, y + 1].filter(v => (makeIso(v, +mo, +dd) || '') >= p.iso) : +mo < +base.slice(5, 7) - 2 ? [y + 1, y] : [y, y + 1];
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
    if (next && next.iso >= f.iso && RANGE.test(text.slice(f.stop, next.start))) {
      f.end = next.iso; f.stop = next.stop; f.badDay ||= next.badDay; i++;
    } else if (dayOnly) {
      const e = makeIso(+f.iso.slice(0, 4), +f.iso.slice(5, 7), +dayOnly[1]);
      if (e && e >= f.iso) { f.end = e; f.stop += dayOnly[0].length; }
    }
    const tail = text.slice(f.stop, f.stop + 32).replace(/^\s*,\s*/, ' ').split(/[,;]/)[0];
    f.time = readTime(tail.slice(0, 16));
    // "09:00 ~ 18:00"이면 끝나는 시각도 함께
    f.until = f.time && tail.match(/^[^~∼〜～]{3,12}[~∼〜～](.+)/)?.[1] ? readTime(tail.match(/[~∼〜～](.+)/)[1]) : '';
    // "12. 2.(수) ~ 모집 완료 시까지"처럼 끝나는 날이 정해지지 않은 기간
    const openEnd = !f.end && text.slice(f.stop).match(/^\s*(?:\d{1,2}:\d{2}\s*)?[~∼〜～]\s*(?!\s*(?:오전|오후)?\s*\d{1,2}\s*(?::|시|일|\.))([가-힣][^.,;※(]{0,24})?/);
    f.open = openEnd ? text.slice(f.start, f.stop + openEnd[0].length).trim() : '';
    out.push(f);
  }
  return out;
}

/* ---------- 링크 ---------- */

const URLS = /(?<![\w@.\-\/])(?:https?:\/\/|www\.|(?=(?:[a-z0-9-]+\.)+(?:kr|com|net|org|gle|ly|me|io|gg|us|do|app|page|site|link|be|ai|co)\/[!-~]))[!-;=?-~]+/gi;

/** 주소 뒤에 붙은 글자를 뗀다. "(https://a.kr/)-연수"의 ")-"처럼 짝이 없는 닫는 괄호부터는 주소가 아니다. */
function trimUrl(raw) {
  const pair = { ')': '(', ']': '[', '}': '{' }, open = [];
  let u = raw;
  for (let i = 0; i < u.length; i++) {
    if ('([{'.includes(u[i])) open.push(u[i]);
    else if (pair[u[i]] && open.pop() !== pair[u[i]]) { u = u.slice(0, i); break; }
  }
  return u.replace(/[.,;:!'"([{]+$/, '');
}

/** http(s) 주소만 돌려준다. 그 밖(javascript: 등)은 빈 문자열 */
export function cleanUrl(raw) {
  let u = trimUrl(String(raw).trim());
  if (!/^[a-z][a-z0-9+.\-]*:/i.test(u)) u = 'https://' + u;
  try { const p = new URL(u); return /^https?:$/.test(p.protocol) && p.hostname.includes('.') && !p.username ? p.href : ''; } catch { return ''; }
}

const linkName = t => {
  const s = t.replace(OUTLINE, '').replace(/[(（][^()（）]*(?:[)）]|$)/g, ' ').replace(/^\s*[)）]\s*/, '').replace(/\s+/g, ' ').replace(/^\s*[(（]/, '').replace(/[\s:：(（\[<→▶☞➔➜‘'"-]+$/, '');
  return (s.match(/[:：]\s*(\S.*)$/)?.[1] || s).replace(/^[‘'"\s]+/, '').trim().slice(-40).trim();
};

/** groups: 이어지는 줄 묶음(본문, 표의 칸). extra: 문서에 심어진 링크 [{page,y,url}] */
function findLinks(groups, extra) {
  const found = [], key = u => u.replace(/^https?:/, '');
  for (const { lines, label: cellLabel } of groups) {
    const edge = Math.max(0, ...lines.map(l => { const s = l.segs.at(-1); return s.x + s.w; }));
    lines.forEach((L, i) => {
      for (const seg of L.segs) for (const m of seg.t.matchAll(URLS)) {
        let raw = m[0];
        // 오른쪽 끝에서 잘린 주소는 다음 줄과 잇는다
        const next = lines[i + 1];
        if (trimUrl(raw).length === raw.length && m.index + raw.length === seg.t.length && edge - (seg.x + seg.w) < L.h * 1.2 && next?.page === L.page && next.segs.length === 1) {
          const more = next.t.match(/^[!-;=?-~]+/)?.[0] || '';
          if (more && !OUTLINE.test(next.t) && !/^https?:/i.test(more)) raw += more;
        } else if (/^[가-힣]/.test(seg.t.slice(m.index + raw.length))) raw = raw.replace(/-+$/, '');
        const url = cleanUrl(raw), before = seg.t.slice(0, m.index);
        if (url && !found.some(f => key(f.url) === key(url))) found.push({ url, label: linkName(before.trim() ? before : cellLabel || lines[i - 1]?.t || ''), page: L.page, y: L.y, h: L.h });
      }
    });
  }
  const all = groups.flatMap(g => g.lines);
  for (const x of extra) {
    const url = cleanUrl(x.url);
    if (!url || found.some(f => key(f.url) === key(url))) continue;
    const near = o => o.page === x.page && Math.abs(o.y - x.y) <= o.h * 1.5;
    const cut = found.find(f => near(f) && (f.url.startsWith(url) || url.startsWith(f.url)));
    if (cut) { if (url.length > cut.url.length) cut.url = url; continue; } // 한쪽이 잘린 같은 주소
    const L = all.filter(near).sort((a, b) => Math.abs(a.y - x.y) - Math.abs(b.y - x.y))[0];
    if (L) found.push({ url, label: linkName(L.t.replace(URLS, '').replace(/\s*※.*$/, '')), page: x.page, y: x.y, h: L.h });
  }
  // 이름이 비었거나 문장이면 앞줄까지 보고 짧은 이름을 붙인다
  const naming = f => {
    if (f.label && f.label.length <= 24 && !/바랍|통해|통한|아래|^에/.test(f.label)) return f.label;
    const up = all.filter(o => o.page === f.page && o.y >= f.y - 2 && o.y - f.y < 90).sort((a, b) => a.y - b.y);
    const item = up.findIndex(o => OUTLINE.test(o.t)), L = up.slice(0, item < 0 ? undefined : item + 1).map(o => o.t).join(' '); // 그 주소가 딸린 항목까지만
    const m = `${f.label} ${L}`.match(/신청|설문|응답|의견\s*조사|만족도/)?.[0];
    return m ? (m === '신청' ? '신청 링크' : '설문 링크') : f.label.length <= 24 && !/^에|바랍|아래/.test(f.label) ? f.label : '';
  };
  return found.map(f => ({ url: f.url, label: naming(f) }));
}

/* ---------- 본문 ---------- */

/** 해석 방법이 좋아지면 올린다. 예전에 정리한 공문을 이 번호로 가려 다시 읽는다. */
export const PARSER = 3;

const FLAG_NAMES = ['제출', '연수신청', '출장', '자료집계', '데이터취합', '자체계획수립', '위원회심의', '교육과정반영', '자체연수', '의견조사'];
const OUTLINE = /^(?:\d{1,2}[.)]|[가-하][.)]|[(（](?:\d{1,2}|[가-하])[)）]|[①-⑳]|[-–•·∙○◦ㅇ□■▪❍❏◆◇◎●▣▢☐※*▶▷►➤☞√\uE000-\uF8FF])\s*/;
const LEVELS = [/^\d{1,2}\./, /^[가-하]\./, /^\d{1,2}\)/, /^[가-하]\)/, /^[(（]\d/, /^[(（][가-하]/, /^[①-⑳]/, /^[□■▣▢◆◇◎●❏]/, /^[○◦ㅇ❍▶▷►➤☞√\uE000-\uF8FF]/, /^[-–•·∙▪※*]/];
const REF_LINE = /^(?:\d{1,2}\.\s*)?(?:관\s*련|근\s*거)\s*(?:[:：]|$|근거)/;
const DUE = /기한|마감|까지|이내/;
const ASK = /제출|신청|회신|등록|접수|모집|응모|입력|응답|지원서|수요조사|지원기한|지원마감|지원접수|공모(?!전)|설문|조사기|의견수렴기|(?:입금|납부)기/;
const DO_ASK = /(?:제출|회신|신청|등록|입력|응답|응모|참여|보고)(?:하|해|바랍|바람|요망|요청|할|$)/;
// 이쪽에서 내는 것이 아니라 결과를 알려 오거나 심사하는 날
const RESULT = /발표|심사|면접|추첨|검토|교부|지급|결과\s*(?:안내|통보|알림|공지)|개별\s*통보|보고회|선정\s*(?:결과|통보|안내|일)/;
const WHEN = /일시|일자|날짜|일정|기간|개최|시간|^기간$/;
const PLAIN = /^(?:일시|일자|날짜|일정|기간|시간|기한|마감|마감일|기일)(?:[\/·,및]장소)?$/; // 무엇의 날짜인지는 위 제목을 봐야 안다
const SURVEY = /설문|조사/;
const BLAND = /^(?:행사|사업|교육|연수|운영|세부|주요|추진|기타)?\s*(?:개요|안내|사항|내용|일정|계획)$|^(?:대상|행사명|비고)$|바랍|다음|아래/; // 위 제목이 이러면 무엇인지 알려 주지 못한다
const SHOW = /연주회|음악회|공연|콘서트|축제|이벤트/;
const NOTICE = /^[^~]{0,14}?(?:이후\s*)?[^,.]{0,24}?(공문|문자|메[시세]지|명단|결과)[^,.]{0,14}?(발송|안내|전송|통보|공개|공지|게시)/;
const SPAN = /(운영|사업|적용|교육|연수|활동|전시|행사|근무|계약|파견|집행)기간/;
const ONLINE = /온라인|비대면|원격|줌|zoom|유튜브|youtube|웨비나|화상/i;
const MEET = /출장|참석|참관|연수|협의회|설명회|워크숍|워크샵|회의|대회|간담회|포럼|컨설팅|박람회|공유회|발표회|보고회|나눔회|공청회|토론회|강연|세미나|심포지엄|콘퍼런스|컨퍼런스|EXPO|페스타|FESTA|페스티벌|라운드테이블/i;
const SERIAL = /^(?:순|순번|연번|번호|no\.?|구분)$/i;

const center = s => s.x + s.w / 2;
const nearest = (segs, x) => segs.reduce((a, b) => (Math.abs(center(b) - x) < Math.abs(center(a) - x) ? b : a));
const noTag = t => t.replace(/^(?:\s*[\[【(（][^\]】)）]{1,24}[\]】)）])+\s*/, '').trim() || t;
const topic = t => {
  const cut = v => v.replace(/(\S)\s*[(（](?:재발송|재안내|수정|연장|긴급|추가)[)）]\s*$/, '$1')
    .replace(/\s*(?:안내|알림|협조)\s*([(（][^()（）]{1,8}[)）])\s*$/, '$1')
    .replace(/(?:\s*안내\s*및\s*(?:참여|참석|참가|신청|모집)(?=\s*(?:협조|요청|홍보|안내|$))|\s*(?:및|,|·)?\s*(?:안내|알림|요청|통보|송부|홍보\s*협조|협조|홍보|시행|(?:기간\s*)?연장)(?:의\s*건|드림)?)+\s*$/, '')
    .replace(/(\S)\s*개최(?:\s*및\s*(?:참여|참석|참가))?\s*$/, '$1').trim();
  const bare = cut(noTag(t));
  return bare.length > 3 ? bare : cut(t) || t; // "[○○ 공모전] 홍보 협조 요청"은 괄호 안이 이름이다
};
/** "사 업 명"처럼 벌려 쓴 글자만 붙이고 보통 띄어쓰기는 살린다 */
const tidy = s => (/^\S(?:\s+\S)+$/.test(s.trim()) ? nospace(s) : s.replace(/\s+/g, ' ').trim());

function labelText(text) {
  const p = text.replace(OUTLINE, '').match(/^[(（\[【<]\s*([^)）\]】>:：]{2,16}?)\s*[)）\]】>]\s*[:：]?\s*(?=\S)/); // "○ (운영일정) 2026. …"
  if (p && !/\d/.test(p[1]) && OUTLINE.test(text)) {
    const more = text.replace(OUTLINE, '').slice(p[0].length).match(/^([^:：\d]{2,32}?)\s*[:：]\s*\d/)?.[1]; // "(담당자) 학생 등록: 12. 28. ~"
    return tidy(more ? (more.startsWith(p[1]) ? more : `${p[1]} ${more}`) : p[1]);
  }
  const m = text.replace(OUTLINE, '').match(OUTLINE.test(text) ? /^([^:：]{1,32}?)\s*[:：]/ : /^([^:：]{1,20}?)\s*[:：]/);
  return m && !/\d\s*$/.test(m[1]) && !/https?$/i.test(m[1]) ? tidy(m[1]) : '';
}

/** 줄 끝에서 잘린 낱말이면 붙이고, 아니면 띄운다. ("완" + "료시", "안내와" + "홍보에") PDF에는 띄어쓰기 여부가 남지 않아 짐작한다. */
const LONE = /^(?:및|등|중|수|각|귀|이|그|본|전|후|더|총|또|별|내|외|시|명|부|건|개|회|차|년|월|일|것|바|때|곳|위|제|약|단)$/;
function glue(a, b, corpus) {
  const x = a.match(/([가-힣]+)$/)?.[1], y = b.match(/^([가-힣]+)/)?.[1];
  if (!x || !y) return /[(（‘“「『\[]$/.test(a) || /^[)）’”」』\],.]/.test(b) || (/\d$/.test(a) && /^[년월일시분명]/.test(b)) ? a + b : `${a} ${b}`;
  const word = (x + y).slice(0, x.length + Math.min(y.length, 2));
  const cut = (x.length === 1 && !LONE.test(x)) || (y.length === 1 && !LONE.test(y)) || (corpus && x.length + y.length > 2 && corpus.includes(word) && !corpus.includes(`${x} ${y.slice(0, 2)}`));
  return cut ? a + b : `${a} ${b}`;
}

/* 표: 칸 좌표를 아는 경우 */

/** 옆 칸이 있는 칸만 표로 보고 {lines(표를 뺀 줄), tables} 로 나눈다. */
function splitTables(pages, corpus) {
  const free = [], tables = [];
  pages.forEach((items, page) => {
    const boxes = (items.cells || []).map(([x0, y0, x1, y1]) => ({ page, x0, y0, x1, y1, items: [] }));
    const rest = [];
    for (const it of items) {
      const x = it.x + it.w / 2, y = it.y + 3;
      const box = boxes.filter(c => c.x0 <= x && x <= c.x1 && c.y0 <= y && y <= c.y1)
        .sort((a, b) => (a.x1 - a.x0) * (a.y1 - a.y0) - (b.x1 - b.x0) * (b.y1 - b.y0))[0];
      if (box) box.items.push(it); else rest.push(it);
    }
    const used = boxes.filter(c => c.items.some(i => i.s.trim()));
    const touch = (a, b) => a.x0 < b.x1 + 3 && b.x0 < a.x1 + 3 && a.y0 < b.y1 + 3 && b.y0 < a.y1 + 3;
    const seen = new Set();
    for (const c of used) {
      if (seen.has(c)) continue;
      const group = [c]; seen.add(c);
      for (const g of group) for (const o of used) if (!seen.has(o) && touch(g, o)) { seen.add(o); group.push(o); }
      if (group.some(a => group.some(b => a !== b && beside(a, b)))) {
        for (const g of group) { g.lines = buildLines([g.items]).map(l => ({ ...l, page })); g.t = g.lines.map(l => l.t).reduce((a, b) => (a ? glue(a, b, corpus) : b), '').trim(); }
        tables.push({ page, y: Math.max(...group.map(g => g.y1)), cells: group });
      } else rest.push(...group.flatMap(g => g.items));
    }
    free[page] = rest;
  });
  return { lines: buildLines(free), tables };
}
const beside = (a, b) => Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > Math.min(a.y1 - a.y0, b.y1 - b.y0) * 0.5 && (a.x1 <= b.x0 + 3 || b.x1 <= a.x0 + 3);
const above = (a, b) => a.y0 >= b.y1 - 3 && a.x0 < (b.x0 + b.x1) / 2 && (b.x0 + b.x1) / 2 < a.x1; // a가 b의 위

/** 날짜가 든 칸이 무엇의 날짜인지: {label, name, place} */
function cellContext(table, c) {
  const top = Math.max(...table.cells.map(x => x.y1));
  const headOf = x => table.cells.find(h => h !== x && h.y1 > top - 3 && above(h, x));
  const row = table.cells.filter(x => x !== c && beside(x, c)).sort((a, b) => a.x0 - b.x0);
  const head = nospace(headOf(c)?.t || '');
  const isHead = head.length <= 14 && (DUE.test(head) || WHEN.test(head) || ASK.test(head)) && !/\d{2}/.test(head);
  const dated = t => findDates(t, '2026-01-01').length > 0 || /\d\s*월|20\d{2}\s*\./.test(t);
  let left = row.filter(x => x.x1 <= c.x0 + 3 && !dated(x.t) && /[가-힣a-z]/i.test(x.t)).at(-1);
  // 왼쪽도 날짜면 나란한 일정표이므로 위 칸이 이름이다
  if (!isHead && row.some(x => dated(x.t)) && head && !(left && /^비고$/.test(head)) && !dated(headOf(c).t)) left = headOf(c);
  const placeCell = isHead && row.find(x => /장소/.test(headOf(x)?.t || '') || table.cells.some(h => /^\S{0,4}장소$/.test(nospace(h.t)) && above(h, x)));
  const placeKey = table.cells.find(x => /^(?:장소|개최장소|연수장소|교육장소)$/.test(nospace(x.t)));
  const place = placeCell?.t || (!isHead && placeKey && table.cells.filter(x => beside(x, placeKey) && x.x0 >= placeKey.x1 - 3).sort((a, b) => a.x0 - b.x0)[0]?.t) || '';
  // 시각이 다른 칸에 있으면 가장 이른 것
  const time = row.filter(x => /^시간$/.test(nospace(headOf(x)?.t || ''))).sort((a, b) => b.y1 - a.y1).map(x => readTime(x.t)).find(Boolean) || '';
  if (/^비고$/.test(head) && /\d\s*[.일]\s*(?:[(（].[)）])?\s*(?!까지)[가-힣]{3}/.test(c.t)) return { label: '', name: '', place: '', time, bare: true }; // "1. 8. 계획 확정"처럼 칸 안에 이름이 있다
  if (/^비고$/.test(head) && (!left || left === headOf(c))) return { label: '', name: '', place: '', time, bare: true };
  if (!isHead) return { time, label: left && left.t.length <= 20 ? tidy(left.t) : '', name: left && left.t.length > 20 ? left.t : '', place };
  const isName = x => { if (dated(x.t)) return false; const h = nospace(headOf(x)?.t || ''); return /[가-힣a-z]/i.test(x.t) && !SERIAL.test(h.replace('구분', '')) && !/장소|비고|방법|제출처|대상자?$|인원|차시|시간/.test(h); };
  const names = row.filter(x => x.x1 <= c.x0 + 3 && isName(x));
  // 같은 열에 여러 칸이면 나열, 다른 열이면 큰 갈래 - 작은 갈래
  const name = (names.length ? names : row.filter(isName).slice(0, 1)).sort((a, b) => a.x0 - b.x0 || b.y1 - a.y1)
    .reduce((t, x, i, a) => t + (i ? (Math.abs(a[i - 1].x0 - x.x0) < 3 ? ', ' : ' - ') : '') + x.t, '');
  return { label: tidy(headOf(c).t), name, place, time };
}

/* 표: 칸 좌표를 모르는 경우 글자 위치로 짐작 */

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

/** 업무 표시 표의 머리글 위치. 칸이 좁아 붙어 보일 수 있어 글자 단위로 계산한다. 모르는 칸 이름도 한 칸으로 센다. */
function flagColumns(line) {
  const chars = line.items.flatMap(it => [...it.s].map((c, i, a) => ({ c, x: it.x + it.w * i / a.length, w: it.w / a.length }))).filter(c => c.c.trim());
  const text = chars.map(c => c.c).join('');
  const names = [...FLAG_NAMES].sort((a, b) => b.length - a.length).join('|');
  return [...text.matchAll(new RegExp(`${names}|(?:(?!${names}).)+`, 'g'))].map(m => {
    const first = chars[m.index], last = chars[m.index + m[0].length - 1];
    return { t: m[0], x: first.x, w: last.x + last.w - first.x };
  });
}

const YMD = '(20\\d{2})\\s*\\.\\s*(\\d{1,2})\\s*\\.\\s*(\\d{1,2})';
const numbered = (text, word) => {
  const m = text.match(new RegExp(word + '\\s+([^()\\n]{0,45}?)\\s*\\(\\s*' + YMD));
  return m ? { no: /-\s*\d+$/.test(m[1]) ? nospace(m[1]) : '', date: makeIso(+m[2], +m[3], +m[4]) || '' } : { no: '', date: '' };
};
/** 시행일을 못 찾을 때: 결재일, 발신일 */
const signedOn = all => {
  const m = all.match(new RegExp('(?:전결|대결)\\s*' + YMD)) || all.match(new RegExp('(?:발신일|발송일|시행일|문서일)자?\\s*[:：]?\\s*' + YMD));
  return m ? makeIso(+m[1], +m[2], +m[3]) || '' : '';
};
/** 그래도 모르면 본문에 연도까지 적힌 마지막 날짜와 오늘 가운데 이른 날의 넉 달 전으로 잡는다. 지난 공문도 비지 않는다. */
const guessBase = (all, today) => {
  const last = findDates(all, today).filter(d => /20\d{2}/.test(all.slice(d.start, d.start + 5))).map(d => d.end || d.iso).sort().at(-1);
  return new Date(Date.parse(last && last < today ? last : today) - 120 * 864e5).toISOString().slice(0, 10);
};

const ONLY_DATE = /^20\d{2}\s*[.년]\s*\d{1,2}\s*[.월]\s*\d{1,2}\s*[.일]?$/;

/** 오른쪽 끝에서 넘어간 줄을 한 문단으로 잇는다. ("2026. 5." / "15.(금)까지 제출") */
function joinLines(lines, whole, corpus) {
  const right = L => { const s = L.segs.at(-1); return s.x + s.w; };
  const edge = Math.max(0, ...lines.map(right)), out = [];
  for (const L of lines) {
    const p = out.at(-1);
    const cutDate = p && /\d\s*\.\s*$/.test(p.t) && /^\d{1,2}\s*\.?\s*(?:[(（][월화수목금토일]|까지)/.test(L.t);
    if (p && !whole && edge > 400 && p.segs.length === 1 && L.segs.length === 1 && edge - p.right < 100 && (cutDate || !(OUTLINE.test(L.t) || labelText(L.t) || /^붙\s*임/.test(L.t)))) {
      const t = glue(p.t, L.t, corpus);
      Object.assign(p, { t, right: right(L), segs: [{ ...p.segs[0], t }] });
    } else out.push({ ...L, right: right(L) });
  }
  return out;
}

/** @param pages 글자 조각  @param today 시행일을 못 찾을 때의 기준일(YYYY-MM-DD)  @param as 첨부를 읽을 때 본문에서 가져올 {title} */
export function parseDocument(pages, today, as) {
  const lines = buildLines(pages);
  const all = lines.map(l => l.t).join('\n');
  const issued = numbered(all, '(?:^|\\n)시\\s*행');
  const foot = all.search(/(?:^|\n)시\s*행\s[^\n]*접\s*수/);
  const received = foot >= 0 ? numbered(all.slice(foot), '접\\s*수') : { no: '', date: '' };

  const split = splitTables(pages, all);

  // 제목 (여러 줄일 수 있고, 그때 '제 목' 글자는 두 줄 사이에 놓인다)
  const ti = lines.findIndex(l => /^제\s*목(?=\s|[:：]|$)/.test(l.t));
  let title = '', from = 0;
  if (ti >= 0) {
    const T = lines[ti];
    const head = split.tables.flatMap(t => t.cells).find(c => c.page === T.page && /^제목[:：]?$/.test(nospace(c.t)));
    const cell = head && split.tables.flatMap(t => t.cells).filter(c => c.page === T.page && c !== head && beside(head, c) && c.x0 >= head.x1 - 3).sort((a, b) => a.x0 - b.x0)[0];
    title = T.t.replace(/^제\s*목\s*[:：]?\s*/, '');
    from = ti + 1;
    if (cell) {
      title = cell.t;
      while (from < lines.length && lines[from].page === T.page && lines[from].y > cell.y0) from++;
    } else {
      const next = () => from < lines.length && lines[from].page === T.page && !OUTLINE.test(lines[from].t);
      if (!title) {
        const up = lines[ti - 1];
        if (up && up.page === T.page && up.y - T.y < 22 && !/^(?:수\s*신|\(?\s*경\s*유)/.test(up.t)) title = up.t;
        if (next() && T.y - lines[from].y < 26) title = title ? glue(title, lines[from++].t, all) : lines[from++].t;
      }
      while (from <= ti + 2 && next() && lines[from].segs[0].x > T.segs[0].x + 15 && T.y - lines[from].y < 45) title = glue(title, lines[from++].t, all);
    }
  }

  if (as) title = as.title;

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
  let to = lines.findIndex((l, i) => i >= from && /^(★|수신자\s|협조자|시\s*행\s+(?:\S+.*)?\()/.test(l.t));
  if (to < 0) to = lines.length;
  if (flagAt >= from) to = Math.min(to, flagAt);
  const end = lines.findIndex((l, i) => i >= from && i < to && /(?:^|[\s.)])끝\s*\.?\s*$/.test(l.t));
  if (end >= 0) to = end + 1;
  if (to > from && ONLY_DATE.test(lines[to - 1].t)) to--;
  // 날짜만 덩그러니 적힌 마지막 줄은 보낸 날이다
  const lone = lines.filter((l, i) => i >= from && ONLY_DATE.test(l.t)).at(-1);
  const sentOn = issued.date || signedOn(all) || (lone && findDates(lone.t, today)[0]?.iso) || '';
  const base = as ? today : sentOn || received.date || guessBase(all, today);

  const real = l => l !== lone && !ONLY_DATE.test(l.t) && !/(?:전결|대결)\s*20\d{2}\s*\./.test(l.t) && !/^(?:발신일|발송일|시행일|문서일)자?\s*[:：]/.test(l.t) && !/^본\s*문서는/.test(l.t) && !/^\S{2,16}(교육감|교육장|학교장|장관|원장|관장|센터장|이사장|총장)(\s*\(?직인.*)?$/.test(l.t);
  const beforeAttach = ls => { const at = ls.findIndex(l => /^붙\s*임/.test(l.t)); return at >= 0 ? at : ls.length; };
  const textLines = lines.slice(from, to).filter(real);
  // 표의 칸은 따로 읽고, 나머지 줄은 문단으로 잇는다
  const start = lines[from], stop = lines[to - 1];
  const inside = o => start && to > from && (o.page > start.page || (o.page === start.page && o.y <= start.y + 3)) && (o.page < stop.page || (o.page === stop.page && o.y >= stop.y - 3));
  const freeLines = split.lines.filter(l => inside(l) && real(l));
  const plain = freeLines.slice(0, beforeAttach(freeLines));
  const tables = split.tables.map(t => ({ ...t, cells: t.cells.filter(c => c.lines.some(inside)) })).filter(t => t.cells.length);
  const body = joinLines(plain, pages.some(p => p.whole), all);

  const bodyText = [...body.map(l => l.t), ...tables.flatMap(t => t.cells.map(c => c.t))].join('\n');
  const hasFlags = flagAt >= 0;
  const tripMark = flags.includes('출장');
  const tripWord = /출장\s*(조치|처리|신청|가능|명령|으로|을|협조|바랍)/.test(bodyText);

  // 줄마다 위 제목(가. 연수 신청 안내 > 1) 일자)을 붙인다
  const path = [];
  body.forEach(L => {
    const lv = LEVELS.findIndex(r => r.test(L.t));
    if (lv >= 0) path.length = lv;
    L.heads = path.filter(Boolean);
    if (lv >= 0) { const t = L.t.replace(OUTLINE, ''), k = labelText(L.t); path[lv] = k || (t.length <= 40 ? t : ''); }
    L.inner = path.filter(Boolean);
  });

  // 핵심 항목·유의 사항
  const fields = [], notes = [];
  let open = null;
  for (const L of body) {
    if (REF_LINE.test(L.t)) { open = null; continue; }
    if (/^※/.test(L.t)) { notes.push(L.t.replace(/^※\s*/, '')); open = null; continue; }
    let k = L.segs.length === 1 || OUTLINE.test(L.t) ? labelText(L.t) : '';
    if (k) {
      if (/^(?:일시|일자|날짜|기간|방법|장소|대상|내용)$/.test(k) && L.heads.length && !/다음|같이|바랍/.test(L.heads.at(-1))) k = `${topic(L.heads.at(-1))} ${k}`;
      fields.push(open = { k, v: /^[(（\[【<]/.test(L.t.replace(OUTLINE, '')) ? L.t.replace(OUTLINE, '').replace(/^[^)）\]】>]*[)）\]】>]\s*[:：]?\s*/, '') : L.t.replace(/^[^:：]*[:：]\s*/, '') }); continue;
    }
    if (open && !OUTLINE.test(L.t) && L.segs.length === 1) open.v = `${open.v} ${L.t}`.trim(); else open = null;
  }

  // 기한·출장·일정
  const items = [];
  const nearPlace = i => body.slice(Math.max(0, i - 4), i + 7).map(l => l.t.replace(OUTLINE, '').match(/^(?:\S{2}\s?)?장\s*소\s*[:：]?\s*(.+)$/)?.[1]).find(Boolean) || '';
  /** @param c {text, label, key(짐작한 표의 머리글), heads, name(표에서 찾은 이름), place, source} */
  const add = c => {
    const dates = findDates(c.text, base);
    dates.forEach((d, n) => {
      if ((d.end || d.iso) < base) return; // 시행일 이전은 배경 설명
      if (/^\s*[)）]?\s*(?:현재|기준)/.test(c.text.slice(d.stop))) return; // "12. 10. 기준 재학생"은 자격 설명
      if (/^\s*자(?=[\s로의)])/.test(c.text.slice(d.stop))) return; // "3. 1.자 인사"
      if (/,\s*-?\d{2,6}\s*[(（]\s*$/.test(c.text.slice(0, d.start))) return; // 이어 적은 문서번호의 날짜
      if (!c.label && !c.name && /^\s*[)）]?\s*이후/.test(c.text.slice(d.stop))) return; // "선언식(1. 5.) 이후 확정"
      if (/(?:당초|기존)\s*[~∼〜～]?\s*$/.test(c.text.slice(0, d.start))) return; // "당초 6. 30.까지였으나 연장"
      if (/^[^,.]{0,10}예정인\s/.test(c.text.slice(d.stop))) return; // "12. 4.(금) 오픈 예정인 누리집에"
      if (/^\s*까지\s[^.,:：]{0,24}(?:신청|참여|등록|이수|재학|졸업)한\s/.test(c.text.slice(d.stop))) return; // "1. 29.까지 참여한 학생에게"
      // "연구신청서 제출 (~ 11. 3.)"은 괄호 앞이 이름이다
      if (!c.label && !c.name && dates.length === 1 && /^\s*[)）]?\s*$/.test(c.text.slice(d.stop))) {
        const b = c.text.slice(0, d.start).replace(OUTLINE, '').match(/^([^:：]{2,45}?)\s*[(（]\s*[~∼〜～]?\s*$/)?.[1];
        if (b) c = { ...c, label: b };
      }
      if (c.bare) { const b = c.text.slice(d.stop).trim(); if (b.length < 2 || b.length > 30) return; c = { ...c, label: b }; }
      const label = nospace(c.label), ctx = `${label} ${c.key || ''}`, name = c.name || '';
      const head = c.heads.at(-1) || '', bland = !head || BLAND.test(topic(head));
      const vague = !label || PLAIN.test(label) || (!!name && WHEN.test(label));
      const about = name || (vague ? head : ''); // 날짜 이름만으로 모를 때 기댈 곳
      const after = c.text.slice(d.stop), result = RESULT.test(`${c.label} ${about}`);
      const online = ONLINE.test(c.place) || (!c.place && ONLINE.test(title));
      const days = d.end ? (Date.parse(d.end) - Date.parse(d.iso)) / 864e5 : 0;

      const near = after.slice(0, dates[n + 1] ? dates[n + 1].start - d.stop : undefined);
      // 저쪽에서 공문·문자를 보내오는 날
      const notice = !c.label && !c.name && !/까지/.test(near.slice(0, 18)) && (near.match(NOTICE) || (/^\s*[)）]?\s*이내/.test(near.replace(/^\s*[(（][^)）]*[)）]/, '')) && c.text.slice(0, d.start).match(/(문자|공문|결과)\s*(안내|통보|발송)\s*[(（]\s*$/)));
      const until = (/^[^~]{0,18}?(?:까지|이내|이전)/.test(near) || /^\s*(?:\d{1,2}(?::\d{2}|시)\s*)?한(?=[\s)]|$)/.test(near)) && !/^[^~]{0,18}?까지\s*(?:약\s*)?(?:\d+\s*(?:일|주|개월|박)\S*\s*)?(?:운영|실시|진행|개최|열리|파견|근무|사용|적용)/.test(after);
      const said1 = c.text.slice(d.stop, dates[n + 1]?.start).split(/[.。]\s/)[0].match(DO_ASK);
      const says = !!said1 && said1.index < 36 && !c.label;
      let type;
      const poll = SURVEY.test(title) && /^(?:참여|조사|조시|설문|응답)?기간$/.test(label);
      const closes = /종료일?$/.test(label) && !until;
      if (notice || closes) type = 'event';
      else if (!SPAN.test(ctx) && (until || poll || DUE.test(ctx) || (DUE.test(name) && !SPAN.test(name)) || (!result && (ASK.test(ctx) || (/지원기간/.test(label) && days <= 45) || ASK.test(name) || says || (vague && !c.place && ASK.test(about)) || (/^기간$/.test(label) && /공모전/.test(head)))))) type = 'submit';
      else if (!result && !d.open && (WHEN.test(ctx) || c.place) && !online && days <= (c.place || tripMark ? 14 : 7) &&
        (tripMark || tripWord || (!hasFlags && c.place && !SHOW.test(title) && MEET.test(`${title} ${head} ${c.label}`)))) type = 'trip';
      else type = 'event';

      const main = topic(title || (type === 'submit' ? '공문' : type === 'trip' ? '출장' : '일정'));
      const event = main.replace(/\s*(?:참관|참석|참가|참여)?\s*신청$/, '') || main; // 행사 이름에서는 '참관 신청'을 뗀다
      let what, brief = '';
      if (notice) what = `${notice[1]} ${notice[2]}`;
      else if (name && type === 'trip') { what = event; brief = name; }
      else if (name) what = name.replace(/^\s*\[붙임\s*\d*\]\s*/, '');
      else if (type === 'submit') {
        const verb = `${ctx} ${c.text}`.match(/제출|회신|신청|등록|입력|응답|응모|접수|모집|공모(?!전)|설문|조사기|의견수렴|입금|납부|참여|보고|집행/)?.[0] || about.match(ASK)?.[0] || (/공모전/.test(head) ? '공모' : '마감');
        const said = poll ? '응답' : { 공모: '응모', 설문: '응답', 조사기: '응답', 의견수렴: '의견 제출' }[verb] || verb;
        // "참석자 명단을 5. 8.까지 제출" / "5. 8.까지 참석자 명단을 제출"
        const obj = c.text.slice(0, d.start).replace(OUTLINE, '').match(/(?:^|[,.]\s*)([^,.:：]{2,30})[을를]\s*$/)?.[1] ||
          after.match(/^\s*(?:\d{1,2}:\d{2}\s*)?까지\s+([^,.:：]{2,30}?)[을를]\s*(?:제출|회신|입력|등록)/)?.[1];
        const plainKey = label.replace(/([간한])[(（][^)）]*[)）]$/, '$1');
        const own = c.label && !PLAIN.test(label) && !/^(?:제출|신청|접수|회신|등록|입력|응답|응모|모집|공모|설문|설문조사|조사|의견수렴|참가신청|수강신청|입금|납부|참여|조시|종료)(?:기한|기간|마감|마감일|일자|일시|일정|일|방법)?(?:및\S{0,4}방법)?$/.test(plainKey) ? c.label.replace(/\s*(?:기한|기간|일자|일시|마감일?)(?:\s*[(（][^)）]*[)）])?$/, '') : '';
        const act = n > 0 && !obj && near.match(/까지\s*(?:반드시\s*)?([가-힣]{2,5})(?=[\s.,)]|$)/)?.[1];
        const t = obj ? obj.trim() : own || main;
        what = t.endsWith(said) || (poll && /참여$/.test(t)) || (own && ASK.test(own)) ? t : `${t} ${said}`;
        if (!obj && !own) brief = (!PLAIN.test(label) && !/방법|종료/.test(label) && c.label.replace(/\s*(?:기한|기간|일자|일시|일정|마감일?)$/, '')) || said;
        if (poll) brief = '설문 응답';
        if (act && /종료/.test(label)) { what = main.includes(act) ? main : `${main} ${act}`; brief = act; }
      } else if (type === 'trip') { what = event; brief = vague && !bland && head.length <= 30 ? topic(head) : ''; }
      else if (vague && !bland) what = topic(head);
      else {
        // "1. 5.(화) 중학교 교사, 1. 6.(수) 고등학교 교사"
        const who = dates.length > 1 && near.match(/^\s*([가-힣]{2,8}(?:\s[가-힣]{2,8})?)\s*(?:,|$)/)?.[1];
        what = vague ? event : c.label;
        if (vague) brief = who || (/^(?:일시|일자|날짜|시간)/.test(label) ? '행사 날짜' : c.label);
        const win = !c.label && near.match(/^\s*[)）]?\s*((?:[가-힣]{2,6}\s?)?발표)(?=[\s.,)]|$)/)?.[1]; // "1. 6.(수) 당첨자 발표"
        if (win) { what = win; brief = ''; }
      }

      items.push({ type, title: what, brief, date: d.iso, end: d.end, time: (type === 'submit' && d.until) || d.time || (type !== 'submit' && c.time) || '', place: type === 'submit' || result || notice ? '' : c.place.slice(0, 60),
        ...(d.open && type === 'submit' ? { date: '', time: '', dateText: d.open } : {}),
        source: c.source, guess: type === 'trip' && !tripMark && !tripWord, badDay: d.badDay, fromCell: !!name, head: topic(head), prose: !label && !name, verb: label.match(ASK)?.[0] || '',
        key: label && !/^(?:제출|접수|신청|회신|모집|서류접수)?(?:기한|기간|마감|마감일|일시|일자)$/.test(label) ? label : '' });
    });
  };

  let inRef = false, refLevel = 0;
  const levelOf = t => LEVELS.findIndex(r => r.test(t));
  const spots = [];
  body.forEach((L, i) => {
    // '1. 관련' 아래의 가. 나. 다.도 모두 근거다
    if (REF_LINE.test(L.t)) { inRef = true; refLevel = Math.max(0, levelOf(L.t)); } else if (OUTLINE.test(L.t) && levelOf(L.t) <= refLevel) inRef = false;
    if (inRef) return;
    for (const seg of L.segs) {
      const head = tableHeader(body, i, seg);
      const label = labelText(L.t) || (L.segs.length > 1 && !head && !findDates(L.segs[0].t, base).length ? tidy(L.segs[0].t.replace(OUTLINE, '')) : '');
      // "2. 5. 13.까지"의 앞 번호를 2월로 읽지 않게 뗀다
      const text = seg.t.replace(/^\d{1,2}\.\s+(?=\d{1,2}\s*\.\s*\d{1,2}\s*(?:\.|\())/, '');
      spots.push({ page: L.page, y: L.y, text, label: label === seg.t ? '' : label, key: head?.key, heads: L.heads, source: L.t,
        name: head && tableCell(body, i, head, /자료|서류|내용|구분|항목|과정|행사|명$/), place: (head && tableCell(body, i, head, /장소/)) || (/[\/·,및]\s*장소$/.test(label) && seg.t.match(/.*(?:\s[\/·]|[\d)）]\/)\s*([^\d\s\/].*)$/)?.[1]) || nearPlace(i) });
    }
  });
  for (const t of tables) {
    const before = body.filter(l => l.page < t.page || (l.page === t.page && l.y > t.y)).at(-1);
    for (const c of t.cells) {
      const x = cellContext(t, c);
      spots.push({ page: c.page, y: c.y1, text: c.t, ...x, heads: before?.inner || [], source: [x.name, c.t].filter(Boolean).join(': ') });
    }
  }
  spots.sort((a, b) => a.page - b.page || b.y - a.y).forEach(add);

  const kept = [];
  for (const it of items) {
    const due = x => x.end || x.date || x.dateText;
    const same = kept.find(k => !(as && k.fromCell && it.fromCell && k.source !== it.source) && k.type === it.type && due(k) === due(it) && (k.title === it.title || (it.type === 'submit' ? !(k.fromCell && it.fromCell) && !(k.key && it.key && k.key !== it.key) && !(k.time && it.time && k.time !== it.time && k.verb !== it.verb) : k.date === it.date && !k.prose !== !it.prose)));
    if (!same) kept.push(it);
    else if (same.prose && !it.prose) Object.assign(same, it); // 문장보다 '일시: …' 줄이 정확하다
    else if (it.fromCell && !same.fromCell) Object.assign(same, it);
    else if (it.time && !same.time) Object.assign(same, it.end ? it : { time: it.time, source: it.source }); // 시각까지 적힌 쪽이 자세하다
  }
  // 이름이 같은 할 일이 둘이면 무엇의 신청인지 위 제목으로 가른다
  for (const k of kept) if (k.brief && k.head && k.head.length <= 24 && !BLAND.test(k.head) && !/일정$|방법$/.test(k.head) && kept.some(o => o !== k && o.title === k.title && o.head !== k.head)) k.twin = true;
  for (const k of kept) if (k.twin) k.brief = k.head.endsWith(k.brief) ? k.head : `${k.head} ${k.brief}`;
  // 출장이 하나뿐이면 공문 제목으로 충분하다
  const trips = kept.filter(k => k.type === 'trip');
  if (trips.length === 1 && trips[0].fromCell) trips[0].brief = '';
  kept.forEach(k => { delete k.fromCell; delete k.head; delete k.twin; delete k.key; delete k.prose; delete k.verb; if (!k.brief) delete k.brief; });

  const cellGroup = t => c => ({ lines: c.lines, label: t.cells.filter(x => x !== c && beside(x, c) && x.x1 <= c.x0 + 3 && !/^\d*$/.test(nospace(x.t))).sort((a, b) => a.x0 - b.x0)[0]?.t });
  const links = findLinks([{ lines: freeLines }, ...tables.flatMap(t => t.cells.map(cellGroup(t)))], pages.flatMap((p, page) => (p.links || []).map(l => ({ ...l, page }))));

  const missing = [];
  const has = t => kept.some(k => k.type === t);
  if (!has('submit')) {
    if (flags.some(f => ['제출', '자료집계', '데이터취합'].includes(f)) || /^\s*\[제출\]/.test(title) || /(제출|회신)하여\s*주/.test(bodyText) || (/신청/.test(title) && /신청하여\s*주/.test(bodyText) && !links.length)) missing.push('제출 기한');
    else if (flags.includes('연수신청')) missing.push('신청 기한');
  }
  if (!has('trip') && (tripMark || tripWord)) missing.push('출장 날짜');

  // 보낸 곳: 맨 위 줄들 가운데 글자가 가장 큰 줄 (기관 표어는 더 작다)
  const top = lines.slice(0, Math.max(0, lines.findIndex(l => /^수\s*신/.test(l.t)))).filter(l => l.page === 0 && !/^[(（]?\s*(?:경\s*유|우\s*\d|전화|http|www|문\s*서\s*번\s*호|시\s*행|발\s*신|일\s*자|담\s*당|참\s*조)/.test(l.t) && !/20\d{2}\s*[.\-년]\s*\d/.test(l.t) && l.t.length <= 40);
  const senderLine = top.sort((a, b) => b.h - a.h || a.y - b.y)[0];
  return {
    title, sender: senderLine ? tidy(senderLine.t) : '', docNo: issued.no || nospace(all.match(/(?:^|\n)(?:시\s*행|문\s*서\s*번\s*호)\s*[:：]?\s+([^\s()]+-\s*\d+)/)?.[1] || ''), issued: sentOn, recvNo: received.no, received: received.date,
    phone: all.match(/전화(?:번호)?\s*[:：]?\s*(0\d{1,2}[-)]\s*\d{3,4}-\d{4})/)?.[1] || '',
    open: all.match(/\/\s*((?:비공개|부분\s*공개|대국민\s*공개|공개)\s*(?:\([\d,\s]+\))?)/)?.[1] || '',
    links,
    flags, fields, notes, items: kept, missing, v: PARSER,
    text: textLines.map(l => l.t).join('\n'),
    readable: nospace(all).length > 30,
  };
}

/* ---------- 첨부 ---------- */

// 날짜가 많아도 할 일과는 상관없는 첨부
const NOT_PLAN = /조례|규칙|규정|법령|보고서|회의록|협의록|자료(?:집|\b|[(（.]|$)|웹진|기본계획|대장|책자|시설안내|가이드북|매뉴얼/;
const FORM = /양식|서식|신청서|동의서|점검표/;
export const usefulAttachment = name => !NOT_PLAN.test(name) && (!FORM.test(name) || /계획|안내|일정|요강|공고|명단/.test(name));

/** 본문만으로 모자란 공문인지: 날짜를 못 찾았거나, 할 일이 없거나, 시각이 빠졌거나, 요일이 틀렸을 때 */
export const needsAttachment = r => r.missing.length > 0 || !r.items.some(i => i.type !== 'event') || r.items.some(i => i.type !== 'event' && i.date && (i.badDay || !i.time));

/** 사람마다 날짜가 다른 명단에 내 이름이 있으면 다른 사람의 줄은 뺀다. 내 이름이 없으면 그대로 둔다. */
export const onlyMine = (items, name) => {
  const me = (name || '').replace(/\s+/g, ''), row = i => (i.source || '').match(/^([^:：]+? - [^:：]+)[:：]/)?.[1] || '';
  if (!/^[가-힣A-Za-z]{2,}$/.test(me)) return items;
  const re = new RegExp(`(?:^|[^가-힣A-Za-z])${[...me].join('\\s*')}(?![가-힣A-Za-z])`), my = i => re.test(row(i));
  return items.some(my) ? items.filter(i => i.type === 'event' || i.mine || !row(i) || my(i)) : items;
};

/** 표에 적힐 만한 학교 이름: 예시여자고등학교 → 예시여자고, 예시여고. 직접 적은 '예시중'은 예시중학교로도 찾는다 */
const schoolNames = school => {
  if (!/^[가-힣A-Za-z0-9·]{2,}$/.test(school)) return [];
  if (/.[초중고]$/.test(school)) school += { 초: '등학교', 중: '학교', 고: '등학교' }[school.at(-1)];
  const a = school.replace(/(초등|중|고등)학교$/, (_, k) => k[0]);
  const b = a.replace(/(여자|공업|상업|농업|외국어|예술|체육)(?=[중고]$)/, k => k[0]).replace(/사범대학(?:교)?(?:부설|부속)/, '사대부');
  return [...new Set([school, a, b])];
};

const ATT_LABEL = /^[^가-힣A-Za-z0-9(（\[【<]*(?:(?:\d{1,2}|[가-하])[.)]\s*)?[(（\[【<]?\s*([가-힣][가-힣\s·]{1,16}?)\s*[)）\]】>]?\s*[:：]?\s*(?=[~∼〜～'‘’"“(（]?\s*\d)/;
const ATT_SUBMIT = /^(?:참가|참석|참여|수강|연수|추가|서류|온라인|원서|지원|신청서?|접수|제출|모집|설문|조사|의견|응답|등록|입력|회신|응모|공모|자료|결과|수요조사|및)*(?:신청|접수|제출|모집|지원|설문|조사|응답|참여|등록|입력|회신|응모|공모|수렴)(?:기간|기한|마감일?|일정|일시|일자|일)$/;
const ATT_WHEN = /^(?:연수|교육|행사|운영|개최|출장|회의|협의회|강의)?(?:일시|기간|일정|일자)$/;

/**
 * 본문에 없는 날짜를 첨부에서 채운다. 기한·일시라고 또렷이 적힌 줄과 우리 학교 이름이 있는 표의 줄만 믿는다.
 * @param r 본문을 읽은 결과(고쳐 쓴다)  @param atts [{name, pages}]  @param school 받은 학교 (예: 예시고등학교)
 */
export function fillFromAttachments(r, atts, school, today) {
  const due = i => i.end || i.date, needTrip = r.missing.includes('출장 날짜'), empty = !r.items.length, found = [];
  const names = schoolNames(school), mine = t => names.some(n => new RegExp(`(?:^|[^가-힣])${n}(?![가-힣])`).test(t));
  for (const a of atts) {
    const p = parseDocument(a.pages, r.issued || today, { title: r.title });
    for (const i of p.items) if (i.date) found.push({ ...i, from: a.name, label: found.some(o => o.from === a.name && o.source === i.source) ? '' : nospace(i.source.match(ATT_LABEL)?.[1] || '') }); // 한 줄에 날짜가 여럿이면 이름 바로 뒤의 것만
  }
  const once = l => l.filter((i, n) => l.findIndex(o => due(o) === due(i) && o.date === i.date && (o.row || '') === (i.row || '')) === n);
  const submits = found.filter(i => i.type === 'submit' && ATT_SUBMIT.test(i.label)), whens = found.filter(i => i.type !== 'submit' && ATT_WHEN.test(i.label));
  const put = l => { for (const { label, row, guess, ...i } of l) r.items.push(i); };

  for (const b of r.items) {
    if (b.type === 'event' || !b.date) continue;
    const same = b.type === 'submit' ? submits : whens;
    if (!b.time) { const t = same.find(i => i.time && due(i) === due(b) && (b.type === 'submit' || i.date === b.date)); if (t) b.time = t.time; }
    // 날짜와 요일이 어긋난 공문은 첨부에 맞는 날짜가 있는지 본다
    if (b.badDay && same.some(i => !i.badDay && due(i) === due(b))) delete b.badDay;
    const other = b.badDay ? [...new Set(same.filter(i => !i.badDay).map(due))] : [];
    if (other.length === 1 && other[0] !== due(b)) b.other = other[0];
  }
  if (!r.items.some(i => i.type === 'submit') && submits.length) {
    put(once(submits).slice(0, 3));
    r.missing = r.missing.filter(m => !/기한/.test(m));
  }
  if (needTrip) {
    const title = topic(r.title).replace(/\s+(?:(?:연수\s*)?강사|참석자|참가자|대상자)?\s*명단(?:\s*및\s.*)?$/, '');
    const rows = found.filter(i => mine(i.source) && !ATT_LABEL.test(i.source)).map(i => {
      const row = i.source.replace(/\s*[:：].*$/, '').split(/\s+-\s+/).filter(x => !mine(x)).join(' ');
      return { ...i, type: 'trip', title, brief: row, row };
    });
    const trips = rows.length ? rows : whens.map(i => ({ ...i, type: 'trip', title }));
    if (trips.length) { put(once(trips).slice(0, 10)); r.missing = r.missing.filter(m => m !== '출장 날짜'); }
  } else if (empty && whens.length) put(once(whens).slice(0, 2));
  return r;
}
