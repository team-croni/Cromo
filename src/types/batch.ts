/** 백그라운드 배치 작업 결과 */
export interface BatchResult {
  /** 조회해서 처리를 시도한 메모 수 */
  processed: number;
  /** 최신 상태로 저장한 메모 수 */
  success: number;
  /** 실패해서 다음 실행에 재시도할 메모 수 */
  failed: number;
}
