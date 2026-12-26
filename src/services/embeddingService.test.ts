import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prisma, generateBatchEmbeddings } = vi.hoisted(() => ({
  prisma: {
    memo: { findMany: vi.fn(), updateMany: vi.fn() },
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
  },
  generateBatchEmbeddings: vi.fn(),
}));

vi.mock('@lib/db/prisma', () => ({ prisma }));
vi.mock('@lib/embeddingUtils', () => ({ generateBatchEmbeddings }));

import embeddingService from './embeddingService';

const updatedAt = new Date('2026-01-01T00:00:00Z');
const memo = (id: string, title = id) => ({ id, title, content: '', contentHash: null as string | null, tags: [], updatedAt });
const completedIds = () =>
  prisma.memo.updateMany.mock.calls.filter(([{ data }]) => data.isEmbeddingUpToDate).map(([{ where }]) => where.id);

beforeEach(() => {
  vi.resetAllMocks();
  prisma.$transaction.mockImplementation((run) => run(prisma));
  prisma.memo.updateMany.mockResolvedValue({ count: 1 });
  generateBatchEmbeddings.mockImplementation(async (texts: string[]) => texts.map(() => [0.1]));
});

describe('processBatchEmbeddings', () => {
  it('성공하면 완료로 표시하고 사용자의 수정 시각은 유지한다', async () => {
    prisma.memo.findMany.mockResolvedValue([memo('a'), memo('b')]);

    await expect(embeddingService.processBatchEmbeddings(10)).resolves.toEqual({ processed: 2, success: 2, failed: 0 });
    expect(generateBatchEmbeddings).toHaveBeenCalledTimes(1);
    expect(prisma.memo.updateMany.mock.calls.every(([{ data }]) => data.updatedAt === updatedAt)).toBe(true);
  });

  it('메모 하나 때문에 요청 전체가 실패하면 하나씩 다시 시도한다', async () => {
    prisma.memo.findMany.mockResolvedValue([memo('a'), memo('too-long'), memo('b')]);
    generateBatchEmbeddings.mockImplementation(async (texts: string[]) =>
      texts.some((text) => text.includes('too-long')) ? texts.map(() => null) : texts.map(() => [0.1]));

    await expect(embeddingService.processBatchEmbeddings(10)).resolves.toEqual({ processed: 3, success: 2, failed: 1 });
    expect(completedIds()).toEqual(['a', 'b']);
  });

  it('처리하는 동안 사용자가 수정한 메모는 덮어쓰지 않는다', async () => {
    prisma.memo.findMany.mockResolvedValue([memo('a')]);
    prisma.memo.updateMany.mockResolvedValue({ count: 0 });

    await expect(embeddingService.processBatchEmbeddings(10)).resolves.toEqual({ processed: 1, success: 0, failed: 0 });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('내용이 그대로이거나 비어 있는 메모는 AI를 호출하지 않는다', async () => {
    prisma.memo.findMany.mockResolvedValueOnce([memo('a')]);
    await embeddingService.processBatchEmbeddings(10);
    const { contentHash } = prisma.memo.updateMany.mock.calls[0][0].data;
    generateBatchEmbeddings.mockClear();

    prisma.memo.findMany.mockResolvedValueOnce([{ ...memo('a'), contentHash }, memo('blank', '새로운 메모')]);
    await expect(embeddingService.processBatchEmbeddings(10)).resolves.toEqual({ processed: 2, success: 2, failed: 0 });
    expect(generateBatchEmbeddings.mock.calls.flatMap(([texts]) => texts)).toEqual([]);
  });
});
