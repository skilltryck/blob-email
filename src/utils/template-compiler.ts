import mjml2html from "mjml"

export interface CompileTemplateResult {
  html: string
  errors: string[]
}

export function compileMjml(mjmlContent: string): CompileTemplateResult {
  const result = mjml2html(mjmlContent, { validationLevel: "soft" })
  const errors = (result.errors || []).map((err: { formattedMessage?: string; message?: string }) => {
    return err.formattedMessage || err.message || "MJML validation error"
  })

  return {
    html: result.html,
    errors,
  }
}

export function applyTemplateVariables(template: string, variables: Record<string, unknown> = {}): string {
  return template.replace(/{{\s*([a-zA-Z0-9_\.]+)\s*}}/g, (_, key: string) => {
    const value = key.split(".").reduce<unknown>((acc, part) => {
      if (acc && typeof acc === "object" && part in (acc as Record<string, unknown>)) {
        return (acc as Record<string, unknown>)[part]
      }
      return undefined
    }, variables)

    return value == null ? "" : String(value)
  })
}
