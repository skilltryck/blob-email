import type { Knex } from "knex"

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("emails", (table) => {
    table.uuid("id").primary()
    table.string("host_project_id", 191).nullable()
    table.string("subject", 500).notNullable()
    table.string("from_name", 191).notNullable()
    table.string("from_email", 191).notNullable()
    table.string("reply_to", 191).nullable()
    table.enu("send_mode", ["combined", "separate"]).notNullable().defaultTo("separate")
    table.json("recipients").notNullable()
    table.uuid("html_template_id").nullable()
    table.json("template_variables").nullable()
    table.text("text_body", "longtext").nullable()
    table.text("html_body", "longtext").nullable()
    table.json("attachment_ids").nullable()
    table
      .enu("status", ["draft", "queued", "sending", "sent", "failed", "cancelled"])
      .notNullable()
      .defaultTo("draft")
    table.dateTime("scheduled_at").nullable()
    table.dateTime("sent_at").nullable()
    table.uuid("created_by").nullable()
    table.json("metadata").nullable()
    table.timestamp("created_at").defaultTo(knex.fn.now())
    table.timestamp("updated_at").defaultTo(knex.fn.now())

    table.index(["status"], "idx_emails_status")
    table.index(["scheduled_at"], "idx_emails_scheduled_at")
    table.index(["created_at"], "idx_emails_created_at")
  })

  await knex.schema.createTable("email_recipients", (table) => {
    table.uuid("id").primary()
    table.uuid("email_id").notNullable().references("id").inTable("emails").onDelete("CASCADE")
    table.string("recipient_email", 191).notNullable()
    table.string("recipient_name", 191).nullable()
    table.enu("recipient_type", ["to", "cc", "bcc"]).notNullable().defaultTo("to")
    table
      .enu("status", ["pending", "sent", "bounced", "failed", "unsubscribed"])
      .notNullable()
      .defaultTo("pending")
    table.dateTime("sent_at").nullable()
    table.dateTime("opened_at").nullable()
    table.integer("click_count").notNullable().defaultTo(0)
    table.dateTime("last_opened_at").nullable()
    table.text("error_message", "longtext").nullable()
    table.timestamp("created_at").defaultTo(knex.fn.now())
    table.timestamp("updated_at").defaultTo(knex.fn.now())

    table.index(["email_id"], "idx_email_recipients_email_id")
    table.index(["recipient_email"], "idx_email_recipients_email")
    table.index(["opened_at"], "idx_email_recipients_opened_at")
  })

  await knex.schema.createTable("email_templates", (table) => {
    table.uuid("id").primary()
    table.string("name", 191).notNullable()
    table.text("description", "longtext").nullable()
    table.text("mjml_content", "longtext").notNullable()
    table.text("html_template", "longtext").notNullable()
    table.text("text_template", "longtext").nullable()
    table.json("variables").nullable()
    table.string("category", 120).nullable()
    table.boolean("is_default").notNullable().defaultTo(false)
    table.uuid("created_by").nullable()
    table.timestamp("created_at").defaultTo(knex.fn.now())
    table.timestamp("updated_at").defaultTo(knex.fn.now())
  })

  await knex.schema.createTable("email_attachments", (table) => {
    table.uuid("id").primary()
    table.uuid("email_id").notNullable().references("id").inTable("emails").onDelete("CASCADE")
    table.string("filename", 255).notNullable()
    table.string("file_path", 1024).notNullable()
    table.string("mime_type", 191).notNullable()
    table.integer("file_size").notNullable()
    table.enu("source", ["upload", "blob-pdf", "generated"]).notNullable().defaultTo("upload")
    table.uuid("source_id").nullable()
    table.timestamp("created_at").defaultTo(knex.fn.now())

    table.index(["email_id"], "idx_email_attachments_email_id")
  })

  await knex.schema.createTable("email_logs", (table) => {
    table.uuid("id").primary()
    table.uuid("email_id").notNullable().references("id").inTable("emails").onDelete("CASCADE")
    table.uuid("recipient_id").nullable().references("id").inTable("email_recipients").onDelete("SET NULL")
    table
      .enu("action", [
        "created",
        "queued",
        "sent",
        "opened",
        "clicked",
        "bounced",
        "failed",
        "acknowledged",
        "unsubscribed",
      ])
      .notNullable()
    table.json("details").nullable()
    table.timestamp("created_at").defaultTo(knex.fn.now())
    table.uuid("created_by").nullable()

    table.index(["email_id"], "idx_email_logs_email_id")
    table.index(["created_at"], "idx_email_logs_created_at")
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("email_logs")
  await knex.schema.dropTableIfExists("email_attachments")
  await knex.schema.dropTableIfExists("email_templates")
  await knex.schema.dropTableIfExists("email_recipients")
  await knex.schema.dropTableIfExists("emails")
}
