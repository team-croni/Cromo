import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prisma, callAIService, generateBatchEmbeddings } = vi.hoisted(() => {
  const prisma = {
    memo: { findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    tag: { upsert: vi.fn() },
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
  };
  return { prisma, callAIService: vi.fn(), generateBatchEmbeddings: vi.fn() };
});

vi.mock('@lib/db/prisma', () => ({ prisma }));
vi.mock('@lib/ai', () => ({ callAIService }));
vi.mock('@lib/embeddingUtils', () => ({ generateBatchEmbeddings }));

import tagService, { parseTagNames } from './tagService';

const updatedAt = new Date('2026-01-01T00:00:00Z');
const memo = (id: string, content = '<p>팀 회의</p>') => ({ id, title: '회의록', content, updatedAt });
const flagUpdates = () => prisma.memo.updateMany.mock.calls.map(([args]) => args);

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  prisma.$transaction.mockImplementation((run) => run(prisma));
  prisma.memo.updateMany.mockResolvedValue({ count: 1 });
  prisma.tag.upsert.mockImplementation(async ({ where }) => ({ id: `tag-${where.name}` }));
  callAIService.mockResolvedValue({ success: true, data: '["회의"]' });
  generateBatchEmbeddings.mockImplementation(async (texts: string[]) => texts.map(() => [0.1]));
});

describe('parseTagNames', () => {
  it('공백과 중복을 제거하고 최대 5개까지 반환한다', () => {
    expect(parseTagNames('[" 회의 ", "회의", "", 3, "a", "b", "c", "d", "e"]')).toEqual(['회의', 'a', 'b', 'c', 'd']);
  });

  it('코드 블록으로 감싼 응답도 처리한다', () => {
    expect(parseTagNames('```json\n["회의", "업무"]\n```')).toEqual(['회의', '업무']);
  });

  it('JSON 배열이 아니면 오류를 던진다', () => {
    expect(() => parseTagNames('분류할 수 없습니다')).toThrow();
    expect(() => parseTagNames('{"tag":"회의"}')).toThrow();
  });
});

describe('processPendingTags', () => {
  it('성공하면 태그를 저장하고 완료로 표시한다', async () => {
    prisma.memo.findMany.mockResolvedValue([memo('a')]);

    await expect(tagService.processPendingTags(5)).resolves.toEqual({ processed: 1, success: 1, failed: 0 });
    expect(flagUpdates()).toEqual([
      expect.objectContaining({ data: expect.objectContaining({ isTagsUpToDate: true, updatedAt }) }),
    ]);
    expect(prisma.memo.update).toHaveBeenCalledWith({
      where: { id: 'a' },
      data: { tags: { set: [{ id: 'tag-회의' }] }, updatedAt },
    });
  });

  it.each([
    ['AI 호출 실패', { success: false, error: '시간 초과' }],
    ['해석할 수 없는 응답', { success: true, data: '분류할 수 없습니다' }],
  ])('%s: 완료로 표시하지 않고 기존 태그도 유지한다', async (_, response) => {
    prisma.memo.findMany.mockResolvedValue([memo('a')]);
    callAIService.mockResolvedValue(response);

    await expect(tagService.processPendingTags(5)).resolves.toEqual({ processed: 1, success: 0, failed: 1 });
    expect(flagUpdates()).toEqual([
      { where: { id: 'a', updatedAt }, data: { tagsUpdatedAt: expect.any(Date), updatedAt } },
    ]);
    expect(prisma.memo.update).not.toHaveBeenCalled();
  });

  it('일부만 실패하면 나머지는 정상 처리한다', async () => {
    prisma.memo.findMany.mockResolvedValue([memo('a', '실패'), memo('b')]);
    callAIService.mockImplementation(async (prompt: string) =>
      prompt.endsWith('실패') ? { success: false, error: '오류' } : { success: true, data: '["회의"]' });

    await expect(tagService.processPendingTags(5)).resolves.toEqual({ processed: 2, success: 1, failed: 1 });
  });

  it('태그 임베딩에 실패하면 태그는 저장하되 재시도 대상으로 남긴다', async () => {
    prisma.memo.findMany.mockResolvedValue([memo('a')]);
    generateBatchEmbeddings.mockResolvedValue([null]);

    await expect(tagService.processPendingTags(5)).resolves.toEqual({ processed: 1, success: 0, failed: 1 });
    expect(prisma.memo.update).toHaveBeenCalled();
    expect(flagUpdates().some(({ data }) => data.isTagsUpToDate === true)).toBe(false);
  });

  it('처리하는 동안 사용자가 수정한 메모는 덮어쓰지 않는다', async () => {
    prisma.memo.findMany.mockResolvedValue([memo('a')]);
    prisma.memo.updateMany.mockResolvedValue({ count: 0 });

    await expect(tagService.processPendingTags(5)).resolves.toEqual({ processed: 1, success: 0, failed: 0 });
    expect(prisma.memo.update).not.toHaveBeenCalled();
  });

  it('내용이 없는 메모는 AI를 호출하지 않고 완료한다', async () => {
    prisma.memo.findMany.mockResolvedValue([{ ...memo('a', ''), title: '새로운 메모' }]);

    await expect(tagService.processPendingTags(5)).resolves.toEqual({ processed: 1, success: 1, failed: 0 });
    expect(callAIService).not.toHaveBeenCalled();
  });
});
