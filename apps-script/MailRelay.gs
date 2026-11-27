/**
 * 서면결의 메일 발송 릴레이 (Google Apps Script 웹 앱)
 * 서버가 보낸 결의서 HTML을 PDF로 바꿔, 이 스크립트를 배포한 계정(담당자 학교 계정)으로 발송한다.
 *
 * 설정 (담당자 계정으로 1회)
 * 1. script.google.com → 새 프로젝트 → 이 파일 내용 붙여넣기 → 저장
 * 2. 프로젝트 설정(톱니) → 스크립트 속성 → RELAY_KEY 추가 (긴 임의 문자열 32자 이상)
 * 3. 배포 → 새 배포 → 유형 "웹 앱", 실행 사용자 "나", 액세스 "모든 사용자" → 권한 승인 → URL(/exec) 복사
 * 4. 서버 환경변수: MAIL_RELAY_URL=복사한 URL, MAIL_RELAY_KEY=2번 값
 * 5. 편집기에서 testPdf 실행 → 내 메일함에 서명 이미지가 들어간 PDF가 오는지 확인
 * 서면결의가 끝나면 배포를 "보관"해 연결을 끊는다.
 */
function doPost(e) {
  try {
    const key = PropertiesService.getScriptProperties().getProperty('RELAY_KEY');
    const b = JSON.parse(e.postData.contents);
    if (!key || b.key !== key) return out_({ ok: false, error: 'unauthorized' });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.to || '')) return out_({ ok: false, error: 'bad recipient' });
    const pdf = Utilities.newBlob(b.html, 'text/html', 'resolution.html').getAs('application/pdf').setName(b.filename || 'resolution.pdf');
    MailApp.sendEmail({ to: b.to, subject: String(b.subject || '').slice(0, 200), htmlBody: b.body || '', name: b.senderName || '', attachments: [pdf] });
    return out_({ ok: true });
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message || err) });
  }
}

function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

// 편집기에서 직접 실행: data URI 서명 이미지가 PDF에 들어가는지 확인
function testPdf() {
  const dot = 'iVBORw0KGgoAAAANSUhEUgAAADwAAAAUCAAAAAD0aAH1AAAAEklEQVR4nGNgGAWjYBSMgqELAATEAAE0eCSYAAAAAElFTkSuQmCC';
  const html = '<html><body><h1>PDF 테스트</h1><p>아래 검은 사각형이 보이면 서명 이미지도 들어갑니다.</p><img src="data:image/png;base64,' + dot + '" style="height:34pt"/></body></html>';
  const pdf = Utilities.newBlob(html, 'text/html', 't.html').getAs('application/pdf').setName('test.pdf');
  MailApp.sendEmail({ to: Session.getActiveUser().getEmail(), subject: '서면결의 메일 릴레이 테스트', htmlBody: '첨부 PDF를 확인하세요.', attachments: [pdf] });
}
