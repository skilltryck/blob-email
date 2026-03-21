import type { Application } from "@feathersjs/feathers"
import type { Knex } from "knex"
import { EmailService, type BlobEmailConfig } from "./service"
import { EmailTemplateService } from "./template-service"
import { EmailAttachmentService } from "./attachment-service"
import { startEmailQueueScheduler } from "./schedulers/email-queue"

export interface BlobEmailOptions {
  path?: string
  db?: Knex
  config?: BlobEmailConfig
  startScheduler?: boolean
  registerHttpTrackingRoutes?: boolean
}

export default function blobEmail(options: BlobEmailOptions = {}) {
  return async (app: Application) => {
    const path = options.path ?? "emails"
    const db = options.db ?? app.get("knex")

    if (!db) {
      throw new Error("Database connection (Knex) is required. Pass it via options.db or set app.get('knex').")
    }

    const service = new EmailService({
      db,
      config: options.config ?? app.get("email") ?? {},
    })
    const templateService = new EmailTemplateService({ db })
    const emailConfig = options.config ?? app.get("email") ?? {}
    const attachmentService = new EmailAttachmentService({
      db,
      basePath: emailConfig.attachments?.base_path,
      maxFileSizeBytes: emailConfig.attachments?.max_file_size_bytes,
    })

    app.use(path, service as any)
    app.use(`${path}/templates`, templateService as any)
    app.use(`${path}/attachments`, attachmentService as any)

    app.use(
      `${path}/actions`,
      {
        async create(data: { id: string; action: string; scheduled_at?: string; notes?: string }) {
          if (!data?.id || !data?.action) {
            throw new Error("id and action are required")
          }
          return service.patch(data.id, data)
        },
      } as any,
    )

    app.use(
      `${path}/failed`,
      {
        async find() {
          return service.failed()
        },
      } as any,
    )

    app.use(
      `${path}/logs`,
      {
        async find(params: any) {
          return service.logs(params)
        },
      } as any,
    )

    app.use(
      `${path}/recipients`,
      {
        async find(params: any) {
          const emailId = params?.query?.email_id
          if (!emailId || typeof emailId !== "string") {
            throw new Error("email_id query parameter is required")
          }
          return service.recipients(emailId)
        },
      } as any,
    )

    app.use(
      `${path}/track/open`,
      {
        async create(data: { emailId: string; recipientId: string }) {
          return service.trackOpen(data.emailId, data.recipientId)
        },
      } as any,
    )

    app.use(
      `${path}/track/click`,
      {
        async create(data: { emailId: string; recipientId: string; redirect?: string }) {
          return service.trackClick(data.emailId, data.recipientId, data.redirect)
        },
      } as any,
    )

    // Native HTTP routes for tracking pixel and redirect behavior.
    if (options.registerHttpTrackingRoutes !== false) {
      ;(app as any).use(`${path}/track/open/:emailId/:recipientId`, async (req: any, res: any) => {
        try {
          await service.trackOpen(req.params.emailId, req.params.recipientId)
          // 1x1 transparent GIF
          const pixel = Buffer.from("R0lGODlhAQABAIABAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64")
          res.set("Content-Type", "image/gif")
          res.status(200).send(pixel)
        } catch {
          res.status(404).end()
        }
      })

      ;(app as any).use(`${path}/track/click/:emailId/:recipientId`, async (req: any, res: any) => {
        try {
          const redirect = typeof req.query?.redirect === "string" ? req.query.redirect : undefined
          const result = await service.trackClick(req.params.emailId, req.params.recipientId, redirect)

          if (result.location) {
            res.redirect(result.statusCode || 308, result.location)
            return
          }

          res.status(204).end()
        } catch {
          res.status(404).end()
        }
      })
    }

    if (options.startScheduler !== false) {
      startEmailQueueScheduler(service)
    }
  }
}

export * from "./service"
export * from "./template-service"
export * from "./attachment-service"
export * from "./models/email"
export * from "./utils/template-compiler"
export * from "./utils/tracking"
export * from "./utils/attachment-handler"
