import { describe, expect, it, vi } from 'vitest';
import type { BatchResult } from '@/types/batch';
import { runPendingBatches } from './runPendingBatches';

const run = (processBatch: (batchSize: number, attemptedBefore: Date) => Promise<BatchResult>, maxBatches = 20) => {
  const step = { run: vi.fn(async (_id: string, fn: () => unknown) => fn()) };
  return runPendingBatches(step as never, { batchSize: 5, maxBatches, processBatch });
};
const succeeded = (count: number) => ({ processed: count, success: count, failed: 0 });
const failed = (count: number) => ({ processed: count, success: 0, failed: count });

describe('runPendingBatches', () => {
  it('대기 중인 메모가 없어질 때까지 반복하고 결과를 합산한다', async () => {
    const processBatch = vi.fn().mockResolvedValueOnce(succeeded(5)).mockResolvedValueOnce(succeeded(5)).mockResolvedValue(succeeded(2));

    await expect(run(processBatch)).resolves.toEqual(succeeded(12));
    expect(processBatch).toHaveBeenCalledTimes(3);
    // 모든 배치가 같은 기준 시각을 사용해야 이미 시도한 메모를 다시 가져오지 않음
    expect(new Set(processBatch.mock.calls.map(([, attemptedBefore]) => attemptedBefore.getTime())).size).toBe(1);
  });

  it('최대 배치 수를 넘지 않는다', async () => {
    const processBatch = vi.fn().mockResolvedValue(succeeded(5));

    await expect(run(processBatch, 3)).resolves.toEqual(succeeded(15));
    expect(processBatch).toHaveBeenCalledTimes(3);
  });

  it('일부 실패는 결과에 남기고 계속 진행한다', async () => {
    const processBatch = vi.fn().mockResolvedValueOnce({ processed: 5, success: 3, failed: 2 }).mockResolvedValue(succeeded(1));

    await expect(run(processBatch)).resolves.toEqual({ processed: 6, success: 4, failed: 2 });
  });

  it('연속으로 전부 실패하면 중단하고 실패로 표시한다', async () => {
    const processBatch = vi.fn().mockResolvedValueOnce(succeeded(5)).mockResolvedValue(failed(5));

    await expect(run(processBatch)).rejects.toThrow('성공 5, 실패 10');
    expect(processBatch).toHaveBeenCalledTimes(3);
  });

  it('처리할 메모가 없으면 정상 종료한다', async () => {
    await expect(run(vi.fn().mockResolvedValue(succeeded(0)))).resolves.toEqual(succeeded(0));
  });
});
