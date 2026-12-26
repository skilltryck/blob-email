import { BadRequest, NotFound } from "@feathersjs/errors"
import type { Knex } from "knex"
import { randomUUID } from "crypto"
import { readFile } from "fs/promises"
import type { SendMailOptions } from "nodemailer"
import type { EmailQueueResult, EmailRecord, EmailRecipientInput } from "./models/email"
import { createTransporter } from "./connections/smtp"
import { applyTemplateVariables } from "./utils/template-compiler"
import { injectOpenTrackingPixel, rewriteLinksForTracking } from "./utils/tracking"

export type DevMode = "prevent" | "fake" | "send"

export interface BlobEmailConfig {
  smtp?: {
    host: string
    port: number
    secure?: boolean
    auth?: { user: string; pass: string }
  }
  from?: {
    name: string
    email: string
  }
  reply_to?: string
  dev_mode?: DevMode
  tracking?: {
    enabled?: boolean
    base_url?: string
  }
  attachments?: {
    base_path?: string
    max_file_size_bytes?: number
  }
}

export interface EmailServiceOptions {
  db: Knex
  config?: BlobEmailConfig
}

export class EmailService {
  private db: Knex
  private config: BlobEmailConfig

  constructor(options: EmailServiceOptions) {
    this.db = options.db
    this.config = options.config ?? {}
  }

  private parseJsonField<T>(value: unknown, fallback: T): T {
    if (value == null) return fallback
    if (typeof value === "string") {
      try {
        return JSON.parse(value) as T
      } catch {
        return fallback
      }
    }
    return value as T
  }

  private normalizeDateTime(value?: string | Date | null) {
    if (value == null) {
      return this.db.fn.now()
    }

    if (typeof value === "string") {
      const normalized = value.trim()

      if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(normalized)) {
        return normalized
      }

      const parsed = new Date(normalized)
      if (!Number.isNaN(parsed.getTime())) {
        return parsed.toISOString().slice(0, 19).replace("T", " ")
      }

      return normalized.replace("T", " ").replace("Z", "").slice(0, 19)
    }

    return value.toISOString().slice(0, 19).replace("T", " ")
  }

  private normalizeEmailRow(row: any): EmailRecord {
    return {
      ...row,
      recipients: this.parseJsonField<EmailRecipientInput[]>(row.recipients, []),
      template_variables: this.parseJsonField<Record<string, unknown>>(row.template_variables, {}),
      attachment_ids: this.parseJsonField<string[]>(row.attachment_ids, []),
      metadata: this.parseJsonField<Record<string, unknown>>(row.metadata, {}),
    }
  }

  private async addLog(emailId: string, action: string, details?: Record<string, unknown>, createdBy?: string) {
    await this.db("email_logs").insert({
      id: randomUUID(),
      email_id: emailId,
      action,
      details: JSON.stringify(details ?? {}),
      created_by: createdBy ?? null,
    })
  }

  private async syncRecipients(email: EmailRecord) {
    await this.db("email_recipients").where({ email_id: email.id }).delete()

    if (!email.recipients.length) return

    const rows = email.recipients.map((recipient) => ({
      id: randomUUID(),
      email_id: email.id,
      recipient_email: recipient.email,
      recipient_name: recipient.name ?? null,
      recipient_type: recipient.type,
      status: "pending",
    }))

    await this.db("email_recipients").insert(rows)
  }

  private async getRecipientRows(emailId: string) {
    return this.db("email_recipients").where({ email_id: emailId }).select("*")
  }

  private async getAttachmentRows(email: EmailRecord) {
    if (!email.attachment_ids?.length) {
      return []
    }

    return this.db("email_attachments")
      .where({ email_id: email.id })
      .whereIn("id", email.attachment_ids)
      .select("*")
  }

  private isWithinRateLimit(value: unknown, minutes: number): boolean {
    if (!value) return false
    const stamp = new Date(value as string)
    if (Number.isNaN(stamp.getTime())) return false

    const threshold = new Date(Date.now() - minutes * 60 * 1000)
    return stamp > threshold
  }

  private buildTrackedHtml(html: string, emailId: string, recipientId: string): string {
    const tracking = this.config.tracking
    if (!tracking?.enabled || !tracking.base_url) {
      return html
    }

    const base = tracking.base_url.replace(/\/$/, "")
    const openUrl = `${base}/emails/track/open/${emailId}/${recipientId}`
    const withPixel = injectOpenTrackingPixel(html, openUrl)

    return rewriteLinksForTracking(withPixel, (original) => {
      const encoded = encodeURIComponent(original)
      return `${base}/emails/track/click/${emailId}/${recipientId}/link/default?redirect=${encoded}`
    })
  }

  private async sendViaSmtp(email: EmailRecord, recipients: any[]): Promise<void> {
    if (!this.config.smtp) {
      throw new BadRequest("SMTP configuration is required when dev_mode is 'send'")
    }

    const transporter = createTransporter(this.config.smtp)
    const baseHtml = applyTemplateVariables(email.html_body || "", email.template_variables || {})
    const baseText = applyTemplateVariables(email.text_body || "", email.template_variables || {})
    const attachmentRows = await this.getAttachmentRows(email)
    const attachments = await Promise.all(
      attachmentRows.map(async (attachment) => ({
        filename: attachment.filename,
        content: await readFile(attachment.file_path),
        contentType: attachment.mime_type,
      })),
    )

    if (email.send_mode === "combined") {
      const to = recipients.filter((r) => r.recipient_type === "to").map((r) => r.recipient_email)
      const cc = recipients.filter((r) => r.recipient_type === "cc").map((r) => r.recipient_email)
      const bcc = recipients.filter((r) => r.recipient_type === "bcc").map((r) => r.recipient_email)

      const mailOptions: SendMailOptions = {
        from: `${email.from_name} <${email.from_email}>`,
        to: to.length ? to : undefined,
        cc: cc.length ? cc : undefined,
        bcc: bcc.length ? bcc : undefined,
        replyTo: email.reply_to || undefined,
        subject: email.subject,
        text: baseText || undefined,
        html: baseHtml || undefined,
        attachments: attachments.length ? attachments : undefined,
      }

      await transporter.sendMail(mailOptions)
      return
    }

    for (const recipient of recipients) {
      const trackedHtml = baseHtml ? this.buildTrackedHtml(baseHtml, email.id, recipient.id) : undefined
      const mailOptions: SendMailOptions = {
        from: `${email.from_name} <${email.from_email}>`,
        to: recipient.recipient_email,
        replyTo: email.reply_to || undefined,
        subject: email.subject,
        text: baseText || undefined,
        html: trackedHtml,
        attachments: attachments.length ? attachments : undefined,
      }

      await transporter.sendMail(mailOptions)
    }
  }

  private async sendViaSmtpWithRecipientTracking(email: EmailRecord, recipients: any[]) {
    if (email.send_mode === "combined") {
      await this.sendViaSmtp(email, recipients)
      return {
        sentRecipientIds: recipients.map((recipient) => recipient.id as string),
        failedRecipientErrors: [] as Array<{ recipientId: string; message: string }>,
      }
    }

    if (!this.config.smtp) {
      throw new BadRequest("SMTP configuration is required when dev_mode is 'send'")
    }

    const transporter = createTransporter(this.config.smtp)
    const baseHtml = applyTemplateVariables(email.html_body || "", email.template_variables || {})
    const baseText = applyTemplateVariables(email.text_body || "", email.template_variables || {})
    const attachmentRows = await this.getAttachmentRows(email)
    const attachments = await Promise.all(
      attachmentRows.map(async (attachment) => ({
        filename: attachment.filename,
        content: await readFile(attachment.file_path),
        contentType: attachment.mime_type,
      })),
    )

    const sentRecipientIds: string[] = []
    const failedRecipientErrors: Array<{ recipientId: string; message: string }> = []

    for (const recipient of recipients) {
      try {
        const trackedHtml = baseHtml ? this.buildTrackedHtml(baseHtml, email.id, recipient.id) : undefined
        const mailOptions: SendMailOptions = {
          from: `${email.from_name} <${email.from_email}>`,
          to: recipient.recipient_email,
          replyTo: email.reply_to || undefined,
          subject: email.subject,
          text: baseText || undefined,
          html: trackedHtml,
          attachments: attachments.length ? attachments : undefined,
        }

        await transporter.sendMail(mailOptions)
        sentRecipientIds.push(recipient.id)
      } catch (error: unknown) {
        failedRecipientErrors.push({
          recipientId: recipient.id,
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }

    return {
      sentRecipientIds,
      failedRecipientErrors,
    }
  }

  private async markRecipientsSent(emailId: string) {
    await this.db("email_recipients")
      .where({ email_id: emailId })
      .update({ status: "sent", sent_at: this.db.fn.now(), updated_at: this.db.fn.now() })
  }

  private async markRecipientSent(recipientId: string) {
    await this.db("email_recipients")
      .where({ id: recipientId })
      .update({ status: "sent", sent_at: this.db.fn.now(), updated_at: this.db.fn.now() })
  }

  private async markRecipientsFailed(emailId: string, message: string) {
    await this.db("email_recipients").where({ email_id: emailId }).update({
      status: "failed",
      error_message: message,
      updated_at: this.db.fn.now(),
    })
  }

  private async markRecipientFailed(recipientId: string, message: string) {
    await this.db("email_recipients").where({ id: recipientId }).update({
      status: "failed",
      error_message: message,
      updated_at: this.db.fn.now(),
    })
  }

  private async processSingleEmail(row: any, mode: DevMode): Promise<"sent" | "failed"> {
    const email = this.normalizeEmailRow(row)
    const recipients = await this.getRecipientRows(email.id)

    if (!recipients.length) {
      throw new BadRequest(`Email ${email.id} has no recipients rows`)
    }

    if (mode !== "send") {
      await this.markRecipientsSent(email.id)
      await this.addLog(email.id, "sent", { send_mode: email.send_mode, simulated: true })
      return "sent"
    }

    const delivery = await this.sendViaSmtpWithRecipientTracking(email, recipients)

    for (const recipientId of delivery.sentRecipientIds) {
      await this.markRecipientSent(recipientId)
    }

    for (const failed of delivery.failedRecipientErrors) {
      await this.markRecipientFailed(failed.recipientId, failed.message)
      await this.addLog(email.id, "failed", { recipient_id: failed.recipientId, error: failed.message })
    }

    await this.addLog(email.id, "sent", {
      send_mode: email.send_mode,
      sent_count: delivery.sentRecipientIds.length,
      failed_count: delivery.failedRecipientErrors.length,
    })

    return delivery.failedRecipientErrors.length > 0 ? "failed" : "sent"
  }

  async find(params?: { query?: Record<string, unknown> }) {
    const query = params?.query ?? {}
    let qb = this.db("emails").select("*").orderBy("created_at", "desc")

    if (typeof query.status === "string") {
      qb = qb.where("status", query.status)
    }

    if (typeof query.created_by === "string") {
      qb = qb.where("created_by", query.created_by)
    }

    const rows = await qb
    return rows.map((row) => this.normalizeEmailRow(row))
  }

  async get(id: string) {
    const row = await this.db("emails").where({ id }).first()
    if (!row) {
      throw new NotFound(`Email ${id} not found`)
    }
    return this.normalizeEmailRow(row)
  }

  async create(data: Partial<EmailRecord>) {
    if (!data.subject) {
      throw new BadRequest("subject is required")
    }

    if (!Array.isArray(data.recipients) || data.recipients.length === 0) {
      throw new BadRequest("At least one recipient is required")
    }

    const email: EmailRecord = {
      id: randomUUID(),
      subject: data.subject,
      from_name: data.from_name || this.config.from?.name || "System",
      from_email: data.from_email || this.config.from?.email || "noreply@example.com",
      reply_to: data.reply_to || this.config.reply_to,
      send_mode: data.send_mode || "separate",
      recipients: data.recipients,
      html_template_id: data.html_template_id ?? null,
      template_variables: data.template_variables ?? {},
      text_body: data.text_body ?? null,
      html_body: data.html_body ?? null,
      attachment_ids: data.attachment_ids ?? [],
      status: data.status || "draft",
      scheduled_at: data.scheduled_at ?? null,
      sent_at: null,
      created_by: data.created_by ?? null,
      metadata: data.metadata ?? {},
    }

    await this.db("emails").insert({
      ...email,
      recipients: JSON.stringify(email.recipients),
      template_variables: JSON.stringify(email.template_variables ?? {}),
      attachment_ids: JSON.stringify(email.attachment_ids ?? []),
      metadata: JSON.stringify(email.metadata ?? {}),
      scheduled_at: email.scheduled_at == null ? null : this.normalizeDateTime(email.scheduled_at),
    })

    await this.syncRecipients(email)
    await this.addLog(email.id, "created", { status: email.status }, email.created_by ?? undefined)

    return this.get(email.id)
  }

  async patch(id: string, data: Partial<EmailRecord> & { action?: string; notes?: string; scheduled_at?: string }) {
    if (data.action === "queue") {
      return this.queueEmail(id, data.scheduled_at)
    }

    if (data.action === "retry") {
      return this.retryEmail(id)
    }

    if (data.action === "acknowledge") {
      return this.acknowledgeEmail(id, data.notes)
    }

    if (data.action === "send") {
      return this.sendNow(id)
    }

    const existing = await this.get(id)

    if (existing.status !== "draft") {
      throw new BadRequest("Only draft emails can be updated")
    }

    await this.db("emails").where({ id }).update({
      subject: data.subject ?? existing.subject,
      recipients: data.recipients ? JSON.stringify(data.recipients) : JSON.stringify(existing.recipients),
      send_mode: data.send_mode ?? existing.send_mode,
      html_body: data.html_body ?? existing.html_body,
      text_body: data.text_body ?? existing.text_body,
      attachment_ids: data.attachment_ids
        ? JSON.stringify(data.attachment_ids)
        : JSON.stringify(existing.attachment_ids ?? []),
      reply_to: data.reply_to ?? existing.reply_to,
      template_variables: data.template_variables
        ? JSON.stringify(data.template_variables)
        : JSON.stringify(existing.template_variables ?? {}),
      metadata: data.metadata ? JSON.stringify(data.metadata) : JSON.stringify(existing.metadata ?? {}),
      updated_at: this.db.fn.now(),
    })

    if (data.recipients) {
      await this.syncRecipients({ ...existing, recipients: data.recipients })
    }

    return this.get(id)
  }

  async remove(id: string) {
    const existing = await this.get(id)

    if (!["draft", "queued", "failed"].includes(existing.status)) {
      throw new BadRequest("Only draft, queued or failed emails can be removed")
    }

    await this.db("emails").where({ id }).update({ status: "cancelled", updated_at: this.db.fn.now() })
    await this.addLog(id, "failed", { cancelled: true })
    return this.get(id)
  }

  async queueEmail(id: string, scheduledAt?: Date | string) {
    const existing = await this.get(id)
    if (existing.status !== "draft" && existing.status !== "failed") {
      throw new BadRequest("Only draft or failed emails can be queued")
    }

    const normalizedScheduledAt = this.normalizeDateTime(scheduledAt)

    await this.db("emails").where({ id }).update({
      status: "queued",
      scheduled_at: normalizedScheduledAt,
      updated_at: this.db.fn.now(),
    })

    await this.addLog(id, "queued", { scheduled_at: scheduledAt ?? "now" })

    return this.get(id)
  }

  async retryEmail(id: string) {
    return this.queueEmail(id)
  }

  async acknowledgeEmail(id: string, notes?: string) {
    const existing = await this.get(id)
    if (existing.status !== "failed") {
      throw new BadRequest("Only failed emails can be acknowledged")
    }

    await this.db("emails").where({ id }).update({
      metadata: JSON.stringify({
        ...(existing.metadata || {}),
        acknowledged: true,
        acknowledged_notes: notes || null,
      }),
      updated_at: this.db.fn.now(),
    })

    await this.addLog(id, "acknowledged", { notes: notes || null })

    return this.get(id)
  }

  async failed() {
    const rows = await this.db("emails").where({ status: "failed" }).orderBy("updated_at", "desc")
    return rows.map((row) => this.normalizeEmailRow(row))
  }

  async logs(params?: { query?: Record<string, unknown> }) {
    const query = params?.query ?? {}
    let qb = this.db("email_logs").select("*").orderBy("created_at", "desc")

    if (typeof query.email_id === "string") {
      qb = qb.where("email_id", query.email_id)
    }

    if (typeof query.action === "string") {
      qb = qb.where("action", query.action)
    }

    const rows = await qb
    return rows.map((row) => ({
      ...row,
      details: this.parseJsonField<Record<string, unknown>>(row.details, {}),
    }))
  }

  async recipients(emailId: string) {
    const email = await this.get(emailId)
    const rows = await this.db("email_recipients").where({ email_id: emailId }).orderBy("created_at", "asc")

    return rows.map((row) => ({
      id: row.id,
      email_id: email.id,
      recipient_email: row.recipient_email,
      recipient_name: row.recipient_name,
      recipient_type: row.recipient_type,
      status: row.status,
      sent_at: row.sent_at,
      opened_at: row.opened_at,
      click_count: row.click_count,
      error_message: row.error_message,
      last_opened_at: row.last_opened_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    }))
  }

  async sendNow(id: string) {
    await this.queueEmail(id)
    await this.processQueue({ ids: [id] })
    return this.get(id)
  }

  async trackOpen(emailId: string, recipientId: string) {
    const recipient = await this.db("email_recipients").where({ id: recipientId, email_id: emailId }).first()
    if (!recipient) {
      throw new NotFound("Recipient not found")
    }

    if (this.isWithinRateLimit(recipient.last_opened_at, 5)) {
      return { ok: true, rate_limited: true }
    }

    await this.db("email_recipients").where({ id: recipientId }).update({
      opened_at: recipient.opened_at ?? this.db.fn.now(),
      last_opened_at: this.db.fn.now(),
      updated_at: this.db.fn.now(),
    })

    await this.addLog(emailId, "opened", { recipient_id: recipientId })
    return { ok: true }
  }

  async trackClick(emailId: string, recipientId: string, redirect?: string) {
    const recipient = await this.db("email_recipients").where({ id: recipientId, email_id: emailId }).first()
    if (!recipient) {
      throw new NotFound("Recipient not found")
    }

    const recentClicks = await this.db("email_logs")
      .where({ email_id: emailId, action: "clicked" })
      .orderBy("created_at", "desc")
      .limit(20)

    const hasRecentClick = recentClicks.some((log) => {
      const details = this.parseJsonField<Record<string, unknown>>(log.details, {})
      return details.recipient_id === recipientId && this.isWithinRateLimit(log.created_at, 5)
    })

    if (hasRecentClick) {
      return {
        ok: true,
        rate_limited: true,
        redirect: redirect || null,
        statusCode: 308,
        location: redirect || null,
      }
    }

    await this.db("email_recipients").where({ id: recipientId }).update({
      click_count: this.db.raw("click_count + 1"),
      updated_at: this.db.fn.now(),
    })

    await this.addLog(emailId, "clicked", { recipient_id: recipientId, redirect: redirect || null })
    return {
      ok: true,
      redirect: redirect || null,
      statusCode: 308,
      location: redirect || null,
    }
  }

  async processQueue(options?: { ids?: string[] }): Promise<EmailQueueResult> {
    const devMode = this.config.dev_mode || "prevent"
    if (devMode === "prevent") {
      return { processed: 0, sent: 0, failed: 0 }
    }

    let query = this.db("emails")
      .where({ status: "queued" })
      .where("scheduled_at", "<=", this.db.fn.now())

    if (options?.ids?.length) {
      query = query.whereIn("id", options.ids)
    }

    const rows = await query.select("*")

    let sent = 0
    let failed = 0

    for (const row of rows) {
      await this.db("emails").where({ id: row.id }).update({ status: "sending", updated_at: this.db.fn.now() })

      try {
        const result = await this.processSingleEmail(row, devMode)
        if (result === "sent") {
          await this.db("emails").where({ id: row.id }).update({
            status: "sent",
            sent_at: this.db.fn.now(),
            updated_at: this.db.fn.now(),
          })
          sent += 1
        } else {
          await this.db("emails").where({ id: row.id }).update({
            status: "failed",
            updated_at: this.db.fn.now(),
          })
          failed += 1
        }
      } catch (error: unknown) {
        failed += 1
        const message = error instanceof Error ? error.message : String(error)

        await this.markRecipientsFailed(row.id, message)
        await this.addLog(row.id, "failed", { error: message })

        await this.db("emails").where({ id: row.id }).update({
          status: "failed",
          metadata: JSON.stringify({
            ...this.parseJsonField<Record<string, unknown>>(row.metadata, {}),
            process_error: message,
          }),
          updated_at: this.db.fn.now(),
        })
      }
    }

    return {
      processed: rows.length,
      sent,
      failed,
    }
  }
}
