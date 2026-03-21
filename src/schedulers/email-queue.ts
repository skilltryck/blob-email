import cron, { type ScheduledTask } from "node-cron"

export interface QueueProcessor {
  processQueue: () => Promise<unknown>
}

export function startEmailQueueScheduler(processor: QueueProcessor): ScheduledTask {
  return cron.schedule("* * * * *", async () => {
    try {
      await processor.processQueue()
    } catch (error) {
      console.error("blob-email scheduler failed:", error)
    }
  })
}
