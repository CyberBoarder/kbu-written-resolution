// 관리자 화면
'use strict';
const $ = (id) => document.getElementById(id);
const F = window.ResolutionForm;
const esc = F.esc;
let S = null, meetingId = null, timer = null;
document.head.insertAdjacentHTML('beforeend', `<style>${F.CSS}</style>`);

async function api(path, method = 'GET', body) {
  const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && !path.endsWith('/login')) { showLogin(); throw new Error(j.error); }
  if (!r.ok) throw new Error(j.error || `오류 (${r.status})`);
  return j;
}
const toLocal = (iso) => (iso ? F.kst(iso).slice(0, 16).replace(' ', 'T') : '');
const fromLocal = (v) => (v ? `${v}:00+09:00` : '');

function showLogin() { $('login').hidden = false; $('app').hidden = true; clearInterval(timer); }
function showCode(code, what) {
  $('code-box').hidden = false;
  $('code-box').innerHTML = `${esc(what)} 위원 입장 코드: <span class="code">${esc(code)}</span><br/><span class="muted">이 화면을 벗어나면 다시 볼 수 없습니다. 위원 안내문에 적어 두세요. 안내 링크: <b>${esc(location.origin)}/?code=${esc(code)}</b></span>`;
}

async function loadMeetings(select) {
  const { meetings } = await api('/api/admin/meetings');
  const statusName = { draft: '준비', open: '진행', closed: '마감', archived: '보관' };
  $('meeting').innerHTML = meetings.map((m) => `<option value="${m.id}">#${m.id} ${esc(m.title)} [${statusName[m.status]}${m.status === 'open' && !m.open ? '·기간 외' : ''}]</option>`).join('');
  // 기본 선택: 보관되지 않은 회의 중 가장 오래된 것(진행 중인 본 회의) → 없으면 마지막 회의
  meetingId = select || meetingId || (meetings.find((m) => m.status !== 'archived') || meetings[meetings.length - 1])?.id;
  if (meetingId) $('meeting').value = meetingId;
  $('login').hidden = true; $('app').hidden = false;
  await refresh(true);
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden) refresh(false).catch(() => {}); }, 10000);
}

async function refresh(full) {
  if (!meetingId) { $('hd-sub').textContent = '회의가 없습니다. "회의 파일 가져오기"로 등록하세요.'; return; }
  S = await api(`/api/admin/meeting/${meetingId}`);
  $('hd-sub').textContent = `${S.committee.name} · ${S.meeting.title}`;
  renderStatus(); renderResults(); renderLog();
  if (full) { renderSettings(); renderAgenda(); renderMembers(); renderPrint(); }
  $('dl-csv').href = `/api/admin/meeting/${meetingId}/export.csv`;
}

// ---------- 진행 현황 ----------
function choicesText(v) {
  return S.agenda.map((a) => { const it = v.items[a.id]; return it ? `${it.choice}${it.opinion ? `: ${it.opinion}` : ''}` : ''; }).join(' / ');
}
function renderStatus() {
  const r = S.results, c = (s) => S.roster.filter((x) => x.status === s).length;
  $('kpi').innerHTML = `<div>재적<b>${r.total}</b></div><div>제출<b>${r.submitted}</b></div><div>미제출<b>${r.total - r.submitted}</b></div><div>열람·입장 중<b>${c('자료열람') + c('입장')}</b></div><div>상태<b style="font-size:18px">${S.meeting.open ? '제출 가능' : '제출 불가'}</b></div>`;
  $('updated').textContent = `최근 ${new Date().toLocaleTimeString('ko-KR')}`;
  const cls = { 제출완료: 'done', 자료열람: 'mid', 입장: 'mid' };
  $('roster').innerHTML = S.roster.map((m) => `<tr>
    <td>${m.seq}</td><td>${esc(m.org)} ${esc(m.position)}</td><td>${esc(m.name)}</td>
    <td><span class="tag ${cls[m.status] || ''}">${m.status}</span></td>
    <td>${m.vote ? esc(choicesText(m.vote)) : ''}</td>
    <td>${m.vote ? `${esc(m.vote.receiptNo)}<br/><span class="muted">${esc(F.kst(m.vote.submittedAt))}</span>` : ''}</td>
    <td style="white-space:nowrap">${m.vote ? `<button data-view="${m.id}">결의서</button> <button class="sub" data-mail="${m.vote.id}" ${S.mailEnabled && m.email ? '' : 'disabled'}>메일</button> <button class="danger" data-void="${m.vote.id}">무효화</button>` : ''}</td></tr>`).join('');
  $('voided').innerHTML = S.voided.length ? `<h3>무효화된 제출 (보관)</h3><table class="list"><tr><th>성명</th><th>접수번호</th><th>의견</th><th>무효화</th><th></th></tr>${S.voided.map((v) => `<tr><td>${esc(v.name)}</td><td>${esc(v.receiptNo)}</td><td>${esc(choicesText(v))}</td><td>${esc(F.kst(v.voidedAt))}<br/><span class="muted">${esc(v.voidReason)}</span></td><td><button class="sub" data-view-void="${v.id}">결의서</button></td></tr>`).join('')}</table>` : '';
}

function pageFor(m, vote) {
  return F.page({ form: S.meeting.form, agenda: S.agenda, member: m, vote });
}
function printPages(pages, title) {
  const w = window.open('', '_blank');
  if (!w) return alert('팝업이 차단되었습니다. 이 사이트의 팝업을 허용하세요.');
  w.document.write(F.documentHtml(pages, title));
  w.document.close();
  w.onload = () => { w.focus(); w.print(); };
}

document.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  try {
    if (t.dataset.view) { const m = S.roster.find((x) => x.id === Number(t.dataset.view)); printPages([pageFor(m, m.vote)], `${S.meeting.form.title} - ${m.name}`); }
    if (t.dataset.viewVoid) {
      const v = S.voided.find((x) => x.id === Number(t.dataset.viewVoid));
      const m = S.roster.find((x) => x.name === v.name) || { name: v.name };
      printPages([pageFor(m, v)], `[무효] ${v.name}`);
    }
    if (t.dataset.mail) { const r = await api(`/api/admin/vote/${t.dataset.mail}/mail`, 'POST', {}); alert(`${r.to} 로 보냈습니다.`); await refresh(false); }
    if (t.dataset.void) {
      const reason = prompt('무효화 사유를 입력하세요. (원본은 보관되고, 위원은 다시 제출할 수 있게 됩니다)');
      if (!reason) return;
      await api(`/api/admin/vote/${t.dataset.void}/void`, 'POST', { reason }); await refresh(false);
    }
    if (t.dataset.tab) {
      document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b === t));
      document.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== t.dataset.tab; });
      if (t.dataset.tab === 'print') renderPrint();
    }
  } catch (x) { alert(x.message); }
});

// ---------- 집계 ----------
function renderResults() {
  const r = S.results;
  $('results').innerHTML = `<h2>결과 집계</h2>
    <p>재적 <b>${r.total}</b>명 · 제출 <b>${r.submitted}</b>명 · 재적 과반 제출: <b>${r.quorum ? '충족' : '미충족'}</b></p>
    ${r.agenda.map((a) => `<h3>■ ${esc(a.title)}</h3>
      <div class="kpi">${F.CHOICES.map((c) => `<div>${c}<b>${a.counts[c]}</b></div>`).join('')}<div>제출자 과반 원안찬성<b style="font-size:18px">${a.approveMajority ? '예' : '아니오'}</b></div></div>
      ${a.opinions.length ? `<table class="list"><tr><th>위원</th><th>수정의견</th></tr>${a.opinions.map((o) => `<tr><td>${esc(o.name)}</td><td>${esc(o.opinion)}</td></tr>`).join('')}</table>` : ''}`).join('')}
    <p class="muted">의결 기준은 위원회 규정을 따릅니다. 위 수치는 참고용입니다.</p>`;
}

// ---------- 출력 ----------
function renderPrint() {
  const wrap = $('print-preview'), inner = wrap.firstElementChild;
  const first = S.roster.find((m) => m.vote) || S.roster[0];
  inner.innerHTML = first ? pageFor(first, first.vote) : '';
  requestAnimationFrame(() => { const s = Math.min(1, wrap.clientWidth / inner.offsetWidth || 1); inner.style.transform = `scale(${s})`; wrap.style.height = `${inner.offsetHeight * s}px`; });
}
$('print-all').onclick = () => printPages(S.roster.map((m) => pageFor(m, m.vote)), `${S.meeting.form.title} (전체)`);
$('print-done').onclick = () => { const d = S.roster.filter((m) => m.vote); if (!d.length) return alert('제출한 위원이 없습니다.'); printPages(d.map((m) => pageFor(m, m.vote)), `${S.meeting.form.title} (제출자)`); };

// ---------- 설정 ----------
function renderSettings() {
  const f = $('settings'), m = S.meeting;
  for (const el of f.elements) {
    if (!el.name) continue;
    const [a, b] = el.name.split('.');
    const v = b ? m[a][b] : m[a];
    el.value = el.type === 'datetime-local' ? toLocal(v) : v ?? '';
  }
}
$('settings').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target, body = { form: {} };
  for (const el of f.elements) {
    if (!el.name) continue;
    const [a, b] = el.name.split('.');
    const v = el.type === 'datetime-local' ? fromLocal(el.value) : el.value;
    if (b) body.form[b] = v; else body[a] = v;
  }
  try { $('settings-err').textContent = ''; S = await api(`/api/admin/meeting/${meetingId}`, 'PUT', body); await loadMeetings(meetingId); $('settings-err').textContent = '저장했습니다.'; }
  catch (x) { $('settings-err').textContent = x.message; }
};
$('reissue').onclick = async () => {
  if (!confirm('입장 코드를 새로 발급하면 이전 코드로는 입장할 수 없습니다. 계속할까요?')) return;
  const r = await api(`/api/admin/meeting/${meetingId}/code`, 'POST', {}); showCode(r.code, '새');
};

// ---------- 안건 ----------
function agendaRow(a) {
  return `<div class="card" style="background:#f8fafc" data-aid="${a.id || ''}">
    <label class="field"><span>안건명</span><input type="text" data-k="title" value="${esc(a.title)}"/></label>
    <label class="field"><span>결의서 표기 (의견표 첫 칸)</span><textarea data-k="formTitle" style="min-height:50px">${esc(a.formTitle)}</textarea></label>
    ${a.id ? `<div class="row" style="align-items:center">
      <span class="muted">심의자료: ${a.material ? `<a href="/api/admin/agenda/${a.id}/material" target="_blank" rel="noopener">보기</a>` : '없음'}</span>
      <input type="file" accept=".pdf,.html,.png,.jpg,.jpeg" data-upload="${a.id}"/></div>` : '<p class="muted">저장한 뒤 심의자료를 올릴 수 있습니다.</p>'}
    <p><button type="button" class="sub" data-remove style="padding:6px 10px;font-size:13px">이 안건 빼기</button></p></div>`;
}
function renderAgenda() { $('agenda-list').innerHTML = S.agenda.map(agendaRow).join(''); }
$('agenda-add').onclick = () => $('agenda-list').insertAdjacentHTML('beforeend', agendaRow({ title: '', formTitle: '' }));
$('agenda-list').onclick = (e) => { if (e.target.dataset.remove !== undefined) e.target.closest('[data-aid]').remove(); };
$('agenda-list').onchange = async (e) => {
  const id = e.target.dataset.upload, file = e.target.files?.[0];
  if (!id || !file) return;
  try {
    const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(file); });
    await api(`/api/admin/agenda/${id}/material`, 'POST', { filename: file.name, data });
    await refresh(true); $('agenda-err').textContent = '심의자료를 올렸습니다.';
  } catch (x) { $('agenda-err').textContent = x.message; }
};
$('agenda-save').onclick = async () => {
  const items = [...$('agenda-list').querySelectorAll('[data-aid]')].map((el) => ({
    id: Number(el.dataset.aid) || undefined, title: el.querySelector('[data-k=title]').value, formTitle: el.querySelector('[data-k=formTitle]').value,
  }));
  try { S = await api(`/api/admin/meeting/${meetingId}/agenda`, 'PUT', { items }); await refresh(true); $('agenda-err').textContent = '저장했습니다.'; }
  catch (x) { $('agenda-err').textContent = x.message; }
};

// ---------- 명단 ----------
function renderMembers() { $('members-tsv').value = S.roster.map((m) => [m.org, m.position, m.name, m.email].join('\t')).join('\n'); }
$('members-save').onclick = async () => {
  const rows = $('members-tsv').value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const c = l.includes('\t') ? l.split('\t') : l.split(',');
    return { org: c[0], position: c[1], name: c[2], email: c[3] };
  });
  try { $('members-err').textContent = ''; await api(`/api/admin/meeting/${meetingId}/members`, 'PUT', { rows }); await refresh(true); $('members-err').textContent = `${rows.length}명 저장했습니다.`; }
  catch (x) { $('members-err').textContent = x.message; }
};

// ---------- 로그 ----------
function renderLog() {
  $('mail-log').innerHTML = S.mail.slice().reverse().map((m) => {
    const who = S.roster.find((x) => x.id === m.memberId);
    return `<tr><td>${esc(F.kst(m.sentAt))}</td><td>${esc(who ? who.name : m.memberId)}</td><td>${esc(m.to)}</td><td>${m.by === 'admin' ? '관리자' : '위원'}</td><td>${esc(m.result)}</td></tr>`;
  }).join('');
}
$('load-audit').onclick = async () => {
  const { log } = await api(`/api/admin/meeting/${meetingId}/audit`);
  $('audit').innerHTML = log.map((l) => `<tr><td>${esc(F.kst(l.at))}</td><td>${esc(l.actor)}</td><td>${esc(l.action)}</td><td>${esc(l.detail)}</td><td>${esc(l.ip)}</td></tr>`).join('');
};

// ---------- 회의 ----------
$('meeting').onchange = async () => { meetingId = Number($('meeting').value); $('code-box').hidden = true; await refresh(true); };
$('btn-import').onclick = () => $('import-file').click();
$('import-file').onchange = async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    const r = await api('/api/admin/import', 'POST', JSON.parse(await file.text()));
    await loadMeetings(r.id); showCode(r.code, '가져온 회의의');
  } catch (x) { alert(`가져오기 실패: ${x.message}`); }
};
$('btn-copy').onclick = async () => {
  const title = prompt('새 서면결의 이름 (양식 문구와 명단을 복사합니다. 안건·자료는 새로 등록하세요)');
  if (!title) return;
  try { const r = await api('/api/admin/meetings', 'POST', { copyFrom: meetingId, title }); await loadMeetings(r.id); showCode(r.code, '새 회의의'); }
  catch (x) { alert(x.message); }
};
$('btn-logout').onclick = async () => { await api('/api/admin/logout', 'POST', {}).catch(() => {}); showLogin(); };
$('login').onsubmit = async (e) => {
  e.preventDefault();
  try { await api('/api/admin/login', 'POST', { password: $('pw').value }); $('pw').value = ''; await loadMeetings(); }
  catch (x) { $('login-err').textContent = x.message; }
};

loadMeetings().catch(() => showLogin());
