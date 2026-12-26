import { htmlToPlainText } from "@utils/htmlToPlainText";
import { callAIService } from "@lib/ai";
import { prisma } from "@lib/db/prisma";
import { generateBatchEmbeddings } from "@lib/embeddingUtils";
import { createTagPrompt } from "@lib/ai/prompts/tag";
import { updateMemoInBackground } from "@lib/db/memo";
import type { BatchResult } from "@/types/batch";

type PendingMemo = { id: string; title: string; content: string | null; updatedAt: Date };

/**
 * AI 응답에서 태그 이름 배열을 추출합니다. (중복 제거, 최대 5개)
 * JSON 배열이 아니면 오류를 던집니다.
 */
export function parseTagNames(data: string): string[] {
  // 모델이 JSON 배열을 코드 블록이나 설명 문장으로 감싸는 경우가 있어 배열 부분만 사용
  const parsed = JSON.parse(data.match(/\[[\s\S]*\]/)?.[0] ?? data);
  if (!Array.isArray(parsed)) {
    throw new Error('AI 응답이 JSON 배열이 아닙니다.');
  }

  const names = parsed
    .filter((name): name is string => typeof name === 'string')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  return [...new Set(names)].slice(0, 5);
}

/**
 * 카테고리 자동 할당 서비스
 */
class tagService {
  private isTagEmbeddingProcessing: boolean = false;

  /**
   * 특정 메모에 대한 카테고리 자동 할당
   * @param memoId - 카테고리를 할당할 메모의 ID
   * @param title - 메모 제목
   * @param content - 메모 내용 (HTML)
   * @param currentContentHash - 현재 메모의 콘텐츠 해시 (선택사항)
   */
  async assignTaggingToMemo(memoId: string, title: string, content: string | null) {
    try {
      // 메모 내용을 기반으로 카테고리 생성
      const plainTextContent = content ? htmlToPlainText(content) : "";
      const contentFortag = title === '새로운 메모' ? plainTextContent : `${title} ${plainTextContent}`;

      if (contentFortag.trim().length > 0) {
        const prompt = createTagPrompt(contentFortag);
        const result = await callAIService(prompt, '', {
          services: ['openrouter', 'openai'],
          openrouterTimeout: 8000,
          openaiTimeout: 60000,
          maxTokens: 2000,
          temperature: 0.7
        });

        if (result.success && result.data) {
          try {
            // JSON 배열 파싱
            const categories = JSON.parse(result.data);

            // 새로 생성된 태그 수를 추적
            let newlyCreatedTagsCount = 0;

            // 기존 태그 제거
            await prisma.memo.update({
              where: {
                id: memoId
              },
              data: {
                tags: {
                  set: [] // 모든 태그 연결 해제
                }
              }
            });

            // 새 태그 추가
            if (Array.isArray(categories) && categories.length > 0) {
              const tagConnections = [];

              for (const tagName of categories.slice(0, 5)) { // 최대 5개까지만 추가
                if (typeof tagName === 'string' && tagName.trim().length > 0) {
                  // 태그 생성 또는 가져오기
                  let tag = await prisma.tag.findUnique({
                    where: { name: tagName.trim() }
                  });

                  if (!tag) {
                    tag = await prisma.tag.create({
                      data: { name: tagName.trim() }
                    });
                    // 새로 생성된 태그 수 증가
                    newlyCreatedTagsCount++;
                  }

                  // 연결할 태그 ID 수집
                  tagConnections.push({ id: tag.id });
                }
              }

              // 메모와 모든 태그 일괄 연결
              if (tagConnections.length > 0) {
                await prisma.memo.update({
                  where: {
                    id: memoId
                  },
                  data: {
                    tags: {
                      connect: tagConnections
                    }
                  }
                });
              }
            }

            // 태그 임베딩 즉시 생성
            await this.generateTagEmbeddingForMemo(memoId);

          } catch (parseError) {
            console.error('카테고리 JSON 파싱 오류:', parseError);
          }
        }
      }

      // 카테고리가 없거나 처리되지 않은 경우 새로 생성된 태그 수는 0
      return 0;
    } catch (error) {
      console.error('카테고리 자동 할당 중 오류 발생:', error);
      throw error;
    }
  }

  /**
   * 특정 메모에 대한 태그 임베딩 생성
   * @param memoId - 태그 임베딩을 생성할 메모의 ID
   */
  async generateTagEmbeddingForMemo(memoId: string): Promise<boolean> {
    try {
      // 메모와 태그 정보 조회
      const memo = await prisma.memo.findUnique({
        where: { id: memoId, isUserDeleted: false },
        include: { tags: true }
      });

      // 메모가 존재하고 태그가 있는 경우에만 처리
      if (memo && memo.tags.length > 0) {
        // 태그 이름들을 텍스트로 변환하여 임베딩 생성
        const tagNames = memo.tags.map((tag: { name: string }) => tag.name);
        const textForEmbedding = tagNames.join(" ");
        const embeddings = await generateBatchEmbeddings([textForEmbedding]);

        if (embeddings.length > 0 && embeddings[0]) {
          // Raw query로 tagEmbedding 업데이트
          const embeddingArrayString = JSON.stringify(embeddings[0]);

          await prisma.$executeRaw`
            UPDATE "Memo"
            SET "tagEmbedding" = ${embeddingArrayString}::vector
            WHERE id = ${memoId}
          `;

          return true;
        }
      }
      return false;
    } catch (error) {
      console.error(`태그 임베딩 생성 실패 (memoId: ${memoId}):`, error);
      // 에러가 발생한 경우, 해당 메모의 임베딩 정보를 제거하여 다음 주기에 다시 시도할 수 있도록 함
      try {
        await prisma.$executeRaw`
          UPDATE "Memo"
          SET "tagEmbedding" = NULL
          WHERE id = ${memoId}
        `;
      } catch (cleanupError) {
        console.error(`태그 임베딩 실패 후 정리 작업 실패 (memoId: ${memoId}):`, cleanupError);
      }
      // 에러가 발생해도 전체 프로세스가 중단되지 않도록 함
      return false;
    }
  }

  /**
   * 태그 업데이트를 기다리는 메모를 배치로 처리합니다.
   *
   * 실패한 메모는 isTagsUpToDate를 false로 남겨 다음 실행에서 재시도합니다.
   * 이때 tagsUpdatedAt(마지막 시도 시각)만 갱신해 대기열 뒤로 보내므로,
   * 계속 실패하는 메모가 다른 메모의 처리를 막지 않습니다.
   *
   * @param batchSize - 한 번에 처리할 메모 수
   * @param attemptedBefore - 이 시각 이후에 이미 시도한 메모는 제외
   */
  async processPendingTags(batchSize: number, attemptedBefore: Date = new Date()): Promise<BatchResult> {
    const memos = await prisma.memo.findMany({
      where: {
        isDeleted: false,
        isUserDeleted: false,
        isTagsUpToDate: false,
        OR: [{ tagsUpdatedAt: null }, { tagsUpdatedAt: { lt: attemptedBefore } }],
      },
      select: { id: true, title: true, content: true, updatedAt: true },
      orderBy: { tagsUpdatedAt: { sort: 'asc', nulls: 'first' } },
      take: batchSize,
    });

    // 1. 모든 메모의 태그 이름을 AI로 생성 (병렬, 실패하면 null)
    const tagged = await Promise.all(
      memos.map(async (memo) => ({ memo, tagNames: await this.generateTagNames(memo) }))
    );

    // 2. 태그가 있는 메모의 태그 임베딩을 한 번에 생성
    const withTags = tagged.filter(({ tagNames }) => tagNames !== null && tagNames.length > 0);
    const embeddings = await generateBatchEmbeddings(withTags.map(({ tagNames }) => tagNames!.join(" ")));
    const embeddingByMemoId = new Map(withTags.map(({ memo }, index) => [memo.id, embeddings[index]]));

    // 3. 메모별로 저장
    const result: BatchResult = { processed: memos.length, success: 0, failed: 0 };
    for (const { memo, tagNames } of tagged) {
      const embedding = embeddingByMemoId.get(memo.id) ?? null;
      // 태그는 만들었지만 임베딩에 실패했다면, 태그만 저장하고 다음 실행에서 재시도
      const isComplete = tagNames !== null && (tagNames.length === 0 || embedding !== null);

      let isSaved = false;
      if (tagNames !== null) {
        try {
          isSaved = await this.saveTags(memo, tagNames, embedding, isComplete);
          // 처리하는 동안 사용자가 수정한 메모는 대기 상태 그대로 두고 새 내용으로 다시 처리
          if (!isSaved) continue;
        } catch (error) {
          console.error(`태그 저장 실패 (memoId: ${memo.id}):`, error);
        }
      }

      if (isSaved && isComplete) {
        result.success++;
      } else {
        result.failed++;
        await updateMemoInBackground(memo, { tagsUpdatedAt: new Date() });
      }
    }

    return result;
  }

  /**
   * AI로 메모의 태그 이름을 생성합니다. 실패하면 null, 태그를 붙일 내용이 없으면 빈 배열을 반환합니다.
   */
  private async generateTagNames(memo: PendingMemo): Promise<string[] | null> {
    try {
      const plainTextContent = memo.content ? htmlToPlainText(memo.content) : "";
      const contentForTag = memo.title === '새로운 메모' ? plainTextContent : `${memo.title} ${plainTextContent}`;
      if (contentForTag.trim().length === 0) return [];

      const result = await callAIService(createTagPrompt(contentForTag), '', {
        services: ['openrouter', 'openai'],
        openrouterTimeout: 8000,
        openaiTimeout: 60000,
        maxTokens: 2000,
        temperature: 0.7
      });
      if (!result.success || !result.data) {
        throw new Error(result.error || 'AI 응답이 비어 있습니다.');
      }

      return parseTagNames(result.data);
    } catch (error) {
      console.error(`태그 생성 실패 (memoId: ${memo.id}):`, error);
      return null;
    }
  }

  /**
   * 메모의 태그와 태그 임베딩을 교체합니다. 그사이 사용자가 메모를 수정했다면 저장하지 않고 false를 반환합니다.
   */
  private async saveTags(
    memo: PendingMemo,
    tagNames: string[],
    embedding: number[] | null,
    isComplete: boolean,
  ): Promise<boolean> {
    const tags: { id: string }[] = [];
    for (const name of tagNames) {
      tags.push(await prisma.tag.upsert({ where: { name }, update: {}, create: { name }, select: { id: true } }));
    }

    return prisma.$transaction(async (tx) => {
      const isUnchanged = await updateMemoInBackground(
        memo,
        { isTagsUpToDate: isComplete, tagsUpdatedAt: new Date() },
        tx,
      );
      if (!isUnchanged) return false;

      await tx.memo.update({
        where: { id: memo.id },
        data: { tags: { set: tags }, updatedAt: memo.updatedAt },
      });

      const embeddingArrayString = embedding ? JSON.stringify(embedding) : null;
      await tx.$executeRaw`
        UPDATE "Memo"
        SET "tagEmbedding" = ${embeddingArrayString}::vector
        WHERE id = ${memo.id}
      `;
      return true;
    });
  }

  /**
   * 여러 메모에 대한 카테고리 일괄 할당 (비동기적으로 처리)
   * @param memos - 카테고리를 할당할 메모들의 배열
   * @param onMemoProcessed - (옵션) 각 메모 처리 시 호출되는 콜백 함수
   */
  async assignTaggingToMemosAsync(
    memos: { id: string; title: string; content: string | null; contentHash?: string | null }[],
  ): Promise<void> {
    // Promise.all을 사용하여 모든 메모에 대한 카테고리 할당을 병렬로 처리
    const promises = memos.map(memo =>
      this.assignTaggingToMemo(memo.id, memo.title, memo.content)
        .catch(error => {
          console.error(`메모 ${memo.id}에 대한 카테고리 할당 중 오류 발생:`, error);
          // 개별 메모의 오류로 전체 프로세스가 중단되지 않도록 함
        })
    );

    await Promise.all(promises);
  }

  /**
   * 여러 메모에 대한 카테고리 일괄 할당 (순차적으로 처리)
   * @param memos - 카테고리를 할당할 메모들의 배열
   * @param onMemoProcessed - (옵션) 각 메모 처리 시 호출되는 콜백 함수
   */
  async assignTaggingToMemos(
    memos: { id: string; title: string; content: string | null; contentHash?: string | null }[],
  ): Promise<void> {
    for (const memo of memos) {
      try {
        await this.assignTaggingToMemo(memo.id, memo.title, memo.content);
      } catch (error) {
        console.error(`메모 ${memo.id}에 대한 카테고리 할당 중 오류 발생:`, error);
        // 개별 메모의 오류로 전체 프로세스가 중단되지 않도록 함
      }
    }
  }

  /**
   * 태그 임베딩 배치 처리 작업 실행
   */
  async processBatchTagEmbeddings(): Promise<{ successCount: number; totalCount: number }> {
    // 이미 처리 중이면 건너뛰기
    if (this.isTagEmbeddingProcessing) {
      return { successCount: 0, totalCount: 0 };
    }

    this.isTagEmbeddingProcessing = true;

    let successCount = 0;
    let totalCount = 0;

    try {
      // 태그가 있는 모든 메모 조회
      const memos = await prisma.memo.findMany({
        where: {
          isDeleted: false,
          isUserDeleted: false,
          tags: {
            some: {} // 태그가 하나 이상 있는 메모
          }
        },
        include: {
          tags: true
        }
      });

      totalCount = memos.length;

      if (totalCount === 0) {
        return { successCount, totalCount };
      }

      // 태그 이름들을 텍스트로 변환하여 임베딩 생성
      const textsForEmbedding = memos.map(memo => {
        return memo.tags.map((tag: { name: string }) => tag.name).join(" ");
      });

      // 배치 임베딩 생성
      const embeddings = await generateBatchEmbeddings(textsForEmbedding);

      // 각 메모에 대해 태그 임베딩 업데이트
      for (let i = 0; i < memos.length; i++) {
        const memo = memos[i];
        const embedding = embeddings[i];

        try {
          if (embedding) {
            // Raw query로 tagEmbedding 업데이트
            const embeddingArrayString = JSON.stringify(embedding);

            await prisma.$executeRaw`
              UPDATE "Memo"
              SET "tagEmbedding" = ${embeddingArrayString}::vector
              WHERE id = ${memo.id}
            `;

            successCount++;
          }
        } catch (error) {
          console.error(`태그 임베딩 업데이트 실패 (memoId: ${memo.id}):`, error);
          // 실패한 경우 해당 메모의 임베딩 정보를 제거하여 다음 주기에 다시 시도할 수 있도록 함
          try {
            await prisma.$executeRaw`
              UPDATE "Memo"
              SET "tagEmbedding" = NULL
              WHERE id = ${memo.id}
            `;
          } catch (cleanupError) {
            console.error(`태그 임베딩 실패 후 정리 작업 실패 (memoId: ${memo.id}):`, cleanupError);
          }
        }
      }

      return { successCount, totalCount: memos.length };
    } catch (error) {
      console.error('태그 임베딩 배치 처리 중 오류 발생:', error);
      throw error;
    } finally {
      this.isTagEmbeddingProcessing = false;
    }
  }

  /**
   * 모든 메모의 태그 임베딩을 강제로 다시 생성
   * tagHash를 무시하고 모든 태그 임베딩을 재생성합니다.
   */
  async forceRegenerateTagEmbeddings(limit?: number): Promise<{ successCount: number; totalCount: number }> {
    // 이미 처리 중이면 건너뛰기
    if (this.isTagEmbeddingProcessing) {
      return { successCount: 0, totalCount: 0 };
    }

    this.isTagEmbeddingProcessing = true;

    let successCount = 0;
    let totalCount = 0;

    try {
      // 태그가 있는 모든 메모 조회 (강제 업데이트이므로 tagHash 무시)
      const memos = await prisma.memo.findMany({
        where: {
          isDeleted: false,
          isUserDeleted: false,
          tags: {
            some: {} // 태그가 하나 이상 있는 메모
          }
        },
        include: {
          tags: true
        },
        take: limit || 50,
      });

      totalCount = memos.length;

      if (totalCount === 0) {
        return { successCount, totalCount };
      }

      // 태그 이름들을 텍스트로 변환하여 임베딩 생성
      const textsForEmbedding = memos.map(memo => {
        return memo.tags.map((tag: { name: string }) => tag.name).join(" ");
      });

      // 배치 임베딩 생성
      const embeddings = await generateBatchEmbeddings(textsForEmbedding);

      // 각 메모에 대해 태그 임베딩 업데이트
      for (let i = 0; i < memos.length; i++) {
        const memo = memos[i];
        const embedding = embeddings[i];

        try {
          if (embedding) {
            // Raw query로 tagEmbedding 업데이트
            const embeddingArrayString = JSON.stringify(embedding);

            await prisma.$executeRaw`
              UPDATE "Memo"
              SET "tagEmbedding" = ${embeddingArrayString}::vector
              WHERE id = ${memo.id}
            `;

            successCount++;
          }
        } catch (error) {
          // 개별 메모 업데이트 실패는 로그만 남기고 계속 진행
          console.error(`태그 임베딩 강제 업데이트 실패 (memoId: ${memo.id}):`, error);
          // 실패한 경우 해당 메모의 임베딩 정보를 제거하여 다음 주기에 다시 시도할 수 있도록 함
          try {
            await prisma.$executeRaw`
              UPDATE "Memo"
              SET "tagEmbedding" = NULL
              WHERE id = ${memo.id}
            `;
          } catch (cleanupError) {
            console.error(`태그 임베딩 실패 후 정리 작업 실패 (memoId: ${memo.id}):`, cleanupError);
          }
        }
      }

      return { successCount, totalCount };
    } catch (error) {
      console.error('태그 임베딩 강제 재생성 중 오류 발생:', error);
      throw error;
    } finally {
      this.isTagEmbeddingProcessing = false;
    }
  }

  /**
   * 단일 메모에 대한 태그 업데이트를 비동기적으로 처리
   * @param memo - 태그를 업데이트할 메모 객체
   */
  async updateMemoTagsAsync(memo: { id: string; title: string; content: string | null }) {
    try {
      // 태그 업데이트 비동기적으로 처리
      setTimeout(async () => {
        try {
          await this.assignTaggingToMemo(memo.id, memo.title, memo.content);
        } catch (error) {
          console.error('비동기 태그 업데이트 실패:', error);
        }
      }, 0);
    } catch (error) {
      console.error('태그 업데이트 예약 실패:', error);
    }
  }
}

export default new tagService();


