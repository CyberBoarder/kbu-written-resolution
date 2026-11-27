// 서면결의서 양식 렌더 (위원 팝업 · 관리자 일괄 출력 · 메일 PDF 공용)
// 첨부 구글 문서의 "안건 서면결의서" 탭과 같은 배치·글자 크기·열 너비(pt)를 따른다. 설계서 2절.
(function (root) {
  'use strict';
  const CHOICES = ['원안찬성', '반대', '수정의견'];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const br = (v) => esc(v).replace(/\n/g, '<br/>');

  const CSS = `
@page { size: A4; margin: 18mm 0 }
.rf-page { box-sizing: border-box; width: 595pt; margin: 0 auto; padding: 24pt 61pt 20pt; background: #fff; color: #000;
  font-family: Arial, "Noto Sans KR", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif; page-break-after: always; break-after: page }
.rf-page:last-child { page-break-after: auto; break-after: auto }
.rf-page p { margin: 0; line-height: 1.15 }
.rf-gap { height: 13pt }
.rf-title { font-size: 20pt; font-weight: 700; text-align: center }
.rf-h { font-size: 15pt; font-weight: 700 }
.rf-t { font-size: 13pt }
.rf-vote, .rf-sign { border-collapse: collapse; table-layout: fixed; margin-left: -10pt }
.rf-vote td { border: 1pt solid #000; text-align: center; font-size: 12pt; padding: 2pt 5pt; vertical-align: middle; word-break: keep-all; overflow-wrap: anywhere }
.rf-vote tr.rf-head td { background: #d9d9d9; font-weight: 700; height: 34.6pt }
.rf-vote tr.rf-row td { height: 58pt }
.rf-sign td { border: 1pt solid #fff; font-size: 11pt; padding: 2pt 5pt; height: 55.4pt; vertical-align: middle; white-space: nowrap }
.rf-sign td.rf-c { text-align: center }
.rf-sigcell { font-size: 9pt; text-align: center }
.rf-sigcell img { height: 34pt; max-width: 75pt; object-fit: contain; vertical-align: middle }
.rf-receipt { margin-top: 18pt; font-size: 8pt; color: #555; text-align: center }
@media screen { .rf-page { box-shadow: 0 1px 4px rgba(0,0,0,.15); margin-bottom: 16pt } }
@media print { body { margin: 0; background: #fff } }`;

  // data: { form, committeeLabel, agenda:[{id,title,formTitle}], member:{org,position,name}, vote?:{items:{[agendaId]:{choice,opinion}}, signature, receiptNo, submittedAt, confirmCode} }
  function page(data) {
    const f = data.form, m = data.member || {}, v = data.vote;
    const mark = (a, c) => {
      const it = v && v.items[a.id];
      if (!it || it.choice !== c) return '';
      return c === '수정의견' && it.opinion ? `○ ${br(it.opinion)}` : '○';
    };
    const rows = data.agenda.map((a) => `<tr class="rf-row"><td>${br(a.formTitle || a.title)}</td>${CHOICES.map((c) => `<td>${mark(a, c)}</td>`).join('')}</tr>`).join('');
    const sig = v && v.signature ? `<img alt="서명" src="${esc(v.signature)}"/>` : '(서명)';
    const receipt = v && v.receiptNo
      ? `<p class="rf-receipt">접수번호 ${esc(v.receiptNo)} · 접수 ${esc(kst(v.submittedAt))} KST · 확인코드 ${esc(v.confirmCode)}</p>` : '';
    return `<section class="rf-page">
<p class="rf-gap"></p>
<p class="rf-title">${esc(f.title)}</p>
<p class="rf-gap"></p>
<p class="rf-h">1. 서면결의 개요</p>
<p class="rf-t">■ 위원회명 : ${esc(f.committeeLabel)}</p>
<p class="rf-t">■ 결의일자 : ${esc(f.dateLabel)}</p>
<p class="rf-gap"></p>
<p class="rf-h">2. 안건</p>
${data.agenda.map((a) => `<p class="rf-t">■ ${esc(a.title)}</p>`).join('\n')}
<p class="rf-t"> ${esc(f.agendaNote)}</p>
<p class="rf-gap"></p>
<p class="rf-h">3. 위원의견서</p>
<p class="rf-t">${esc(f.intro)}</p>
<table class="rf-vote"><colgroup><col style="width:174.8pt"/><col style="width:54.8pt"/><col style="width:54.8pt"/><col style="width:187.5pt"/></colgroup>
<tr class="rf-head"><td>안건</td>${CHOICES.map((c) => `<td>${c}</td>`).join('')}</tr>${rows}</table>
<p class="rf-gap"></p><p class="rf-gap"></p>
<p class="rf-t" style="text-align:center">${esc(f.signDate)}</p>
<p class="rf-gap"></p><p class="rf-gap"></p><p class="rf-gap"></p>
<table class="rf-sign"><colgroup><col style="width:48pt"/><col style="width:110.2pt"/><col style="width:12.8pt"/><col style="width:54.8pt"/><col style="width:65.2pt"/><col style="width:12.8pt"/><col style="width:50.2pt"/><col style="width:45.8pt"/><col style="width:71.2pt"/></colgroup>
<tr><td>■ 소속:</td><td>${esc(m.org)}</td><td></td><td>■ 직위:</td><td>${esc(m.position)}</td><td></td><td>■ 성명:</td><td class="rf-c">${esc(m.name)}</td><td class="rf-sigcell">${sig}</td></tr></table>
${receipt}
</section>`;
  }

  function kst(iso) {
    if (!iso) return '';
    const d = new Date(new Date(iso).getTime() + 9 * 3600e3);
    return d.toISOString().slice(0, 19).replace('T', ' ');
  }

  // 인쇄·PDF·메일용 완전한 HTML 문서
  function documentHtml(pages, title) {
    return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>${esc(title || '서면결의서')}</title><style>body{margin:0;background:#f1f5f9}${CSS}</style></head><body>${pages.join('\n')}</body></html>`;
  }

  const api = { CHOICES, CSS, page, documentHtml, kst, esc };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.ResolutionForm = api;
})(this);
