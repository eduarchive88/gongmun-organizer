import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFileName, stripCopyMark, safeName, findDates, parseDocument, cleanUrl, fillFromAttachments, needsAttachment, usefulAttachment, onlyMine } from '../js/parser.js';

// 예시 공문은 모두 지어낸 내용이다. 한 줄 = 문자열 또는 [[x, 글자], …]
const doc = rows => [rows.map((r, i) => (typeof r === 'string' ? [[60, r]] : r)
  .map(([x, s]) => ({ x, y: 800 - i * 20, w: s.length * 9, h: 12, s }))).flat()];
const parse = rows => parseDocument(doc(rows), '2026-05-01');
const FOOT = ['예시교육지원청교육장', '시행 교육과-123 ( 2026. 5. 4. ) 접수 가나고등학교-77 ( 2026. 5. 6. )'];
const pick = (r, t) => r.items.filter(i => i.type === t);

test('파일 이름에서 문서번호를 뗀다', () => {
  const p = parseFileName('(가나고등학교-4462 (본문) 예시교육청 교육과) [제출] 계획(안) 알림 (1).pdf');
  assert.deepEqual(p, { key: '가나고등학교-4462', mark: '본문', kind: 'body', sender: '예시교육청 교육과', title: '[제출] 계획(안) 알림', ext: 'pdf' });
  assert.equal(parseFileName('(가나고등학교-4462 (첨부) 예시교육청 교육과) 서식.hwpx').kind, 'attach');
  assert.equal(parseFileName('보고서.pdf'), null);
  assert.equal(parseFileName('(최종) 보고서.pdf'), null);
  assert.equal(stripCopyMark('계획(안).hwp'), '계획(안).hwp');
});

test('윈도우에서 쓸 수 있는 이름', () => {
  assert.equal(safeName('제출: A/B 안내. '), '제출 A B 안내');
  assert.equal(safeName('..'), '제목 없음');
});

test('여러 날짜 표기', () => {
  const f = s => findDates(s, '2026-05-04').map(d => [d.iso, d.end, d.time]);
  assert.deepEqual(f('2026. 5. 12.(화) 14:00 ~ 16:00'), [['2026-05-12', '', '14:00']]);
  assert.deepEqual(f('2026.5.12.(화)~5.14.(목)'), [['2026-05-12', '2026-05-14', '']]);
  assert.deepEqual(f('5월 12일(화) 오후 2시 30분'), [['2026-05-12', '', '14:30']]);
  assert.deepEqual(f('2026. 5. 12.(화) ~ 13.(수)'), [['2026-05-12', '2026-05-13', '']]);
  assert.deepEqual(f("'26. 5. 8.까지"), [['2026-05-08', '', '']]);
  assert.deepEqual(f('2026-05-08 17:00'), [['2026-05-08', '', '17:00']]);
  assert.deepEqual(f('1. 2. 추진 계획 / 3.5점 / 031-555-0100'), []);
  assert.deepEqual(f('교육과-2899(2026. 6. 12.)'), []);
  assert.deepEqual(findDates('1. 15.(금)까지', '2026-12-20')[0].iso, '2027-01-15');
  assert.equal(findDates('2026. 5. 12.(월)', '2026-05-04')[0].badDay, true);
});

test('문장 속 제출 기한', () => {
  const r = parse(['예시교육지원청', '제목 학교폭력 실태 현황 제출 요청', '1. 관련: 교육과-100(2026. 6. 30.)',
    '2. 붙임 서식을 작성하여 2026. 5. 15.(금)까지 제출하여 주시기 바랍니다.', ...FOOT]);
  assert.equal(r.recvNo, '가나고등학교-77'); assert.equal(r.received, '2026-05-06'); assert.equal(r.issued, '2026-05-04');
  assert.deepEqual(r.items.map(i => [i.type, i.date]), [['submit', '2026-05-15']]);
  assert.equal(r.items[0].title, '학교폭력 실태 현황 제출');
});

test('출장: 업무 표시 표에 ○', () => {
  const r = parse(['예시교육지원청', '제목 2026 평가 담당자 연수 안내', '1. 연수를 안내하오니 참석하여 주시기 바랍니다.',
    '가. 일 시: 2026. 5. 20.(수) 14:00~17:00', '나. 장 소: 예시교육지원청 대회의실', '다. 신청 기간: 2026. 5. 6.(수) ~ 5. 13.(수)',
    [[60, '제출'], [110, '출장'], [160, '자료집계'], [230, '자체계획수립'], [320, '위원회심의']], [[112, '○']], ...FOOT]);
  assert.deepEqual(r.flags, ['출장']);
  const [t] = pick(r, 'trip');
  assert.deepEqual([t.date, t.time, t.place, t.guess], ['2026-05-20', '14:00', '예시교육지원청 대회의실', false]);
  assert.equal(t.title, '2026 평가 담당자 연수');
  assert.equal(t.brief, undefined); // 화면에 '일시'라고만 나오지 않게
  const [s] = pick(r, 'submit');
  assert.deepEqual([s.date, s.end], ['2026-05-06', '2026-05-13']);
});

test('온라인 연수는 출장이 아니다', () => {
  const r = parse(['제목 원격 연수 안내', '가. 일시: 2026. 5. 20.(수) 15:00', '나. 장소: 온라인(Zoom)', ...FOOT]);
  assert.deepEqual(r.items.map(i => i.type), ['event']);
});

test('표에 줄마다 다른 기한', () => {
  const r = parse(['제목 자료 제출 안내', [[60, '제출자료'], [250, '제출기한'], [420, '제출방법']],
    [[60, '신청서'], [240, '2026. 5. 11.(월)'], [420, '공문']], [[60, '결과보고서'], [240, '2026. 11. 30.(월)'], [420, '공문']], ...FOOT]);
  assert.deepEqual(pick(r, 'submit').map(i => [i.title, i.date]), [['신청서', '2026-05-11'], ['결과보고서', '2026-11-30']]);
});

test('운영 기간은 기한이 아니고, 못 찾은 기한은 알린다', () => {
  const r = parse(['제목 사업 운영 안내', '가. 운영 기간: 2026. 5. 11.(월) ~ 12. 31.(목)', '2. 계획서를 제출하여 주시기 바랍니다.', ...FOOT]);
  assert.deepEqual(r.items.map(i => i.type), ['event']);
  assert.deepEqual(r.missing, ['제출 기한']);
});

test('문장에서 제출할 자료 이름을 찾는다', () => {
  const name = s => parse(['제목 연수 안내', s, ...FOOT]).items[0].title;
  assert.equal(name('2. 참석자 명단을 2026. 5. 8.(금)까지 제출하여 주시기 바랍니다.'), '참석자 명단 제출');
  assert.equal(name('2. 2026. 5. 8.(금)까지 참석자 명단을 제출하여 주시기 바랍니다.'), '참석자 명단 제출');
});

test('본문 링크', () => {
  const r = parse(['제목 설문 참여 안내', '가. 설문 링크: https://forms.gle/AbC123 (5분 소요)', '나. 신청(www.example.com/a_(b)).에서', '다. naver.me/xYz1으로 접속',
    '문의: hong@example.com / 3.5점 / 2026.5.8', ...FOOT, '전화 031-555-0100 /전송 / http://www.example.go.kr']);
  assert.deepEqual(r.links, [{ url: 'https://forms.gle/AbC123', label: '설문 링크' }, { url: 'https://www.example.com/a_(b)', label: '신청' }, { url: 'https://naver.me/xYz1', label: '' }]);
  assert.equal(cleanUrl('javascript:alert(1)'), '');
});

test('글자에 걸린 링크와 줄바꿈된 주소', () => {
  const pages = doc(['제목 설문 안내', '가. 여기를 눌러 응답', '나. 주소 https://example.com/aaaaaaaaaaaaaaaaaaaaaaaaaa', 'bbb/ccc 로 접속', ...FOOT]);
  pages[0].links = [{ url: 'https://forms.gle/Hid', y: 778 }, { url: 'https://example.go.kr/', y: 700 }];
  assert.deepEqual(parseDocument(pages, '2026-05-01').links.map(l => l.url), ['https://example.com/aaaaaaaaaaaaaaaaaaaaaaaaaabbb/ccc', 'https://forms.gle/Hid']);
});

test('K-에듀파인의 세 가지 저장 형식', () => {
  const f = n => { const p = parseFileName(n); return p && [p.key, p.mark, p.kind, p.sender, p.title]; };
  assert.deepEqual(f('(테스트과-100 (본문)) 제목.pdf'), ['테스트과-100', '본문', 'body', '', '제목']);
  assert.deepEqual(f('(테스트과-100 (본문) 발신부서명) 제목(안).pdf'), ['테스트과-100', '본문', 'body', '발신부서명', '제목(안)']);
  assert.deepEqual(f('제목(안) [테스트과-100 (본문)].pdf'), ['테스트과-100', '본문', 'body', '', '제목(안)']);
  assert.deepEqual(f('예시교육청 교육과_제목 [테스트과-100 (첨부)].hwp'), ['테스트과-100', '첨부', 'attach', '예시교육청 교육과', '제목']);
  assert.deepEqual(f('[제출] 제목 (테스트과-100 (본문)).pdf'), ['테스트과-100', '본문', 'body', '', '[제출] 제목']);
  assert.equal(f('회의 결과 (3학년-2 (수정)).pdf'), null);
});

/* 칸 좌표가 있는 표. rows: [[글자…]…], 칸 너비 150, 높이 20 */
const table = (rows, y) => {
  const items = [], cells = [];
  rows.forEach((r, i) => r.forEach((s, c) => { if (s === null) return;
    let span = 1; while (rows[i + span]?.[c] === null) span++;
    const top = y - i * 20; cells.push([60 + c * 150, top - 20 * span, 60 + (c + 1) * 150, top]);
    items.push({ x: 64 + c * 150, y: top - 10 * span - 4, w: Math.min(s.length * 9, 140), h: 12, s }); }));
  return { items, cells };
};
const withTable = (before, rows, after = []) => {
  const page = doc(before)[0], t = table(rows, 800 - before.length * 20 + 12), end = 800 - (before.length + rows.length) * 20;
  page.push(...t.items, ...after.concat(FOOT).map((s, i) => ({ x: 60, y: end - i * 20, w: s.length * 9, h: 12, s })));
  page.cells = t.cells;
  return parseDocument([page], '2026-05-01');
};

test('표: 합친 칸, 접수는 제출이고 발표는 일정', () => {
  const r = withTable(['제목 파견교사 공개선발 알림', '나. 전형일정'], [['순', '업무 내용', '기간'], ['1', '서류 접수', '2026.5.6.(수) ~ 2026.5.13.(수) 09:00 ~ 18:00'], ['2', '1차 전형 발표', '2026.5.20.(수) 16:00 이후'], ['3', '제출 서류 심사', '2026.5.21.(목)']]);
  assert.deepEqual(r.items.map(i => [i.type, i.title, i.end || i.date, i.time]), [['submit', '서류 접수', '2026-05-13', '18:00'], ['event', '1차 전형 발표', '2026-05-20', '16:00'], ['event', '제출 서류 심사', '2026-05-21', '']]);
  const m = withTable(['제목 자료 안내'], [['제출자료', '제출기한'], ['보고서', '2026. 5. 11.(월)'], ['정산서', null]]);
  assert.deepEqual(m.items.map(i => [i.type, i.title]), [['submit', '보고서, 정산서']]);
});

test('표: 왼쪽 칸이 이름인 세로 표의 출장', () => {
  const r = withTable(['제목 평가 담당자 연수 안내', '1. 출장 조치하여 주시기 바랍니다.'], [['일시', '2026. 5. 20.(수) 14:00'], ['장소', '예시교육지원청 대회의실'], ['신청기한', '2026. 5. 12.(화)']]);
  assert.deepEqual(r.items.map(i => [i.type, i.date, i.place]), [['trip', '2026-05-20', '예시교육지원청 대회의실'], ['submit', '2026-05-12', '']]);
});

test('제출·신청을 여러 말로 적어도 제출로 본다', () => {
  const type = (...s) => parse(['제목 사업 안내', ...s, ...FOOT]).items.map(i => i.type).join();
  for (const s of ['가. 접수 기간: 2026. 5. 6.(수) ~ 5. 13.(수)', '가. 제출일: 2026. 5. 13.(수)', '가. 신청 일정: 5. 13.(수)', '2. 계획서를 2026. 5. 13.(수) 17:00까지 제출', '2. 5. 13.(수) 오후 5시까지 회신 바랍니다.',
    '2. 2026. 5. 13.(수) 한 제출 바랍니다.', '2. 신청서를 2026. 5. 13.(수)에 제출하여 주시기 바랍니다.', '가. 설문 응답 기간: 5. 6.(수)~5. 13.(수)', '가. 수요조사: 2026. 5. 6.(수) ~ 5. 13.(수)', '가. 원서 접수: 2026. 5. 13.(수)']) assert.equal(type(s), 'submit', s);
  assert.equal(type('가. 참가 신청', '1) 기간: 2026. 5. 6.(수) ~ 5. 13.(수)', '2) 방법: 공문'), 'submit');
  for (const s of ['가. 선정 결과 발표: 2026. 5. 13.(수)', '가. 교부일자: 2026. 5. 13.(수)', '가. 사업 기간: 2026. 5. 13.(수) ~ 12. 31.(목)', '2. 2026. 5. 13.(수)까지 운영합니다.']) assert.equal(type(s), 'event', s);
  assert.equal(type('가. 신청자 선정 결과 안내', '1) 일자: 2026. 5. 13.(수)'), 'event');
});

test('줄이 바뀌며 잘린 날짜', () => {
  const pad = '2. 붙임의 서식을 작성하여 담당 부서에서 정한 방법에 따라 빠짐없이 확인한 뒤 2026. 5.';
  const r = parse(['제목 자료 제출 안내', pad, '15.(금)까지 제출하여 주시기 바랍니다.', ...FOOT]);
  assert.deepEqual(r.items.map(i => [i.type, i.date]), [['submit', '2026-05-15']]);
});

test('업무 표시: 모르는 칸이 있어도 출장으로 잘못 읽지 않는다', () => {
  const flags = first => parse(['제목 연수 신청 안내', [[60, first], [130, '출장'], [180, '데이터취합'], [260, '자체계획수립'], [360, '위원회심의'], [440, '교육과정반영']], [[70, '○']], ...FOOT]).flags;
  assert.deepEqual(flags('연수신청'), ['연수신청']);
  assert.deepEqual(flags('새로운칸'), ['새로운칸']);
});

test('괄호 뒤에 글이 붙은 주소', () => {
  assert.equal(cleanUrl('https://www.example.go.kr/)-'), 'https://www.example.go.kr/');
  const pages = doc(['제목 연수 안내', '2) 신청 방법: 연수원 홈페이지(https://www.example.go.kr/)-연수-수강신청', '3) 자료: https://example.com/list-에서 확인', ...FOOT]);
  pages[0].links = [{ url: 'https://www.example.go.kr/', y: 778 }];
  assert.deepEqual(parseDocument(pages, '2026-05-01').links, [{ url: 'https://www.example.go.kr/', label: '연수원 홈페이지' }, { url: 'https://example.com/list', label: '자료' }]);
});

/* 여러 기관 공문에서 나온 모양 */
const items = (rows, today = '2026-12-23') => parseDocument(doc(rows), today).items;

test('두 줄 제목, 기관 표어, 끝. 뒤의 글', () => {
  const r = parseDocument([[
    ...[['함께 여는 미래', 830, 9], ['예시교육청', 800, 20], ['수신 수신자 참조', 770, 12], ['2026학년도 학교 안전 자료 제출', 748, 12], ['계획 안내', 732, 12],
      ['1. 제출 기한: 2026. 5. 13.(수)', 700, 12], ['붙임 자료 1부. 끝.', 680, 12], ['2026. 9. 9.(수)까지 제출', 640, 12]].map(([s, y, h]) => ({ x: /자료 제출$|계획/.test(s) ? 110 : 60, y, w: s.length * 9, h, s })),
    { x: 60, y: 740, w: 30, h: 12, s: '제 목' },
    { x: 60, y: 600, w: 300, h: 12, s: FOOT[1] },
  ]], '2026-05-01');
  assert.match(r.title, /2026학년도 학교 안전 자료 제출 계획 안내/);
  assert.equal(r.sender, '예시교육청');
  assert.deepEqual(r.items.map(i => i.date), ['2026-05-13']);
});

test('번호 없는 시행일, 결재일, 발신일을 기준일로 쓴다', () => {
  const line = '가. 신청 기간: 2026. 6. 1.(월) ~ 6. 5.(금), 17:00까지';
  for (const [foot, on] of [['시 행 ( 2026. 5. 20. ) 접 수 ( 2026. 5. 21. )', '2026-05-20'], ['과장 전결 2026. 5. 20.', '2026-05-20'], ['발신일 : 2026. 5. 20.', '2026-05-20'], ['예시협회', '']]) {
    const r = parseDocument(doc(['제목 사업 안내', line, foot]), '2026-12-23');
    assert.equal(r.issued, on, foot);
    assert.deepEqual(r.items.map(i => [i.type, i.date, i.end, i.time]), [['submit', '2026-06-01', '2026-06-05', '17:00']], foot);
  }
  assert.equal(parseDocument(doc(['제목 시행 및 협조', '1. 관련: 예시과-1172(2026.3.24.)', '시행 운영과-8200 ( 2026. 3. 24. ) 접수']), '2026-12-23').docNo, '운영과-8200');
});

test('여러 모양의 기간', () => {
  const d = (t, b = '2026-05-01') => findDates(t, b).map(x => [x.iso, x.end]);
  assert.deepEqual(d('12월 1일(화)부터 12월 21일(월)까지 모집', '2026-12-01'), [['2026-12-01', '2026-12-21']]);
  assert.deepEqual(d('2027.1.13.~ 6.17. / 8.2.~ 10.21.', '2026-12-16'), [['2027-01-13', '2027-06-17'], ['2027-08-02', '2027-10-21']]);
  const [o] = items(['제목 봉사자 모집 안내', '가. 신청 기간: 2026. 12. 28.(월) ~ 모집인원 완료 시까지']);
  assert.deepEqual([o.type, o.date], ['submit', '']);
  assert.match(o.dateText, /모집인원 완료/);
});

test('할 일이 아닌 날짜는 뺀다', () => {
  const none = s => assert.deepEqual(items(['제목 사업 안내', s, ...FOOT]), [], s);
  none("※ 접수마감일('26. 12. 10.) 기준 재학생 대상");
  none('- 상품권 제공(7/29까지 교육에 참여한 학생 대상)');
  none('※ 신청 후 6. 4.(목) 오픈 예정인 누리집에 올리고');
  assert.deepEqual(items(['제목 공모전 기간연장 안내', '나. 공모기간 : 2026. 6. 1.(월) ~ 7. 20.(월) (※ 당초 6. 30.까지였으나 연장)', ...FOOT]).map(i => [i.type, i.end]), [['submit', '2026-07-20']]);
});

test('공모·설문·조사 기간은 할 일, 일시/장소는 나눠 읽는다', () => {
  const one = (...s) => items([...s, ...FOOT])[0];
  assert.equal(one('제목 우수사례 공모전 안내', '○ 공모기간: 2026. 6. 1.(월) ~ 6. 20.(토)').title, '우수사례 공모전 응모');
  assert.equal(one('제목 만족도 설문조사 협조 요청', '○ 설문기간: 2026. 6. 1.(월) ~ 6. 20.(토)').title, '만족도 설문조사 응답');
  const t = one('제목 「예시 포럼」 개최 안내 및 참석 협조 요청', '○ (일시/장소) 2026. 6. 3.(수) 14:00~16:00 / 예시회관 3층');
  assert.deepEqual([t.type, t.title, t.time, t.place], ['trip', '「예시 포럼」', '14:00', '예시회관 3층']);
});

test('같은 날 마감이라도 하는 일이 다르면 둘 다 남긴다', () => {
  assert.deepEqual(items(['제목 공모전 안내', '1) 참가 신청: 2026. 5. 11.(월) ~ 5. 22.(금) 15:00', '2) 작품 제출 마감: 2026. 5. 22.(금) 15:00', ...FOOT]).map(i => [i.title, i.end || i.date]), [['공모전 신청', '2026-05-22'], ['작품 제출', '2026-05-22']]);
});

test('설문·입금 기간은 할 일, 저쪽에서 보내오는 날은 일정', () => {
  const p = (...s) => items([...s, ...FOOT]).map(i => [i.type, i.end || i.date, i.time]);
  assert.deepEqual(p('제목 [협조] 교육지원청 평가 설문 참여 협조 요청', '가. 기간: 2026. 5. 11.(월) ~ 5. 15.(금) 12:00'), [['submit', '2026-05-15', '12:00']]);
  assert.deepEqual(p('제목 성금 모금 협조 요청', '2) 입금기간: 2026. 5. 13.(수) 9:00~15:00', '3) 제출기한: 2026. 5. 13.(수) 18:00'), [['submit', '2026-05-13', '15:00'], ['submit', '2026-05-13', '18:00']]);
  const r = items(['제목 [출장] 강연회 신청 안내', '가. 일시: 2026. 5. 20.(수) 15:00', '나. 장소: 예시교육청 대강당', '1) 참가 확정자 소속 기관에 5. 19.(화) 공문 발송 예정', '2. 출장 처리 바랍니다.', ...FOOT]);
  assert.deepEqual(r.map(i => [i.type, i.title, i.date]), [['trip', '강연회', '2026-05-20'], ['event', '공문 발송', '2026-05-19']]);
});

test('연주회는 출장으로 보지 않고, 근거 문서의 날짜는 읽지 않는다', () => {
  assert.deepEqual(items(['제목 예시중학교 정기연주회 안내', '가. 일시: 2026. 5. 20.(수) 18:30', '나. 장소: 예시중학교 체육관', ...FOOT]).map(i => [i.type, i.title]), [['event', '예시중학교 정기연주회']]);
  assert.deepEqual(items(['제목 유의사항 안내', '1. 관련', '가. 예시과-21391(2026. 5. 25.), 22851(2026. 6. 11.)', '나. 예시과-100(2026. 6. 1.)', '2. 2026. 9. 1.자 정기 인사 관련 내용입니다.', ...FOOT]), []);
});

test('시간이 아닌 숫자, 점이 더 찍힌 기간, 붙여 쓴 장소', () => {
  const [a] = items(['제목 직무연수 안내', '다. 연수기간: 2026.5.14.(목)~5.16.(토) [총 15시간 연수]', ...FOOT]);
  assert.deepEqual([a.end, a.time], ['2026-05-16', '']);
  assert.deepEqual(findDates('2026.12.14.(월) ~ . 12. 24.(목)', '2026-12-11').map(d => [d.iso, d.end]), [['2026-12-14', '2026-12-24']]);
  assert.equal(items(['제목 발표회 참석 안내', '가. 일시/장소: 2026. 5. 21.(목) 15:00~17:30/예시창조고', ...FOOT])[0].place, '예시창조고');
});

test('서비스 종료일과 그 전에 할 일을 나눈다', () => {
  assert.deepEqual(items(['제목 수료증 발급 안내', '나. 서비스 종료일: 2026. 5. 29.(금) 13:00, ※ 안전한 발급을 위해 5. 28.(목)까지 발급', ...FOOT]).map(i => [i.type, i.date, i.brief]), [['event', '2026-05-29', undefined], ['submit', '2026-05-28', '발급']]);
});

test('링크 이름이 없으면 딸린 항목에서 짧게 붙인다', () => {
  const r = parse(['제목 강연회 안내', '바. 신청: 아래 링크를 통한 온라인 신청', 'https://forms.gle/Abc', '사. 메일: http://hong@example.com', ...FOOT]);
  assert.deepEqual(r.links, [{ url: 'https://forms.gle/Abc', label: '신청 링크' }]);
});

/* 첨부 */
const tablePage = (before, rows) => { const page = doc(before)[0], t = table(rows, 800 - before.length * 20 + 12); page.push(...t.items); page.cells = t.cells; return [page]; };
const fill = (body, pages, school = '예시고등학교') => fillFromAttachments(parseDocument(doc([...body, ...FOOT]), '2026-05-01'), [{ name: '일정', pages }], school, '2026-05-01');

test('첨부의 표에서 우리 학교 줄만 출장으로 가져온다', () => {
  const pages = tablePage(['강의 일정'], [['소속교', '교사명', '일시', '장소'], ['보기고', '김하나', '5. 19.(화) 09:00', '가관'], ['예시고', '이두리', '5. 20.(수) 14:00', '나관'], ['예시고', '박세찬', '5. 20.(수) 14:00', '다관']]);
  const body = ['제목 [출장] 평가 직무연수 강사 명단 안내', '가. 연수일정: [붙임1] 참조', '2. 출장 처리 바랍니다.'];
  const r = fill(body, pages);
  assert.deepEqual(r.items.map(i => [i.type, i.title, i.brief, i.date, i.time, i.place, i.from]), [['trip', '평가 직무연수', '이두리', '2026-05-20', '14:00', '나관', '일정'], ['trip', '평가 직무연수', '박세찬', '2026-05-20', '14:00', '다관', '일정']]);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(fill(body, pages, '다른고등학교').missing, ['출장 날짜']); // 다른 학교 날짜를 우리 것처럼 보이지 않는다
});

test('첨부의 신청 기간은 가져오고 설명 속 날짜는 두고 온다', () => {
  const r = fill(['제목 교사 연수 협조 요청', '1. 붙임을 참고하시기 바랍니다.'], doc(['1. 신청 기간: 2026. 5. 6.(수) ~ 5. 13.(수) 17:00', '지난 5월 20일에는 강연이 열렸다.', '회원 정보는 2026. 12. 31.까지 보관']));
  assert.deepEqual(r.items.map(i => [i.type, i.end, i.time]), [['submit', '2026-05-13', '17:00']]);
});

test('요일이 틀린 기한은 첨부와 견준다', () => {
  const body = ['제목 연수 신청 안내', '가. 신청 기한: 2026. 5. 28.(월)'];
  assert.equal(fill(body, doc(['신청 기한: 2026. 5. 18.(월) 17:00'])).items[0].other, '2026-05-18');
  assert.equal(fill(body, doc(['신청 기한: 2026. 5. 28.(목) 17:00'])).items[0].badDay, undefined);
});

test('첨부를 볼 공문과 볼 만한 첨부', () => {
  assert.equal(needsAttachment(parse(['제목 자료 제출', '가. 제출 기한: 2026. 5. 13.(수) 17:00', ...FOOT])), false);
  assert.equal(needsAttachment(parse(['제목 자료 안내', '1. 붙임을 참고하시기 바랍니다.', ...FOOT])), true);
  assert.deepEqual(['연수 운영 계획', '계획 및 신청서', '신청서', '예시 조례 일부개정조례', '학교평가 보고서'].map(usefulAttachment), [true, true, false, false, false]);
});

test('어느 학교든 줄여 적은 이름까지 알아본다', () => {
  for (const [school, cell] of [['보람초등학교', '보람초'], ['한빛중학교', '한빛중학교'], ['한빛중학교', '한빛중'], ['한빛여자중학교', '한빛여중'], ['한빛여자고등학교', '한빛여고'], ['새솔공업고등학교', '새솔공고'], ['새솔외국어고등학교', '새솔외고'], ['새솔과학고등학교', '새솔과학고'], ['새솔유치원', '새솔유치원']]) {
    const pages = tablePage(['일정'], [['소속교', '교사명', '일시'], [`큰${cell}`, '김하나', '5. 19.(화) 09:00'], [cell, '이두리', '5. 20.(수) 14:00']]);
    assert.deepEqual(fill(['제목 [출장] 연수 안내', '1. 출장 처리 바랍니다.'], pages, school).items.map(i => i.date), ['2026-05-20'], cell);
    assert.equal(parse(['제목 안내', '시행 교육과-1 ( 2026. 5. 4. ) 접수 ' + school + '-77 ( 2026. 5. 6. )']).recvNo, school + '-77');
  }
});

test('직접 적은 학교는 줄여 적어도 알아본다', () => {
  for (const [typed, cell] of [['한빛중', '한빛중학교'], ['한빛중', '한빛중'], ['보람초', '보람초등학교'], ['한빛여고', '한빛여고'], ['새솔분교', '새솔분교']]) {
    const pages = tablePage(['일정'], [['소속교', '교사명', '일시'], [`큰${cell}`, '김하나', '5. 19.(화) 09:00'], [cell, '이두리', '5. 20.(수) 14:00']]);
    assert.deepEqual(fill(['제목 [출장] 연수 안내', '1. 출장 처리 바랍니다.'], pages, typed).items.map(i => i.date), ['2026-05-20'], typed);
  }
});

test('명단에 내 이름이 있으면 내 줄만, 없으면 모두', () => {
  const it = (source, type = 'trip') => ({ type, source }), l = [it('예시고 - 이두리 - 영어: 5. 20.'), it('예시고 - 박세찬 - 과학: 5. 21.'), it('1. 신청 기한: 5. 13.', 'submit')];
  assert.deepEqual(onlyMine(l, '이두리'), [l[0], l[2]]);
  assert.deepEqual(onlyMine(l, '이 두리'), [l[0], l[2]]);
  for (const n of ['', '이두', '최없음', '.*']) assert.deepEqual(onlyMine(l, n), l, n);
});
