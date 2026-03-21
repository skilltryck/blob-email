import { mkdir, writeFile } from "fs/promises"
import path from "path"

export interface SaveAttachmentInput {
  basePath: string
  emailId: string
  filename: string
  contentBase64: string
}

function sanitizeFilename(filename: string): string {
  return filename.replace(/[^a-zA-Z0-9._-]/g, "_")
}

export async function saveAttachmentToDisk(input: SaveAttachmentInput) {
  const now = new Date()
  const year = String(now.getUTCFullYear())
  const month = String(now.getUTCMonth() + 1).padStart(2, "0")
  const safeName = sanitizeFilename(input.filename)

  const dir = path.join(input.basePath, year, month, input.emailId)
  await mkdir(dir, { recursive: true })

  const filePath = path.join(dir, safeName)
  const content = Buffer.from(input.contentBase64, "base64")
  await writeFile(filePath, content)

  return {
    filePath,
    fileSize: content.byteLength,
    relativePath: path.join(year, month, input.emailId, safeName),
  }
}
