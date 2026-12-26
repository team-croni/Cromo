# 도메인 변경 가이드

서비스 주소는 코드에 하드코딩하지 않고 환경 변수로 관리합니다. 기본값은 `src/constants/site.ts`의 `DEFAULT_SITE_URL`(현재 `https://croni-cromo.vercel.app`)입니다.

도메인을 바꿀 때는 아래 항목을 순서대로 변경합니다. `<새 도메인>`은 끝 슬래시 없이 `https://example.com` 형태로 입력합니다.

| 순서 | 위치 | 변경할 값 | 누락 시 증상 |
| :--- | :--- | :--- | :--- |
| 1 | Vercel → Domains | 새 도메인 연결, 만료된 도메인 제거 | 접속 불가 |
| 2 | Google Cloud Console → OAuth 클라이언트 | 승인된 리디렉션 URI에 `<새 도메인>/api/auth/callback/google` 추가 | Google 로그인 시 `redirect_uri_mismatch` |
| 3 | Railway → 소켓 서버 Variables | `ALLOWED_ORIGINS=<새 도메인>` (여러 개면 쉼표로 구분) | 실시간 공유 연결 실패 (CORS) |
| 4 | Vercel → Environment Variables | `NEXT_PUBLIC_APP_URL`, `NEXTAUTH_URL` | canonical/OG/사이트맵이 이전 주소로 노출 |
| 5 | Vercel 재배포 | `NEXT_PUBLIC_*`는 빌드 시점에 포함되므로 재빌드 필요 | 4번 변경이 반영되지 않음 |
| 6 | Inngest Cloud → Apps | 앱 URL을 `<새 도메인>/api/inngest`로 재동기화 | 임베딩/태그/탈퇴 회원 정리 스케줄 중단 |

- 이전 도메인을 당분간 함께 운영한다면 2, 3번은 교체하지 말고 새 값을 추가합니다.
- `NEXT_PUBLIC_SOCKET_URL`은 Railway 도메인을 사용하므로 웹 도메인과 무관합니다.
- `OPENAI_API_URL`은 로컬 AI(LM Studio) 서버를 외부에 공개한 주소입니다. 서비스 도메인의 서브도메인을 사용했다면 함께 변경하고, 사용하지 않으면 비워 둡니다. 비어 있으면 OpenRouter만 사용합니다.
- `test@cromo.site`는 테스트 계정 식별자일 뿐 실제 도메인과 무관합니다. 변경하면 기존 테스트 계정과 분리되므로 유지합니다.
