import { inngest } from "./client";
import { runPendingBatches } from "./runPendingBatches";
import { permanentlyDeleteOldSoftDeletedUsers } from "@/lib/db/user";

// Inngest의 cron은 기본이 UTC이므로 한국 시간으로 실행하려면 TZ를 지정해야 함

// Purge deleted users function
export const purgeUsers = inngest.createFunction(
  {
    id: "purge-deleted-users",
    name: "Purge Deleted Users",
  },
  { cron: "TZ=Asia/Seoul 0 0 * * *" }, // 매일 자정 (한국 시간)
  async ({ step }) => {
    const result = await permanentlyDeleteOldSoftDeletedUsers();
    // logger.scheduler(`Purge deleted users job completed. Result: ${JSON.stringify(result)}`);
    return result;
  }
);

// Purge deleted users function - event triggered
export const purgeUsersEvent = inngest.createFunction(
  {
    id: "purge-deleted-users-event",
    name: "Purge Deleted Users Event",
  },
  { event: "app/run.purge-users-job" }, // Event trigger for manual execution
  async ({ step }) => {
    const result = await permanentlyDeleteOldSoftDeletedUsers();
    // logger.scheduler(`Purge deleted users job completed. Result: ${JSON.stringify(result)}`);
    return result;
  }
);

// 임베딩: 한 번 실행에 최대 200개 (10개씩 20번)
const EMBEDDING_BATCHES = {
  batchSize: 10,
  maxBatches: 20,
  processBatch: async (batchSize: number, attemptedBefore: Date) => {
    const { default: embeddingService } = await import("@/services/embeddingService");
    return embeddingService.processBatchEmbeddings(batchSize, attemptedBefore);
  },
};

// 태그: 한 번 실행에 최대 200개 (메모마다 AI를 한 번씩 호출하므로 5개씩 40번)
const TAG_BATCHES = {
  batchSize: 5,
  maxBatches: 40,
  processBatch: async (batchSize: number, attemptedBefore: Date) => {
    const { default: tagService } = await import("@/services/tagService");
    return tagService.processPendingTags(batchSize, attemptedBefore);
  },
};

// Process embeddings function - event triggered
export const processEmbeddings = inngest.createFunction(
  {
    id: "process-embedding-updates",
    name: "Process Embedding Updates",
  },
  { event: "app/process.embedding-updates" }, // Trigger event for embedding updates
  async ({ step }) => runPendingBatches(step, EMBEDDING_BATCHES)
);

// Process embeddings function - scheduled
export const processEmbeddingsScheduled = inngest.createFunction(
  {
    id: "process-embedding-updates-scheduled",
    name: "Process Embedding Updates Scheduled",
  },
  { cron: "TZ=Asia/Seoul 0 4 * * *" }, // 매일 새벽 4시 (한국 시간)
  async ({ step }) => runPendingBatches(step, EMBEDDING_BATCHES)
);

// Process tags function
export const processTags = inngest.createFunction(
  {
    id: "process-tag-updates",
    name: "Process Tag Updates",
  },
  { event: "app/process.tag-updates" }, // Trigger event for tag updates
  async ({ step }) => runPendingBatches(step, TAG_BATCHES)
);

// Process tags function - scheduled
export const processTagsScheduled = inngest.createFunction(
  {
    id: "process-tag-updates-scheduled",
    name: "Process Tag Updates Scheduled",
  },
  { cron: "TZ=Asia/Seoul 30 4 * * *" }, // 매일 새벽 4시 30분 (한국 시간)
  async ({ step }) => runPendingBatches(step, TAG_BATCHES)
);
