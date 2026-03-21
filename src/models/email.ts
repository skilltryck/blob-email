export type RecipientType = "to" | "cc" | "bcc"
export type SendMode = "combined" | "separate"

export type EmailStatus = "draft" | "queued" | "sending" | "sent" | "failed" | "cancelled"

export interface EmailRecipientInput {
  email: string
  name?: string
  type: RecipientType
  variables?: Record<string, unknown>
}

export interface EmailRecord {
  id: string
  host_project_id?: string | null
  subject: string
  from_name: string
  from_email: string
  reply_to?: string | null
  send_mode: SendMode
  recipients: EmailRecipientInput[]
  html_template_id?: string | null
  template_variables?: Record<string, unknown>
  text_body?: string | null
  html_body?: string | null
  attachment_ids?: string[]
  status: EmailStatus
  scheduled_at?: string | Date | null
  sent_at?: string | Date | null
  created_by?: string | null
  metadata?: Record<string, unknown>
  created_at?: string | Date
  updated_at?: string | Date
}

export interface EmailQueueResult {
  processed: number
  sent: number
  failed: number
}
