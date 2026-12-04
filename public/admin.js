// 관리자 화면
'use strict';
const $ = (id) => document.getElementById(id);
const F = window.ResolutionForm;
const esc = F.esc;
let S = null, meetingId = null, timer = null, ME = null, MANAGERS = [], rows = [];
document.head.insertAdjacentHTML('beforeend', `<style>${F.CSS}</style>`);

async function api(path, method = 'GET', body) {
  const r = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && !path.endsWith('/login')) { showLogin(); throw new Error(j.error); }
  if (!r.ok) throw Object.assign(new Error(j.error || `오류 (${r.status})`), { retryAfter: j.retryAfter });
  return j;
}
const toLocal = (iso) => (iso ? F.kst(iso).slice(0, 16).replace(' ', 'T') : '');
const fromLocal = (v) => (v ? `${v}:00+09:00` : '');

function showLogin() {
  $('login').hidden = false; $('app').hidden = true; $('hd-actions').hidden = true; $('hd-sub').textContent = '로그인하세요.';
  ME = null; meetingId = null; S = null; MANAGERS = []; rows = []; clearInterval(timer);
  // 이전 사용자의 입장 코드·비밀번호 안내, 목록이 다음 로그인 사용자에게 보이지 않게 지움
  for (const id of ['code-box', 'mgr-pw']) { $(id).hidden = true; $(id).innerHTML = ''; }
  for (const id of ['meeting', 'roster', 'voided', 'results', 'members-body', 'mgr-list', 'mail-log', 'audit', 'agenda-list']) $(id).innerHTML = '';
}
const codes = {};   // 회의별로 이번 접속에서 본 입장 코드 (안내 메일에 자동 입력, 서버에는 해시만 있음)
// 버튼을 n초 동안 막고 남은 시간을 표시 (재발송 제한)
function cooldown(btn, sec, label) {
  if (!sec || sec <= 0) return;
  const text = label || btn.textContent; btn.disabled = true;
  const tick = () => { if (sec <= 0) { btn.disabled = false; btn.textContent = text; return; } btn.textContent = `${text} (${sec--}초)`; setTimeout(tick, 1000); };
  tick();
}
function showCode(code, what) {
  if (meetingId) codes[meetingId] = code;
  $('code-box').hidden = false;
  $('code-box').innerHTML = `${esc(what)} 위원 입장 코드: <span class="code">${esc(code)}</span><br/><span class="muted">이 화면을 벗어나면 다시 볼 수 없습니다. 위원 안내문에 적어 두세요. 안내 링크: <b>${esc(location.origin)}/?code=${esc(code)}</b></span>`;
}

async function loadMeetings(select) {
  if (!ME) {
    ME = await api('/api/admin/me');
    $('hd-user').textContent = ME.role === 'super' ? '전체 관리자' : `담당자 ${ME.name} (${ME.loginId})`;
    $('hd-actions').hidden = false;
    $('btn-password').hidden = ME.role === 'super';
    document.querySelectorAll('[data-super]').forEach((el) => { el.hidden = ME.role !== 'super'; });
    if (ME.role === 'super') await loadManagers();
  }
  const { meetings } = await api('/api/admin/meetings');
  const statusName = { draft: '준비', open: '진행', closed: '마감', archived: '보관' };
  $('meeting').innerHTML = meetings.map((m) => `<option value="${m.id}">#${m.id} ${esc(m.title)} [${statusName[m.status]}${m.status === 'open' && !m.open ? '·기간 외' : ''}]${ME.role === 'super' ? ` · ${esc(m.ownerName || '담당자 없음')}` : ''}</option>`).join('');
  const none = !meetings.length;
  $('empty').hidden = !none; $('tabs').hidden = none; $('btn-copy').hidden = none; $('btn-preview').hidden = none; $('meeting').disabled = none;
  document.querySelectorAll('[data-panel]').forEach((p) => { if (none) p.hidden = true; else p.hidden = p.dataset.panel !== (document.querySelector('#tabs button.on')?.dataset.tab || 'status'); });
  // 기본 선택: 보관되지 않은 회의 중 가장 오래된 것(진행 중인 본 회의) → 없으면 마지막 회의
  meetingId = select || meetingId || (meetings.find((m) => m.status !== 'archived') || meetings[meetings.length - 1])?.id;
  if (meetingId) $('meeting').value = meetingId;
  $('login').hidden = true; $('app').hidden = false;
  await refresh(true);
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden) refresh(false).catch(() => {}); }, 10000);
}

async function refresh(full) {
  if (!meetingId) { $('hd-sub').textContent = '담당 회의가 없습니다.'; return; }
  S = await api(`/api/admin/meeting/${meetingId}`);
  $('hd-sub').textContent = `${S.committee.name} · ${S.meeting.title}`;
  renderStatus(); renderResults(); renderLog(); renderDrive();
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
    <td><span class="tag ${cls[m.status] || ''}">${m.status}</span>${m.invitedAt ? `<br/><span class="muted" style="font-size:12px">안내 ${esc(F.kst(m.invitedAt).slice(5, 16))}</span>` : ''}</td>
    <td>${m.vote ? esc(choicesText(m.vote)) : ''}</td>
    <td>${m.vote ? `${esc(m.vote.receiptNo)}<br/><span class="muted">${esc(F.kst(m.vote.submittedAt))}</span>${driveTag(m.vote.id)}` : ''}</td>
    <td style="white-space:nowrap">${m.vote ? `<button data-view="${m.id}">결의서</button> <button class="sub" data-mail="${m.vote.id}" ${S.mailEnabled && m.email ? '' : 'disabled'}>메일</button> <button class="danger" data-void="${m.vote.id}">무효화</button>` : m.firstSeenAt ? `<button class="sub" data-reset="${m.id}" title="입장·동의·자료열람 기록을 지워 미입장으로 되돌립니다">입장 초기화</button>` : ''}</td></tr>`).join('');
  $('voided').innerHTML = S.voided.length ? `<h3>무효화된 제출 (보관)</h3><table class="list"><tr><th>성명</th><th>접수번호</th><th>의견</th><th>무효화</th><th></th></tr>${S.voided.map((v) => `<tr><td>${esc(v.name)}</td><td>${esc(v.receiptNo)}</td><td>${esc(choicesText(v))}</td><td>${esc(F.kst(v.voidedAt))}<br/><span class="muted">${esc(v.voidReason)}</span></td><td><button class="sub" data-view-void="${v.id}">결의서</button></td></tr>`).join('')}</table>` : '';
}

function driveTag(voteId) {
  if (!S.meeting.driveFolderId) return '';
  const d = S.drive[voteId] || {};
  if (d.url) return `<br/><a href="${esc(d.url)}" target="_blank" rel="noopener" class="tag done">드라이브 저장됨</a>`;
  return d.error ? `<br/><span class="tag" style="background:#fee2e2;color:#b91c1c" title="${esc(d.error)}">드라이브 저장 실패</span>` : '<br/><span class="tag mid">드라이브 저장 중</span>';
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
    if (t.dataset.mail) {
      const m = S.roster.find((x) => x.vote && x.vote.id === Number(t.dataset.mail));
      if (!confirm(`${m ? `${m.org} ${m.position} ${m.name}` : '이 위원'} 님께 제출한 결의서를 메일로 다시 보낼까요?`)) return;
      const r = await api(`/api/admin/vote/${t.dataset.mail}/mail`, 'POST', {}); alert(`${r.to} 로 보냈습니다.`); await refresh(false); }
    if (t.dataset.reset) {
      const m = S.roster.find((x) => x.id === Number(t.dataset.reset));
      if (!confirm(`${m.org} ${m.position} ${m.name} 님의 진행 상태(${m.status})를 '미입장'으로 초기화할까요?\n위원은 다시 입장하면 본인 확인·동의·자료 확인부터 진행합니다. 기록은 감사 로그에 남습니다.`)) return;
      await api(`/api/admin/meeting/${meetingId}/reset-progress`, 'POST', { memberId: m.id }); await refresh(false);
    }
    if (t.id === 'reset-all') {
      const n = S.roster.filter((x) => !x.vote && x.firstSeenAt).length;
      if (!n) return alert('초기화할 위원이 없습니다(입장·자료열람 상태인 미제출 위원 없음).');
      if (!confirm(`제출하지 않은 위원 중 입장·자료열람 상태인 ${n}명을 모두 '미입장'으로 초기화할까요?\n제출한 위원은 바뀌지 않습니다.`)) return;
      const r = await api(`/api/admin/meeting/${meetingId}/reset-progress`, 'POST', {}); alert(`${r.count}명을 초기화했습니다.`); await refresh(false);
    }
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
function renderDrive() {
  $('drive-box').hidden = !S.meeting.driveFolderId;
  if (!S.meeting.driveFolderId) return;
  const saved = S.roster.filter((m) => m.vote && (S.drive[m.vote.id] || {}).url).length, sub = S.roster.filter((m) => m.vote).length;
  const b = S.meeting.driveBundle;
  $('drive-info').innerHTML = `제출 ${sub}건 중 <b>${saved}건</b> 드라이브 저장됨. <a href="https://drive.google.com/drive/folders/${esc(S.meeting.driveFolderId)}" target="_blank" rel="noopener">저장 폴더 열기</a>`
    + (b ? ` · 마지막 묶음 저장 ${esc(F.kst(b.at))} (<a href="${esc(b.pdf)}" target="_blank" rel="noopener">PDF</a>, <a href="${esc(b.csv)}" target="_blank" rel="noopener">CSV</a>)` : '')
    + (S.driveEnabled ? '' : ' <b style="color:#b91c1c">릴레이가 설정되지 않아 저장되지 않습니다.</b>');
}
async function driveAction(path, btn, msgEl, okText) {
  btn.disabled = true; $(msgEl).textContent = '처리 중입니다… (최대 1~2분)';
  try { const r = await api(`/api/admin/meeting/${meetingId}/drive/${path}`, 'POST', {}); $(msgEl).textContent = okText(r); await refresh(false); }
  catch (x) { $(msgEl).textContent = x.message; } finally { btn.disabled = false; }
}
$('drive-retry').onclick = (e) => driveAction('retry', e.target, 'drive-msg', (r) => `${r.saved}건 저장${r.failed ? `, ${r.failed}건 실패: ${r.error}` : ''}`);
$('drive-bundle').onclick = (e) => driveAction('bundle', e.target, 'drive-msg', () => '전체 결의서 PDF와 결과 CSV를 저장했습니다.');
$('drive-check').onclick = (e) => {
  if (!S.meeting.driveFolderId) { $('drive-check-msg').textContent = '폴더 링크를 넣고 먼저 "저장"을 누르세요.'; return; }
  driveAction('check', e.target, 'drive-check-msg', (r) => `연결됨: "${r.folderName}" 폴더에 저장합니다.`);
};
function renderPrint() {
  const wrap = $('print-preview'), inner = wrap.firstElementChild;
  const first = S.roster.find((m) => m.vote) || S.roster[0];
  inner.innerHTML = first ? pageFor(first, first.vote) : '';
  requestAnimationFrame(() => { const s = Math.min(1, wrap.clientWidth / inner.offsetWidth || 1); inner.style.transform = `scale(${s})`; wrap.style.height = `${inner.offsetHeight * s}px`; });
}
$('print-all').onclick = () => printPages(S.roster.map((m) => pageFor(m, m.vote)), `${S.meeting.form.title} (전체)`);
$('print-done').onclick = () => { const d = S.roster.filter((m) => m.vote); if (!d.length) return alert('제출한 위원이 없습니다.'); printPages(d.map((m) => pageFor(m, m.vote)), `${S.meeting.form.title} (제출자)`); };

// ---------- 설정 ----------
function fillOwner() {
  $('owner-select').innerHTML = '<option value="">담당자 없음 (전체 관리자만 봄)</option>' + MANAGERS.map((x) => `<option value="${x.id}">${esc(x.name)} (${esc(x.loginId)})${x.active ? '' : ' - 사용중지'}</option>`).join('');
}
function renderSettings() {
  const f = $('settings'), m = S.meeting;
  if (ME.role === 'super') fillOwner();
  if (!$('mail-test-to').value) $('mail-test-to').value = ME.email || '';
  for (const el of f.elements) {
    if (!el.name) continue;
    const [a, b] = el.name.split('.');
    const v = a === 'committeeName' ? S.committee.name : a === 'driveFolder' ? (m.driveFolderId ? `https://drive.google.com/drive/folders/${m.driveFolderId}` : '') : b ? (m[a] || {})[b] : m[a];
    el.value = el.type === 'datetime-local' ? toLocal(v) : v ?? '';
  }
}
$('settings').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target, body = { form: {} };
  for (const el of f.elements) {
    if (!el.name || (el.name === 'ownerId' && ME.role !== 'super')) continue;
    const [a, b] = el.name.split('.');
    const v = el.type === 'datetime-local' ? fromLocal(el.value) : el.value;
    if (b) (body[a] = body[a] || {})[b] = v; else body[a] = v;
  }
  const wasOpen = S.meeting.status === 'open';
  try { $('settings-err').textContent = ''; S = await api(`/api/admin/meeting/${meetingId}`, 'PUT', body);
    if (!wasOpen && S.meeting.status === 'open' && S.meeting.open && S.mailEnabled && confirm('회의를 진행으로 바꿨습니다. 지금 위원들에게 안내 메일(입장 링크·코드)을 보낼까요?')) {
      document.querySelector('[data-tab=status]').click(); setTimeout(() => $('invite-all').click(), 0);
    } await loadMeetings(meetingId); if (ME.role === 'super') await loadManagers(); $('settings-err').textContent = '저장했습니다.'; }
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

// ---------- 명단 (표 편집) ----------
const COLS = [['org', '소속'], ['position', '직위'], ['name', '성명'], ['email', '이메일']];
function renderMembers() {
  rows = S.roster.map((m) => ({ org: m.org, position: m.position, name: m.name, email: m.email, locked: !!m.vote }));
  drawMembers();
}
function drawMembers() {
  $('members-body').innerHTML = rows.map((r, i) => `<tr data-i="${i}" class="${r.locked ? 'locked' : ''}">
    <td class="n">${i + 1}</td>
    ${COLS.map(([k, label]) => `<td><input type="${k === 'email' ? 'email' : 'text'}" data-k="${k}" value="${esc(r[k])}" placeholder="${label}" aria-label="${i + 1}번 ${label}"${k === 'name' && r.locked ? ' readonly title="제출한 위원은 성명을 바꿀 수 없습니다"' : ''}/></td>`).join('')}
    <td class="act"><button type="button" class="sub mini" data-mv="-1" ${i ? '' : 'disabled'} aria-label="위로">↑</button>
      <button type="button" class="sub mini" data-mv="1" ${i < rows.length - 1 ? '' : 'disabled'} aria-label="아래로">↓</button>
      <button type="button" class="danger mini" data-del ${r.locked ? 'disabled title="제출한 위원은 무효화 전에는 삭제할 수 없습니다"' : ''}>삭제</button></td></tr>`).join('')
    || '<tr><td colspan="6" class="muted">위원이 없습니다. "+ 위원 추가"를 누르거나, 추가한 칸에 엑셀 행을 붙여넣으세요.</td></tr>';
}
$('members-body').addEventListener('input', (e) => { const tr = e.target.closest('tr[data-i]'); if (tr && e.target.dataset.k) rows[tr.dataset.i][e.target.dataset.k] = e.target.value; });
$('members-body').addEventListener('click', (e) => {
  const b = e.target.closest('button'), tr = b && b.closest('tr[data-i]');
  if (!tr) return;
  const i = Number(tr.dataset.i);
  if (b.dataset.mv) { const j = i + Number(b.dataset.mv); [rows[i], rows[j]] = [rows[j], rows[i]]; drawMembers(); }
  if (b.dataset.del !== undefined) { rows.splice(i, 1); drawMembers(); }
});
// 엑셀 여러 행 붙여넣기 → 행 추가 (빈 행이면 그 자리에)
$('members-body').addEventListener('paste', (e) => {
  const text = (e.clipboardData || window.clipboardData).getData('text').replace(/\r/g, '');
  if (!/[\t\n]/.test(text.trim())) return;
  e.preventDefault();
  const i = Number(e.target.closest('tr[data-i]').dataset.i);
  const parsed = text.split('\n').filter((l) => l.trim()).map((l) => { const c = l.split(l.includes('\t') ? '\t' : ','); return { org: (c[0] || '').trim(), position: (c[1] || '').trim(), name: (c[2] || '').trim(), email: (c[3] || '').trim() }; });
  const cur = rows[i], empty = cur && !cur.locked && !COLS.some(([k]) => cur[k]);
  rows.splice(empty ? i : i + 1, empty ? 1 : 0, ...parsed);
  drawMembers();
  $('members-err').textContent = `${parsed.length}행을 붙여넣었습니다. 확인 후 "명단 저장"을 누르세요.`;
});
$('member-add').onclick = () => {
  rows.push({ org: '', position: '', name: '', email: '' }); drawMembers();
  $('members-body').querySelector(`tr[data-i="${rows.length - 1}"] input`).focus();
};
$('members-save').onclick = async () => {
  const keep = rows.filter((r) => COLS.some(([k]) => String(r[k] || '').trim()));
  const noName = keep.findIndex((r) => !String(r.name || '').trim());
  if (noName >= 0) { $('members-err').textContent = `${rows.indexOf(keep[noName]) + 1}번 행에 성명을 입력하세요.`; return; }
  try {
    $('members-err').textContent = '';
    await api(`/api/admin/meeting/${meetingId}/members`, 'PUT', { rows: keep.map(({ org, position, name, email }) => ({ org, position, name, email })) });
    await refresh(true); $('members-err').textContent = `${keep.length}명 저장했습니다.`;
  } catch (x) { $('members-err').textContent = x.message; }
};

// ---------- 로그 ----------
function renderLog() {
  $('mail-log').innerHTML = S.mail.slice().reverse().map((m) => {
    const who = S.roster.find((x) => x.id === m.memberId);
    return `<tr><td>${esc(F.kst(m.sentAt))}</td><td>${esc(who ? who.name : m.by === 'test' ? '(시험 메일)' : m.memberId)}</td><td>${esc(m.to)}</td><td>${{ admin: '관리자', test: '시험', member: '위원', invite: '안내', auto: '자동' }[m.by] || m.by}</td><td>${esc(m.result)}</td></tr>`;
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
$('mail-test').onclick = async (e) => {
  const btn = e.target, to = $('mail-test-to').value.trim();
  if (!to) { $('mail-test-msg').textContent = '받을 메일 주소를 입력하세요.'; return; }
  btn.disabled = true; $('mail-test-msg').textContent = '보내는 중입니다… (최대 1분)';
  try {
    const r = await api(`/api/admin/meeting/${meetingId}/mail-test`, 'POST', { to });
    $('mail-test-msg').textContent = `${r.to} 로 보냈습니다. 받은편지함(스팸함 포함)에서 보낸사람·답장 주소·첨부 PDF를 확인하세요. 다음 시험 메일은 60초 뒤에 보낼 수 있습니다.`;
    btn.disabled = false; cooldown(btn, 60, '시험 메일 보내기'); await refresh(false);
  } catch (x) { $('mail-test-msg').textContent = x.message; btn.disabled = false; cooldown(btn, x.retryAfter, '시험 메일 보내기'); }
};
function confirmSend(d, send) {
  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'modal';
    const skipped = d.recipients.filter((r) => r.recent);
    box.innerHTML = `<form class="sheet" style="max-width:720px"><h2 style="margin-top:0">발송 전 확인</h2>
      <p class="notice" style="margin-top:0">회의: <b>${esc(S.meeting.title)}</b> (${esc(S.committee.name)})<br/>아래 <b>${send.length}명</b>에게 지금 메일이 발송됩니다. 보낸 메일은 되돌릴 수 없습니다.</p>
      <div class="scroll-x" style="max-height:220px;overflow:auto"><table class="list"><tr><th>#</th><th>소속·직위</th><th>성명</th><th>메일</th></tr>
        ${send.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.org)} ${esc(r.position)}</td><td>${esc(r.name)}</td><td>${esc(r.email)}</td></tr>`).join('')}</table></div>
      ${skipped.length ? `<p class="muted">30분 안에 이미 안내받아 제외: ${esc(skipped.map((r) => r.name).join(', '))}</p>` : ''}
      ${d.noEmail.length ? `<p class="err">이메일이 없어 제외: ${esc(d.noEmail.join(', '))}</p>` : ''}
      <label class="field"><span>제목</span><input type="text" readonly value="${esc(d.subject)}"/></label>
      <label class="field"><span>본문 (실제 메일은 같은 내용의 서식 있는 메일 + 안내 PDF)</span><textarea readonly rows="8">${esc(d.text)}</textarea></label>
      <label class="field"><span>확인을 위해 <b>${send.length}</b> 을(를) 입력하세요</span><input type="text" name="n" inputmode="numeric" autocomplete="off" required/></label>
      <div class="row"><button type="button" class="sub" data-close>취소</button><button class="danger">${send.length}명에게 발송</button></div></form>`;
    document.body.append(box);
    const done = (v) => { box.remove(); resolve(v); };
    box.querySelector('[data-close]').onclick = () => done(false);
    box.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      if (e.target.n.value.trim() !== String(send.length)) { e.target.n.setCustomValidity(`${send.length} 을(를) 입력하세요`); e.target.n.reportValidity(); return; }
      done(true);
    };
    box.querySelector('form').n.oninput = (e) => e.target.setCustomValidity('');
    box.querySelector('[name=n]').focus();
  });
}
async function invite(target, btn) {
  const what = target === 'pending' ? '아직 제출하지 않은 위원' : '명단의 모든 위원';
  const code = prompt(`${what}에게 안내 메일을 보냅니다.\n메일에 넣을 현재 위원 입장 코드를 입력하세요.\n(모르면 회의 설정 → 입장 코드 재발급 후 새 코드를 넣으세요)`, codes[meetingId] || '');
  if (!code) return;
  // 보내기 전 확인: 받는 사람·제목·본문을 보여 주고, 회의 이름을 직접 입력해야 발송
  let d;
  try { d = await api(`/api/admin/meeting/${meetingId}/invite-draft`, 'POST', { code, target }); codes[meetingId] = code.trim().toUpperCase(); }
  catch (x) { $('invite-msg').textContent = x.message; return; }
  if (!d.open) { $('invite-msg').textContent = '회의 상태가 "진행"이 아니거나 시작·마감 시각 밖이라 시스템 발송을 할 수 없습니다. 회의 설정을 확인하세요.'; return; }
  const send = d.recipients.filter((r) => !r.recent);
  if (!send.length) { $('invite-msg').textContent = '보낼 대상이 없습니다(모두 제출했거나, 30분 안에 이미 안내받았거나, 이메일이 없음).'; return; }
  const ok = await confirmSend(d, send);
  if (!ok) { $('invite-msg').textContent = '발송을 취소했습니다.'; return; }
  const label = btn.textContent; btn.disabled = true; $('invite-msg').textContent = '보내는 중입니다… 위원 수에 따라 1분 넘게 걸릴 수 있습니다.';
  try {
    const r = await api(`/api/admin/meeting/${meetingId}/invite`, 'POST', { code, target });
    codes[meetingId] = code.trim().toUpperCase();
    $('invite-msg').textContent = `발송 ${r.sent}명${r.failed ? `, 실패 ${r.failed}명(백업·로그의 메일 발송 기록 확인)` : ''}${r.skipped ? `, 생략 ${r.skipped}명(제출했거나 30분 안에 이미 받음)` : ''}${r.noEmail ? `, 이메일 없음 ${r.noEmail}명` : ''}. 다음 안내는 5분 뒤에 보낼 수 있습니다.`;
    btn.disabled = false; cooldown(btn, 300, label); await refresh(false);
  } catch (x) { $('invite-msg').textContent = x.message; btn.disabled = false; cooldown(btn, x.retryAfter, label); }
}
$('draft-all').onclick = async () => {
  const pending = S.results.submitted > 0 && confirm(`이미 제출한 위원이 ${S.results.submitted}명 있습니다.\n\n확인: 미제출자만 받는 사람에 넣기\n취소: 전체 위원`);
  const code = prompt('메일에 넣을 현재 위원 입장 코드를 입력하세요.\n(모르면 회의 설정 → 입장 코드 재발급 후 새 코드를 넣으세요)', codes[meetingId] || '');
  if (!code) return;
  let d;
  try { d = await api(`/api/admin/meeting/${meetingId}/invite-draft`, 'POST', { code, target: pending ? 'pending' : 'all' }); codes[meetingId] = code.trim().toUpperCase(); }
  catch (x) { $('invite-msg').textContent = x.message; return; }
  const box = document.createElement('div');
  box.className = 'modal';
  const field = (id, label, value, rows) => `<label class="field"><span>${label} <button type="button" class="sub mini" data-copy="${id}">복사</button></span><textarea id="${id}" readonly rows="${rows}" style="min-height:0">${esc(value)}</textarea></label>`;
  box.innerHTML = `<div class="sheet" style="max-width:720px"><h2 style="margin-top:0">안내 메일 초안</h2>
    <p class="muted">각 칸의 <b>복사</b>를 눌러 본인 메일(학교 Gmail 등)에 붙여넣어 보내세요. 위원끼리 서로의 주소가 보이지 않게 <b>받는 사람은 "숨은참조(BCC)"</b>에 넣고, 받는사람 칸에는 본인 주소를 넣는 것을 권장합니다.</p>
    ${field('d-to', `숨은참조(BCC) — ${d.to.length}명`, d.to.join(', '), 3)}
    ${d.noEmail.length ? `<p class="err">이메일이 없어 빠진 위원: ${esc(d.noEmail.join(', '))} — 따로 안내하세요.</p>` : ''}
    ${field('d-subject', '제목', d.subject, 1)}
    ${field('d-text', '본문', d.text, 16)}
    <div class="row"><a class="btn sub" target="_blank" rel="noopener" href="https://mail.google.com/mail/?view=cm&fs=1&bcc=${encodeURIComponent(d.to.join(','))}&su=${encodeURIComponent(d.subject)}&body=${encodeURIComponent(d.text)}">Gmail 새 메일로 열기</a><button type="button" data-close>닫기</button></div>
    <p class="muted" id="d-msg"></p></div>`;
  document.body.append(box);
  box.onclick = async (e) => {
    if (e.target.dataset.close !== undefined || e.target === box) return box.remove();
    const id = e.target.dataset.copy; if (!id) return;
    const ta = box.querySelector(`#${id}`);
    try { await navigator.clipboard.writeText(ta.value); } catch { ta.select(); document.execCommand('copy'); }
    box.querySelector('#d-msg').textContent = '복사했습니다. 메일 쓰기 화면에 붙여넣으세요.';
  };
};
$('invite-all').onclick = (e) => invite('all', e.target);
$('invite-pending').onclick = (e) => invite('pending', e.target);
$('btn-preview').onclick = async () => {
  const w = window.open('about:blank', '_blank');      // 팝업 차단을 피하려고 클릭 즉시 창을 연다
  try { await api(`/api/admin/meeting/${meetingId}/preview`, 'POST', {}); if (w) w.location = '/'; else alert('팝업이 차단되었습니다. 새 탭에서 이 사이트 주소(/)를 열면 미리보기가 시작됩니다.'); }
  catch (x) { if (w) w.close(); alert(x.message); }
};
$('btn-copy').onclick = async () => {
  const committeeName = prompt('위원회 이름 (다른 위원회면 바꿔 주세요)', S.committee.name);
  if (!committeeName) return;
  const title = prompt('새 서면결의 이름 (양식 문구와 위원 명단을 복사합니다)');
  if (!title) return;
  const copyAgenda = confirm(`안건 ${S.agenda.length}건과 심의자료도 함께 복제할까요?\n\n확인: 안건·자료까지 복제\n취소: 안건 없이(새 안건 1개) 복제`);
  try { const r = await api('/api/admin/meetings', 'POST', { copyFrom: meetingId, title, committeeName, copyAgenda }); await loadMeetings(r.id); showCode(r.code, '새 회의의'); }
  catch (x) { alert(x.message); }
};
$('btn-new').onclick = async () => {
  const committeeName = prompt('위원회 이름 (예: 등록금심의위원회)');
  if (!committeeName) return;
  const title = prompt('서면결의 이름 (관리용)', `${committeeName} 서면결의`);
  if (!title) return;
  try { const r = await api('/api/admin/meetings', 'POST', { committeeName, title }); await loadMeetings(r.id); showCode(r.code, '새 회의의'); }
  catch (x) { alert(x.message); }
};
$('btn-logout').onclick = async () => { await api('/api/admin/logout', 'POST', {}).catch(() => {}); showLogin(); };
$('btn-password').onclick = () => {
  const box = document.createElement('div');
  box.className = 'modal';
  box.innerHTML = `<form class="sheet" style="max-width:420px"><h2>비밀번호 변경</h2>
    <label class="field"><span>현재 비밀번호</span><input type="password" name="current" required autocomplete="current-password"/></label>
    <label class="field"><span>새 비밀번호 (10자 이상)</span><input type="password" name="next" required minlength="10" autocomplete="new-password"/></label>
    <p class="err"></p><div class="row"><button type="button" class="sub" data-close>취소</button><button>변경</button></div></form>`;
  document.body.append(box);
  box.querySelector('[data-close]').onclick = () => box.remove();
  box.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('/api/admin/password', 'POST', { current: e.target.current.value, next: e.target.next.value }); box.remove(); alert('비밀번호를 바꿨습니다.'); }
    catch (x) { box.querySelector('.err').textContent = x.message; }
  };
  box.querySelector('input').focus();
};

// ---------- 담당자 관리 (전체 관리자) ----------
async function loadManagers() {
  MANAGERS = (await api('/api/admin/managers')).managers; drawManagers();
  if (S) { fillOwner(); $('owner-select').value = S.meeting.ownerId ?? ''; }   // 회의 설정의 담당자 목록도 갱신
}
function drawManagers() {
  $('mgr-list').innerHTML = MANAGERS.map((m) => `<tr>
    <td>${esc(m.name)}</td><td>${esc(m.loginId)}</td><td>${esc(m.email)}</td>
    <td><span class="tag ${m.active ? 'done' : ''}">${m.active ? '사용' : '사용중지'}</span></td><td>${m.meetings}건</td>
    <td style="white-space:nowrap"><button type="button" class="sub" data-mreset="${m.id}">비밀번호 재설정</button>
      <button type="button" class="sub" data-mtoggle="${m.id}">${m.active ? '사용중지' : '다시 사용'}</button>
      <button type="button" class="danger" data-mdel="${m.id}">삭제</button></td></tr>`).join('')
    || '<tr><td colspan="6" class="muted">등록된 담당자가 없습니다.</td></tr>';
}
function showPw(m, pw, what) {
  $('mgr-pw').hidden = false;
  $('mgr-pw').innerHTML = `${esc(m.name)} (${esc(m.loginId)}) ${what} 비밀번호: <span class="code">${esc(pw)}</span><br/><span class="muted">이 화면을 벗어나면 다시 볼 수 없습니다. 담당자에게 메신저 등 비공개로 전달하고, 처음 로그인 후 "비밀번호 변경"을 안내하세요. 관리자 주소: <b>${esc(location.origin)}/admin</b></span>`;
}
$('mgr-form').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    $('mgr-err').textContent = '';
    const r = await api('/api/admin/managers', 'POST', { name: f.elements.name.value, loginId: f.elements.loginId.value, email: f.elements.email.value });
    f.reset(); await loadManagers(); showPw(r.manager, r.password, '초기');
  } catch (x) { $('mgr-err').textContent = x.message; }
};
$('mgr-list').onclick = async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const id = Number(b.dataset.mreset || b.dataset.mtoggle || b.dataset.mdel), m = MANAGERS.find((x) => x.id === id);
  try {
    if (b.dataset.mreset && confirm(`${m.name} 님의 비밀번호를 새로 발급할까요? 기존 비밀번호와 로그인은 즉시 끊깁니다.`)) {
      const r = await api(`/api/admin/managers/${id}/reset`, 'POST', {}); showPw(m, r.password, '새');
    }
    if (b.dataset.mtoggle) await api(`/api/admin/managers/${id}`, 'PUT', { active: !m.active });
    if (b.dataset.mdel && confirm(`${m.name} 님 계정을 삭제할까요?`)) await api(`/api/admin/managers/${id}`, 'DELETE');
    await loadManagers();
  } catch (x) { $('mgr-err').textContent = x.message; }
};
$('login').onsubmit = async (e) => {
  e.preventDefault();
  try { $('login-err').textContent = ''; await api('/api/admin/login', 'POST', { loginId: $('login-id').value, password: $('pw').value }); $('pw').value = ''; await loadMeetings(); }
  catch (x) { $('login-err').textContent = x.message; }
};

loadMeetings().catch(() => showLogin());
