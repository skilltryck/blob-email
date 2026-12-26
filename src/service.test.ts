import { EmailService } from "./service"
import { createTransporter } from "./connections/smtp"
import { readFile } from "fs/promises"

jest.mock("./connections/smtp", () => ({
  createTransporter: jest.fn(),
}))

jest.mock("fs/promises", () => ({
  readFile: jest.fn(),
}))

describe("EmailService", () => {
  it("dispatches queue/send/retry actions via patch", async () => {
    const service = new EmailService({ db: {} as any, config: {} })

    const queueSpy = jest.spyOn(service, "queueEmail").mockResolvedValue({ id: "q" } as any)
    const sendSpy = jest.spyOn(service, "sendNow").mockResolvedValue({ id: "s" } as any)
    const retrySpy = jest.spyOn(service, "retryEmail").mockResolvedValue({ id: "r" } as any)

    await service.patch("1", { action: "queue" })
    await service.patch("2", { action: "send" })
    await service.patch("3", { action: "retry" })

    expect(queueSpy).toHaveBeenCalledWith("1", undefined)
    expect(sendSpy).toHaveBeenCalledWith("2")
    expect(retrySpy).toHaveBeenCalledWith("3")
  })

  it("returns zero processing in prevent mode", async () => {
    const service = new EmailService({ db: {} as any, config: { dev_mode: "prevent" } })
    await expect(service.processQueue()).resolves.toEqual({ processed: 0, sent: 0, failed: 0 })
  })

  it("sends SMTP mail with attachments when attachment_ids are present", async () => {
    const sendMail = jest.fn().mockResolvedValue(undefined)
    ;(createTransporter as jest.Mock).mockReturnValue({ sendMail })
    ;(readFile as jest.Mock).mockResolvedValue(Buffer.from("hello"))

    const service = new EmailService({
      db: {} as any,
      config: {
        dev_mode: "send",
        smtp: { host: "smtp.test", port: 587 },
      },
    })

    ;(service as any).getAttachmentRows = jest.fn().mockResolvedValue([
      {
        id: "a1",
        filename: "note.txt",
        file_path: "/tmp/note.txt",
        mime_type: "text/plain",
      },
    ])

    await (service as any).sendViaSmtp(
      {
        id: "e1",
        subject: "Hi",
        from_name: "System",
        from_email: "noreply@example.com",
        send_mode: "combined",
        recipients: [{ email: "to@example.com", type: "to" }],
        attachment_ids: ["a1"],
      },
      [{ recipient_type: "to", recipient_email: "to@example.com", id: "r1" }],
    )

    expect(sendMail).toHaveBeenCalledTimes(1)
    const call = sendMail.mock.calls[0][0]
    expect(call.attachments).toBeDefined()
    expect(call.attachments[0].filename).toBe("note.txt")
  })

  it("tracks recipient-level failures in separate mode", async () => {
    const sendMail = jest
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("smtp fail"))
    ;(createTransporter as jest.Mock).mockReturnValue({ sendMail })
    ;(readFile as jest.Mock).mockResolvedValue(Buffer.from("hello"))

    const service = new EmailService({
      db: {} as any,
      config: {
        dev_mode: "send",
        smtp: { host: "smtp.test", port: 587 },
      },
    })

    const result = await (service as any).sendViaSmtpWithRecipientTracking(
      {
        id: "e1",
        subject: "Hi",
        from_name: "System",
        from_email: "noreply@example.com",
        send_mode: "separate",
        recipients: [
          { email: "ok@example.com", type: "to" },
          { email: "fail@example.com", type: "to" },
        ],
        attachment_ids: [],
      },
      [
        { id: "r-ok", recipient_type: "to", recipient_email: "ok@example.com" },
        { id: "r-fail", recipient_type: "to", recipient_email: "fail@example.com" },
      ],
    )

    expect(result.sentRecipientIds).toEqual(["r-ok"])
    expect(result.failedRecipientErrors).toHaveLength(1)
    expect(result.failedRecipientErrors[0].recipientId).toBe("r-fail")
  })

  it("rate limits trackClick for recent recipient click", async () => {
    const dbMock: any = (table: string) => {
      if (table === "email_recipients") {
        return {
          where: () => ({
            first: async () => ({ id: "r1", email_id: "e1" }),
            update: async () => 1,
          }),
        }
      }

      if (table === "email_logs") {
        return {
          where: () => ({
            orderBy: () => ({
              limit: async () => [
                {
                  details: JSON.stringify({ recipient_id: "r1" }),
                  created_at: new Date().toISOString(),
                },
              ],
            }),
          }),
        }
      }

      return {
        where: () => ({ first: async () => undefined }),
      }
    }

    const service = new EmailService({ db: dbMock, config: {} })
    const result = await service.trackClick("e1", "r1", "https://example.com")

    expect(result.rate_limited).toBe(true)
    expect(result.statusCode).toBe(308)
    expect(result.location).toBe("https://example.com")
  })

  it("normalizes ISO scheduled_at values for queue updates", async () => {
    const update = jest.fn().mockResolvedValue(1)
    const dbMock: any = (table: string) => {
      if (table === "emails") {
        return {
          where: () => ({ update }),
        }
      }

      return {
        where: () => ({ first: async () => undefined }),
      }
    }
    dbMock.fn = { now: jest.fn(() => "DB_NOW") }

    const service = new EmailService({ db: dbMock, config: {} })
    jest.spyOn(service, "get").mockResolvedValue({ id: "e1", status: "draft" } as any)
    jest.spyOn(service as any, "addLog").mockResolvedValue(undefined)

    await service.queueEmail("e1", "2026-04-06T08:33:04.194Z")

    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      status: "queued",
      scheduled_at: "2026-04-06 08:33:04",
      updated_at: "DB_NOW",
    }))
  })

  it("sendNow queues immediately without ISO datetime suffix", async () => {
    const service = new EmailService({ db: {} as any, config: {} })
    const queueSpy = jest.spyOn(service, "queueEmail").mockResolvedValue({ id: "e1" } as any)
    const processSpy = jest.spyOn(service, "processQueue").mockResolvedValue({ processed: 1, sent: 1, failed: 0 })
    const getSpy = jest.spyOn(service, "get").mockResolvedValue({ id: "e1", status: "sent" } as any)

    const result = await service.sendNow("e1")

    expect(queueSpy).toHaveBeenCalledWith("e1")
    expect(processSpy).toHaveBeenCalledWith({ ids: ["e1"] })
    expect(result.id).toBe("e1")
    expect(getSpy).toHaveBeenCalled()
  })

  it("returns mapped recipients list", async () => {
    const dbMock: any = (table: string) => {
      if (table === "email_recipients") {
        return {
          where: () => ({
            orderBy: async () => [
              {
                id: "r1",
                recipient_email: "a@example.com",
                recipient_name: "A",
                recipient_type: "to",
                status: "sent",
                sent_at: "2026-03-21T12:00:00.000Z",
                opened_at: null,
                click_count: 1,
                error_message: null,
                last_opened_at: null,
                created_at: "2026-03-21T11:00:00.000Z",
                updated_at: "2026-03-21T12:01:00.000Z",
              },
            ],
          }),
        }
      }

      return {
        where: () => ({ first: async () => undefined }),
      }
    }

    const service = new EmailService({ db: dbMock, config: {} })
    jest.spyOn(service, "get").mockResolvedValue({ id: "e1" } as any)

    const rows = await service.recipients("e1")
    expect(rows).toHaveLength(1)
    expect(rows[0].email_id).toBe("e1")
    expect(rows[0].recipient_email).toBe("a@example.com")
  })
})
