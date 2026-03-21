# @skilltryck/blob-email

Email module for Feathers.js applications.

## Features

- Draft, queue and send emails
- Combined or separate recipient delivery
- Template support with MJML compilation
- Basic recipient tracking primitives
- Queue scheduler with dev mode support

## Host Integration Notes

### Actions API

Instead of custom nested routes, operational actions are available via:

- `POST /emails/actions`

Payload examples:

```json
{ "id": "email-id", "action": "queue", "scheduled_at": "2026-03-22T10:00:00.000Z" }
```

```json
{ "id": "email-id", "action": "send" }
```

```json
{ "id": "email-id", "action": "retry" }
```

```json
{ "id": "email-id", "action": "acknowledge", "notes": "Investigated by admin" }
```

### Attachment Upload Formats

Endpoint:

- `POST /emails/attachments`

Accepted payload shapes:

- Base64 direct:

```json
{
  "emailId": "email-id",
  "filename": "invoice.pdf",
  "mime_type": "application/pdf",
  "content_base64": "JVBERi0xLjc..."
}
```

- Multipart-like object payload (when proxy/adapter forwards parsed file object):

```json
{
  "emailId": "email-id",
  "file": {
    "originalname": "invoice.pdf",
    "mimetype": "application/pdf",
    "buffer": "<binary buffer>"
  }
}
```

The service stores attachments at `base_path/YYYY/MM/emailId/filename`.

### Pending Attachments (Frontend)

If a draft does not exist yet, `bloc-email` can send files as `pending_attachments` in the email payload.
The send/queue composable will:

1. Create draft email.
2. Upload pending attachments.
3. Patch `attachment_ids` on the draft.
4. Trigger send/queue action.

### Click Tracking Redirect Contract

`trackClick` returns redirect metadata:

```json
{
  "ok": true,
  "redirect": "https://example.com",
  "statusCode": 308,
  "location": "https://example.com"
}
```

Host projects can use this response to issue an actual HTTP redirect in their transport layer.

### Native HTTP Tracking Routes

`blob-email` now also registers native GET routes by default:

- `GET /emails/track/open/:emailId/:recipientId`
  - tracks open
  - returns a 1x1 transparent GIF

- `GET /emails/track/click/:emailId/:recipientId?redirect=<url>`
  - tracks click
  - returns `308` redirect to the `redirect` URL when present

Disable native HTTP route registration if needed:

```ts
blobEmail({
  db: app.get("knex"),
  registerHttpTrackingRoutes: false,
})
```

## Quick Start

```ts
import blobEmail from "@skilltryck/blob-email"

app.configure(
  blobEmail({
    path: "emails",
    db: app.get("knex"),
  }),
)
```

## Build

```bash
yarn build
```
