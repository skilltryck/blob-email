import { BadRequest, NotFound } from "@feathersjs/errors"
import type { Knex } from "knex"
import { randomUUID } from "crypto"
import path from "path"
import { saveAttachmentToDisk } from "./utils/attachment-handler"

export interface AttachmentServiceOptions {
  db: Knex
  basePath?: string
  maxFileSizeBytes?: number
}

interface CreateAttachmentPayload {
  emailId: string
  filename?: string
  mime_type?: string
  content_base64?: string
  content?: string
  file?: {
    originalname?: string
    mimetype?: string
    buffer?: Buffer | Uint8Array | number[]
  }
  source?: "upload" | "blob-pdf" | "generated"
  source_id?: string
}

export class EmailAttachmentService {
  private db: Knex
  private basePath: string
  private maxFileSizeBytes: number

  constructor(options: AttachmentServiceOptions) {
    this.db = options.db
    this.basePath = options.basePath || path.resolve(process.cwd(), "private/emails")
    this.maxFileSizeBytes = options.maxFileSizeBytes || 2 * 1024 * 1024
  }

  async find(params?: { query?: Record<string, unknown> }) {
    const emailId = params?.query?.email_id
    let qb = this.db("email_attachments").select("*").orderBy("created_at", "desc")

    if (typeof emailId === "string" && emailId.trim()) {
      qb = qb.where({ email_id: emailId })
    }

    return qb
  }

  async create(data: CreateAttachmentPayload) {
    if (!data.emailId) {
      throw new BadRequest("emailId is required")
    }

    const filename = data.filename || data.file?.originalname
    const mimeType = data.mime_type || data.file?.mimetype || "application/octet-stream"

    let contentBase64 = data.content_base64 || data.content
    if (!contentBase64 && data.file?.buffer) {
      const buf = Buffer.isBuffer(data.file.buffer) ? data.file.buffer : Buffer.from(data.file.buffer)
      contentBase64 = buf.toString("base64")
    }

    if (!filename || !contentBase64) {
      throw new BadRequest("filename and content are required (content_base64, content, or file.buffer)")
    }

    if (contentBase64.includes(",")) {
      contentBase64 = contentBase64.split(",")[1]
    }

    const emailExists = await this.db("emails").where({ id: data.emailId }).first()
    if (!emailExists) {
      throw new NotFound(`Email ${data.emailId} not found`)
    }

    const saved = await saveAttachmentToDisk({
      basePath: this.basePath,
      emailId: data.emailId,
      filename,
      contentBase64,
    })

    const id = randomUUID()
    await this.db("email_attachments").insert({
      id,
      email_id: data.emailId,
      filename,
      file_path: saved.filePath,
      mime_type: mimeType,
      file_size: saved.fileSize,
      source: data.source || "upload",
      source_id: data.source_id || null,
    })

    const warning = saved.fileSize > this.maxFileSizeBytes ? "File exceeds recommended 2MB size" : null
    return {
      id,
      email_id: data.emailId,
      filename,
      file_path: saved.filePath,
      mime_type: mimeType,
      file_size: saved.fileSize,
      source: data.source || "upload",
      source_id: data.source_id || null,
      warning,
    }
  }

  async remove(id: string) {
    const existing = await this.db("email_attachments").where({ id }).first()
    if (!existing) {
      throw new NotFound(`Attachment ${id} not found`)
    }

    await this.db("email_attachments").where({ id }).delete()
    return { id }
  }
}
