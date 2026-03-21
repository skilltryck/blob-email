export function injectOpenTrackingPixel(html: string, trackingUrl: string): string {
  if (!html || !trackingUrl) return html

  const pixel = `<img src=\"${trackingUrl}\" alt=\"\" style=\"display:none;width:1px;height:1px;\" />`
  if (html.includes("</body>")) {
    return html.replace("</body>", `${pixel}</body>`)
  }

  return `${html}${pixel}`
}

export function rewriteLinksForTracking(html: string, linkBuilder: (originalUrl: string) => string): string {
  if (!html) return html

  return html.replace(/href=[\"']([^\"']+)[\"']/g, (_full, url: string) => {
    const rewritten = linkBuilder(url)
    return `href=\"${rewritten}\"`
  })
}
