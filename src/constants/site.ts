/**
 * 서비스 대표 주소 (메타데이터, 사이트맵, 구조화 데이터, 외부 API Referer 등에서 공통 사용)
 *
 * 도메인을 변경할 때는 코드를 수정하지 말고 NEXT_PUBLIC_APP_URL 환경 변수만 교체한 뒤 재배포합니다.
 * 함께 바꿔야 하는 외부 설정은 docs/DOMAIN_CHANGE.md 참고.
 */
export const DEFAULT_SITE_URL = "https://croni-cromo.vercel.app";

/**
 * 환경 변수로 받은 주소를 origin 형태(https://host)로 정규화합니다.
 * 프로토콜 누락, 앞뒤 공백, 끝 슬래시를 허용하며 값이 없거나 잘못된 경우 기본 주소를 반환합니다.
 */
export function normalizeSiteUrl(value?: string): string {
  const trimmed = value?.trim();
  if (!trimmed) return DEFAULT_SITE_URL;

  try {
    return new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`).origin;
  } catch {
    return DEFAULT_SITE_URL;
  }
}

export const SITE_URL = normalizeSiteUrl(process.env.NEXT_PUBLIC_APP_URL);

/** 화면 표시용 호스트명 (예: croni-cromo.vercel.app) */
export const SITE_HOST = new URL(SITE_URL).host;
