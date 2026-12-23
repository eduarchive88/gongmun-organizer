import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFileName, stripCopyMark, safeName, findDates, parseDocument, cleanUrl } from '../js/parser.js';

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
