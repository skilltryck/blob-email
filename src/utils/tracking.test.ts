import { injectOpenTrackingPixel, rewriteLinksForTracking } from "./tracking"

describe("tracking utils", () => {
  it("injects pixel before closing body", () => {
    const html = "<html><body><p>Hello</p></body></html>"
    const result = injectOpenTrackingPixel(html, "https://api.test/open")

    expect(result).toContain("https://api.test/open")
    expect(result).toContain("</body>")
  })

  it("rewrites anchor href values", () => {
    const html = '<a href="https://example.com/page">Read</a>'
    const result = rewriteLinksForTracking(html, () => "https://api.test/click")

    expect(result).toContain('href="https://api.test/click"')
  })
})
