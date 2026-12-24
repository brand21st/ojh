# Using ChatGPT, Gemini, Claude, or Cursor with PostBus

PostBus does not run an AI model for integrations. You copy documentation into the assistant you already use.

## Steps

1. Open **Dashboard → Integrations → Developer API**.
2. Create a test key (`pb_test_…`). Switch to a live key when the integration works. Copy the secret once into Google Apps Script **Project Settings → Script properties** (`POSTBUS_API_KEY`). Never paste the key into ChatGPT.
3. Download `postbus-skill.md` from https://www.postbus.in/developers/build-with-ai. For Claude Code, save it as `.claude/skills/postbus/SKILL.md`; that page lists the folder for other tools.
4. Download `openapi.yaml` / `openapi.json` and `POSTBUS_API_REFERENCE.md`, or open https://www.postbus.in/developers.
5. Copy a **Build with AI** prompt (Sheets, CRM, ERP, or custom app) from the **Docs and AI** tab.
6. In ChatGPT or Gemini, attach the skill file and docs and paste the prompt.
7. Describe your actual sheet headers. Ask the model to map those headers to the documented JSON fields.
8. Review the script: it must call only `/api/merchant/v1`, use `Idempotency-Key`, store `external_order_id`, and keep create vs book as separate functions.

## Rules to give the model

- Do not invent endpoints or fields.
- Do not auto-book on create.
- Do not use sheet row numbers as the only identity after sorting.
- A shipment is booked when `booked_at` is set. `QUEUED` and `BOOKING` only mean booking was requested.
- Book again after a failure with a new `Idempotency-Key`.
- For cash on delivery, send `payment_status: "COD"`.
- On HTTP 429, honor `Retry-After`.
- Never log the bearer token.
