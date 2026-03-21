import { applyTemplateVariables, compileMjml } from "./template-compiler"

describe("template-compiler", () => {
  it("compiles valid MJML into HTML", () => {
    const result = compileMjml("<mjml><mj-body><mj-section><mj-column><mj-text>Hello</mj-text></mj-column></mj-section></mj-body></mjml>")

    expect(result.html).toContain("Hello")
    expect(Array.isArray(result.errors)).toBe(true)
  })

  it("replaces template variables with nested keys", () => {
    const rendered = applyTemplateVariables("Hi {{ user.name }}", { user: { name: "Alex" } })
    expect(rendered).toBe("Hi Alex")
  })
})
