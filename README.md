# Smart Maritime Document Extractor (SMDE)

Production-oriented backend API for extracting structured data from maritime seafarer certification documents using a vision-capable LLM.

## Quick Start (under 5 minutes)

### Prerequisites

- Node.js 20+
- npm 9+
- An API key for one of: Anthropic, Google Gemini, OpenAI, Groq, or Mistral

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
```

Edit `.env` and set at minimum:

```env
LLM_PROVIDER=anthropic       # or gemini | openai | groq | mistral
LLM_MODEL=claude-haiku-4-5-20251001
LLM_API_KEY=your-key-here
```

**Free options with no credit card:**
- Google Gemini: [aistudio.google.com](https://aistudio.google.com) — set `LLM_PROVIDER=gemini`, `LLM_MODEL=gemini-2.0-flash`
- Groq: [console.groq.com](https://console.groq.com) — set `LLM_PROVIDER=groq`, `LLM_MODEL=llama-3.2-11b-vision-preview`, `LLM_BASE_URL=https://api.groq.com/openai/v1`

### 3. Run

```bash
npm run dev
```

Server starts at `http://localhost:3000`.

---

## API Reference

### POST /api/extract

Upload a document and extract structured maritime data.

```bash
# Sync (default) — blocks until extraction is complete
curl -X POST http://localhost:3000/api/extract \
  -F "document=@PEME_Samoya.pdf" \
  -F "sessionId=optional-session-id"

# Async — returns immediately with a jobId
curl -X POST "http://localhost:3000/api/extract?mode=async" \
  -F "document=@COC_Salonoy.jpg" \
  -F "webhookUrl=https://your-server.com/webhook"
```

**Accepted types:** `image/jpeg`, `image/png`, `application/pdf`  
**Max size:** 10MB  
**Deduplication:** uploading the same file twice to the same session returns the cached result with `X-Deduplicated: true`

---

### GET /api/jobs/:jobId

Poll an async extraction job.

```bash
curl http://localhost:3000/api/jobs/550e8400-e29b-41d4-a716-446655440000
```

States: `QUEUED → PROCESSING → COMPLETE | FAILED`

---

### POST /api/jobs/:jobId/retry

Re-queue a failed job.

```bash
curl -X POST http://localhost:3000/api/jobs/550e8400-e29b-41d4-a716-446655440000/retry
```

---

### GET /api/sessions/:sessionId

List all documents in a session.

```bash
curl http://localhost:3000/api/sessions/550e8400-e29b-41d4-a716-446655440000
```

---

### POST /api/sessions/:sessionId/validate

Cross-document compliance assessment (requires ≥ 2 complete extractions).

```bash
curl -X POST http://localhost:3000/api/sessions/550e8400-e29b-41d4-a716-446655440000/validate
```

---

### GET /api/sessions/:sessionId/report

Full compliance report for a Manning Agent (derived from DB data, no LLM call).

```bash
curl http://localhost:3000/api/sessions/550e8400-e29b-41d4-a716-446655440000/report
```

---

### GET /api/sessions/:sessionId/expiring?withinDays=90

Documents expiring within N days, sorted by urgency.

```bash
curl "http://localhost:3000/api/sessions/550e8400-e29b-41d4-a716-446655440000/expiring?withinDays=30"
```

---

### GET /api/health

```bash
curl http://localhost:3000/api/health
```

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DATABASE_PATH` | `./data/smde.db` | SQLite file path |
| `LLM_PROVIDER` | `anthropic` | `anthropic \| gemini \| openai \| groq \| mistral` |
| `LLM_MODEL` | `claude-haiku-4-5-20251001` | Model name for the selected provider |
| `LLM_API_KEY` | — | API key (required) |
| `LLM_BASE_URL` | — | Custom base URL (for Groq/Mistral) |
| `LLM_TIMEOUT_MS` | `30000` | LLM request timeout |
| `QUEUE_CONCURRENCY` | `3` | Max parallel async jobs |
| `RATE_LIMIT_MAX` | `10` | Max POST /api/extract requests per window |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate limit window (ms) |
| `WEBHOOK_SECRET` | — | HMAC secret for webhook signatures |

---

## Running Tests

```bash
# Unit tests (no API key needed)
npm run test:unit

# Integration tests (mocks the LLM — no API key needed)
npm run test:integration

# All tests
npm test
```

---

## LLM Reliability

The service handles all of the following automatically:

- **Markdown fences** — `extractJson()` strips ` ```json ``` ` wrappers and finds the outermost `{...}`
- **Parse failure** — sends a repair prompt to the LLM; stores the raw response regardless
- **LOW confidence** — automatically retries with a more-focused prompt including the file name and MIME type
- **Timeout** — 30s timeout enforced at provider level; job is marked `FAILED` with `retryable: true`
- **Never discard** — every upload, even total failures, produces a `status: FAILED` record in the database

---

## Webhook Verification

Async job results are POSTed with an `X-SMDE-Signature` header:

```
X-SMDE-Signature: sha256=<hmac-sha256 of request body using WEBHOOK_SECRET>
```

Verify in your receiver:

```typescript
const expectedSig = `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex')}`;
const isValid = timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig));
```

---

## Project Structure

```
src/
├── index.ts                 # App entry point
├── config.ts                # Environment configuration
├── types/index.ts           # TypeScript interfaces
├── db/index.ts              # SQLite init + schema migrations
├── llm/
│   ├── index.ts             # Extraction + validation orchestration
│   ├── prompts.ts           # All LLM prompts (versioned)
│   └── providers/           # Anthropic, Gemini, OpenAI-compatible
├── queue/
│   ├── index.ts             # In-process queue (DB-backed)
│   └── worker.ts            # Job processing logic
├── middleware/
│   ├── rateLimiter.ts       # Token-bucket rate limiter
│   └── upload.ts            # Multer configuration
├── routes/
│   ├── extract.ts           # POST /api/extract
│   ├── jobs.ts              # GET/POST /api/jobs/*
│   ├── sessions.ts          # GET/POST /api/sessions/*
│   └── health.ts            # GET /api/health
└── utils/
    ├── jsonExtractor.ts     # Robust JSON boundary extraction
    ├── hash.ts              # SHA-256 file hash + HMAC
    └── webhook.ts           # Webhook delivery with signature
```
