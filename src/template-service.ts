import { BadRequest, NotFound } from "@feathersjs/errors"
import type { Knex } from "knex"
import { randomUUID } from "crypto"
import { compileMjml } from "./utils/template-compiler"

export interface EmailTemplateServiceOptions {
  db: Knex
}

interface TemplatePayload {
  name: string
  description?: string
  mjml_content: string
  text_template?: string
  variables?: string[]
  category?: string
  is_default?: boolean
  created_by?: string
}

export class EmailTemplateService {
  private db: Knex

  constructor(options: EmailTemplateServiceOptions) {
    this.db = options.db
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

  private normalizeRow(row: any) {
    return {
      ...row,
      variables: this.parseJsonField<string[]>(row.variables, []),
    }
  }

  private extractVariables(content: string): string[] {
    const vars = new Set<string>()
    const regex = /{{\s*([a-zA-Z0-9_\.]+)\s*}}/g
    let match = regex.exec(content)

    while (match) {
      vars.add(match[1])
      match = regex.exec(content)
    }

    return Array.from(vars)
  }

  async find(params?: { query?: Record<string, unknown> }) {
    const query = params?.query ?? {}
    let qb = this.db("email_templates").select("*").orderBy("updated_at", "desc")

    if (typeof query.category === "string" && query.category.trim()) {
      qb = qb.where("category", query.category)
    }

    const rows = await qb
    return rows.map((row) => this.normalizeRow(row))
  }

  async get(id: string) {
    const row = await this.db("email_templates").where({ id }).first()
    if (!row) {
      throw new NotFound(`Template ${id} not found`)
    }
    return this.normalizeRow(row)
  }

  async create(data: Partial<TemplatePayload>) {
    if (!data.name?.trim()) {
      throw new BadRequest("Template name is required")
    }

    if (!data.mjml_content?.trim()) {
      throw new BadRequest("mjml_content is required")
    }

    const compiled = compileMjml(data.mjml_content)
    const inferredVariables = this.extractVariables(data.mjml_content)

    const id = randomUUID()
    await this.db("email_templates").insert({
      id,
      name: data.name.trim(),
      description: data.description ?? null,
      mjml_content: data.mjml_content,
      html_template: compiled.html,
      text_template: data.text_template ?? null,
      variables: JSON.stringify(data.variables ?? inferredVariables),
      category: data.category ?? null,
      is_default: data.is_default ?? false,
      created_by: data.created_by ?? null,
    })

    return this.get(id)
  }

  async patch(id: string, data: Partial<TemplatePayload>) {
    const existing = await this.get(id)

    const mjmlContent = data.mjml_content ?? existing.mjml_content
    const compiled = compileMjml(mjmlContent)
    const inferredVariables = this.extractVariables(mjmlContent)

    await this.db("email_templates").where({ id }).update({
      name: data.name?.trim() || existing.name,
      description: data.description ?? existing.description,
      mjml_content: mjmlContent,
      html_template: compiled.html,
      text_template: data.text_template ?? existing.text_template,
      variables: JSON.stringify(data.variables ?? inferredVariables),
      category: data.category ?? existing.category,
      is_default: typeof data.is_default === "boolean" ? data.is_default : existing.is_default,
      updated_at: this.db.fn.now(),
    })

    return this.get(id)
  }

  async remove(id: string) {
    await this.get(id)

    const inUse = await this.db("emails").where({ html_template_id: id }).first()
    if (inUse) {
      throw new BadRequest("Template is in use by at least one email and cannot be deleted")
    }

    await this.db("email_templates").where({ id }).delete()
    return { id }
  }
}
