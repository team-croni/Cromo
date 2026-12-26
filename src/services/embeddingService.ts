import { prisma } from "@lib/db/prisma";
import { generateBatchEmbeddings } from "@lib/embeddingUtils";
import crypto from "crypto";
import { htmlToPlainText } from "@utils/htmlToPlainText";
import { updateMemoInBackground } from "@lib/db/memo";
import type { BatchResult } from "@/types/batch";

/**
 * 변경된 메모들의 임베딩을 일괄 생성하는 서비스
 */
class EmbeddingService {
  private isProcessing: boolean = false;

  /**
   * 메모 내용을 기반으로 해시 생성
   * HTML을 텍스트로 변환하여 의미 있는 내용만으로 해시를 생성합니다.
   * tags 정보도 포함합니다.
   */
  private generateContentHash(title: string, content: string | null) {
    const plainTextContent = content ? htmlToPlainText(content) : "";
    const contentString = `${title} ${plainTextContent}`;
    return crypto.createHash('md5').update(contentString).digest('hex');
  }

  /**
   * 임베딩 업데이트를 기다리는 메모를 배치로 처리합니다.
   *
   * 실패한 메모는 isEmbeddingUpToDate를 false로 남겨 다음 실행에서 재시도합니다.
   * 이때 embeddingUpdatedAt(마지막 시도 시각)만 갱신해 대기열 뒤로 보내므로,
   * 계속 실패하는 메모가 다른 메모의 처리를 막지 않습니다.
   *
   * @param batchSize - 한 번에 처리할 메모 수
   * @param attemptedBefore - 이 시각 이후에 이미 시도한 메모는 제외
   */
  async processBatchEmbeddings(batchSize: number, attemptedBefore: Date = new Date()): Promise<BatchResult> {
    // 이미 처리 중이면 건너뛰기
    if (this.isProcessing) {
      return { processed: 0, success: 0, failed: 0 };
    }

    this.isProcessing = true;

    try {
      // 아직 임베딩이 생성되지 않았거나 최신화가 필요한 메모들 조회
      const memos = await prisma.memo.findMany({
        where: {
          isDeleted: false,
          isUserDeleted: false,
          OR: [
            { embeddingUpdatedAt: null },
            { isEmbeddingUpToDate: false, embeddingUpdatedAt: { lt: attemptedBefore } },
          ],
        },
        include: {
          tags: true,
        },
        orderBy: { embeddingUpdatedAt: { sort: 'asc', nulls: 'first' } },
        take: batchSize,
      });

      const targets = memos.map((memo) => {
        // HTML을 텍스트로 변환하여 의미 있는 내용만으로 임베딩을 생성합니다.
        // tags 정보도 포함합니다.
        const plainTextContent = memo.content ? htmlToPlainText(memo.content) : "";
        const tagsString = memo.tags.map((tag) => tag.name).join(" ");
        const text = memo.title === '새로운 메모' ? `${plainTextContent} ${tagsString}` : `${memo.title} ${plainTextContent} ${tagsString}`;
        const contentHash = this.generateContentHash(memo.title, memo.content);

        return {
          memo,
          text,
          contentHash,
          // 내용이 그대로면 임베딩을 다시 만들지 않고 플래그만 갱신
          isUnchanged: memo.contentHash === contentHash,
          // 빈 메모는 임베딩할 내용이 없으므로 기존 임베딩만 제거
          isBlank: text.trim().length === 0,
        };
      });

      const toEmbed = targets.filter(({ isUnchanged, isBlank }) => !isUnchanged && !isBlank);
      const embeddings = await this.generateEmbeddings(toEmbed.map(({ text }) => text));
      const embeddingByMemoId = new Map(toEmbed.map(({ memo }, index) => [memo.id, embeddings[index]]));

      const result: BatchResult = { processed: memos.length, success: 0, failed: 0 };
      for (const { memo, contentHash, isUnchanged, isBlank } of targets) {
        const embedding = embeddingByMemoId.get(memo.id) ?? null;

        if (isUnchanged || isBlank || embedding) {
          try {
            const isSaved = await prisma.$transaction(async (tx) => {
              const isUpdated = await updateMemoInBackground(
                memo,
                { isEmbeddingUpToDate: true, embeddingUpdatedAt: new Date(), contentHash },
                tx,
              );

              if (isUpdated && !isUnchanged) {
                // pgvector는 1차원 배열만 허용하므로 JSON.stringify로 변환
                const embeddingArrayString = embedding ? JSON.stringify(embedding) : null;
                await tx.$executeRaw`
                  UPDATE "Memo"
                  SET embedding = ${embeddingArrayString}::vector
                  WHERE id = ${memo.id}
                `;
              }
              return isUpdated;
            });

            // 처리하는 동안 사용자가 수정한 메모(isSaved=false)는 대기 상태 그대로 두고 새 내용으로 다시 처리
            if (isSaved) result.success++;
            continue;
          } catch (error) {
            console.error(`임베딩 저장 실패 (memoId: ${memo.id}):`, error);
          }
        }

        result.failed++;
        await updateMemoInBackground(memo, { embeddingUpdatedAt: new Date() });
      }

      return result;
    } finally {
      this.isProcessing = false;
    }
  }

  /**
   * 여러 텍스트의 임베딩을 생성합니다.
   * 너무 긴 메모처럼 하나만 문제여도 요청 전체가 실패하므로, 전부 실패하면 하나씩 다시 시도합니다.
   */
  private async generateEmbeddings(texts: string[]): Promise<Array<number[] | null>> {
    const embeddings = await generateBatchEmbeddings(texts);
    if (texts.length <= 1 || embeddings.some((embedding) => embedding !== null)) {
      return embeddings;
    }

    const retried = await Promise.all(texts.map((text) => generateBatchEmbeddings([text])));
    return retried.map(([embedding]) => embedding ?? null);
  }

  /**
   * 모든 메모의 임베딩을 강제로 다시 생성
   * isEmbeddingUpToDate와 contentHash를 무시하고 모든 임베딩을 재생성합니다.
   */
  async forceRegenerateEmbeddings(limit?: number): Promise<{ successCount: number; totalCount: number; updatedCount: number }> {
    // 이미 처리 중이면 건너뛰기
    if (this.isProcessing) {
      return { successCount: 0, totalCount: 0, updatedCount: 0 };
    }

    this.isProcessing = true;

    let successCount = 0;
    let totalCount = 0;
    let updatedCount = 0;

    try {
      // 삭제되지 않은 모든 메모 조회 (강제 업데이트이므로 플래그 무시)
      const memos = await prisma.memo.findMany({
        where: {
          isDeleted: false,
          isUserDeleted: false,
        },
        include: {
          tags: true,
        },
        take: limit || 50,
      });

      totalCount = memos.length;

      if (totalCount === 0) {
        return { successCount, totalCount, updatedCount };
      }

      // 모든 메모의 임베딩을 재생성
      const contentHashes: string[] = [];

      for (const memo of memos) {
        const currentHash = this.generateContentHash(memo.title, memo.content);
        contentHashes.push(currentHash);
      }

      // 메모의 제목과 내용을 결합하여 텍스트 배열 생성
      const textsForEmbedding = memos.map(
        (memo) => {
          const plainTextContent = memo.content ? htmlToPlainText(memo.content) : "";
          const tagsString = memo.tags.map(tag => tag.name).join(" ");
          return memo.title === '새로운 메모' ? `${plainTextContent} ${tagsString}` : `${memo.title} ${plainTextContent} ${tagsString}`;
        }
      );

      // 배치 임베딩 생성
      const embeddings = await generateBatchEmbeddings(textsForEmbedding);

      // 각 메모에 대해 임베딩 업데이트
      for (let i = 0; i < memos.length; i++) {
        const memo = memos[i];
        const embedding = embeddings[i];
        const contentHash = contentHashes[i];

        try {
          if (embedding) {
            // Raw query로 embedding 업데이트
            const embeddingArrayString = JSON.stringify(embedding);

            await prisma.$executeRaw`
              UPDATE "Memo"
              SET embedding = ${embeddingArrayString}::vector,
                  "embeddingUpdatedAt" = ${new Date()},
                  "contentHash" = ${contentHash},
                  "isEmbeddingUpToDate" = true
              WHERE id = ${memo.id}
            `;

            successCount++;
          }
        } catch (error) {
          // 개별 메모 업데이트 실패는 로그만 남기고 계속 진행
          console.error(`임베딩 강제 업데이트 실패 (memoId: ${memo.id}):`, error);
        }
      }

      updatedCount = successCount;

      return { successCount, totalCount, updatedCount };
    } catch (error) {
      // 에러 처리는 상위 호출자에게 위임
      throw error;
    } finally {
      this.isProcessing = false;
    }
  }
}

export default new EmbeddingService();
