# seed/ — 실데이터 자리 (git 제외)

이 폴더의 `README.md`, `example.meeting.json` 외 파일은 저장소에 올라가지 않습니다.

```
seed/meeting.json          회의 1건: 위원회·양식 문구·안건·위원 명단(소속·직위·성명·이메일)
seed/materials/<파일>      안건별 심의자료 (HTML, PDF, PNG, JPG)
```

- 형식: `example.meeting.json` 참고. `agenda[].material`에 `materials/` 안의 파일 이름을 적습니다.
- `members` 순서가 결의서 일괄 출력 순서입니다. 성명은 위원 본인 확인에 쓰이므로 회의 안에서 겹치면 안 됩니다.
- 로컬 실행: 서버를 처음 띄울 때 자동 등록. 클라우드: `npm run bundle` → `meeting.bundle.json`을 관리자 화면 "회의 파일 가져오기"로 업로드.
- 전달은 메일·메신저 등 비공개 경로로만 합니다.
