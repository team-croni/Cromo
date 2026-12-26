import { NonRetriableError, type GetStepTools } from "inngest";
import type { inngest } from "./client";
import type { BatchResult } from "@/types/batch";

/** 연속으로 전부 실패한 배치가 이만큼 쌓이면 AI 서비스 장애로 보고 중단 */
const MAX_CONSECUTIVE_FAILED_BATCHES = 2;

interface PendingBatchOptions {
  /** 한 번에 처리할 메모 수 */
  batchSize: number;
  /** 한 번 실행할 때 처리할 최대 배치 수 (하루 최대 처리량 = batchSize × maxBatches) */
  maxBatches: number;
  processBatch: (batchSize: number, attemptedBefore: Date) => Promise<BatchResult>;
}

/**
 * 대기 중인 메모가 없어지거나 최대 배치 수에 도달할 때까지 배치를 반복합니다.
 *
 * 배치마다 별도의 Inngest step으로 실행하므로 서버리스 실행 시간 제한은 배치 단위로 적용되고,
 * DB 오류처럼 배치에서 예외가 나면 Inngest가 해당 배치만 자동으로 재시도합니다.
 * AI 실패는 예외 없이 failed로 집계되며, 해당 메모는 다음 실행에서 재시도됩니다.
 */
export async function runPendingBatches(
  step: Pick<GetStepTools<typeof inngest>, "run">,
  { batchSize, maxBatches, processBatch }: PendingBatchOptions,
): Promise<BatchResult> {
  // 이번 실행에서 이미 시도한 메모를 다시 가져오지 않기 위한 기준 시각
  const startedAt = await step.run("start", () => new Date().toISOString());

  const total: BatchResult = { processed: 0, success: 0, failed: 0 };
  let consecutiveFailedBatches = 0;

  for (let batch = 1; batch <= maxBatches; batch++) {
    const result = await step.run(`batch-${batch}`, () => processBatch(batchSize, new Date(startedAt)));
    total.processed += result.processed;
    total.success += result.success;
    total.failed += result.failed;

    if (result.processed < batchSize) break;

    const isFailedBatch = result.success === 0 && result.failed > 0;
    consecutiveFailedBatches = isFailedBatch ? consecutiveFailedBatches + 1 : 0;
    if (consecutiveFailedBatches >= MAX_CONSECUTIVE_FAILED_BATCHES) break;
  }

  const isStoppedByFailures = consecutiveFailedBatches >= MAX_CONSECUTIVE_FAILED_BATCHES;
  if (isStoppedByFailures || (total.success === 0 && total.failed > 0)) {
    // Inngest 대시보드에 실패로 표시. 메모는 대기 상태로 남아 있으므로 즉시 재시도하지 않음
    throw new NonRetriableError(
      `AI 처리에 실패했습니다. 다음 실행에서 재시도합니다. (시도 ${total.processed}, 성공 ${total.success}, 실패 ${total.failed})`,
    );
  }

  return total;
}
