/**
 * ALLOWED_ORIGINS(쉼표 구분)를 CORS origin 목록으로 변환합니다.
 * 브라우저의 Origin 헤더에는 끝 슬래시가 없으므로, 공백과 끝 슬래시를 제거해 비교 실패를 막습니다.
 */
export function parseAllowedOrigins(value = "") {
  return value
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}
