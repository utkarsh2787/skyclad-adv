# Architecture Decision Record — SMDE v1.0

## Question 1 — Sync vs Async

**Production default: async.**

The LLM call is the bottleneck, typically 3–8 seconds per document. Blocking an HTTP connection for that duration means a single client with 10 parallel uploads can hold 10 server threads indefinitely. On a standard Node.js server with a connection limit of 1,000, 100 concurrent users uploading simultaneously would degrade response times for everyone, including health checks and status polls.

Sync mode (`?mode=sync`) is retained because it is genuinely useful for single-document, low-latency use cases — a developer testing the API, or a frontend that wants to show an immediate result after a single upload. But it is a convenience, not the default.

**Force-async thresholds:**

- File size > 2MB — larger images take longer for the LLM to process; avoid holding the connection
- When queue depth > 20 QUEUED jobs — the system is under load; forcing async prevents cascading timeouts
- Any PDF — Anthropic's document processing is slower than image processing on average

These could be implemented as middleware checks before the sync path is entered.

---

## Question 2 — Queue Choice

**Chosen: in-process queue backed by the SQLite jobs table.**

Jobs are inserted into the `jobs` table before the queue is notified. If the process crashes after the INSERT but before processing, `queue.recover()` on startup resets any stuck `PROCESSING` rows to `QUEUED`. Nothing is silently dropped.

The queue uses an EventEmitter pattern (job added → `job:added` event → `processNext()`) rather than polling. This eliminates unnecessary DB reads between jobs and gives near-zero latency between enqueue and processing start.

**Why not BullMQ/Redis now?**

This service has one deployment instance. Redis adds an operational dependency (another process to run, monitor, restart) for a benefit (cross-process job sharing) that doesn't apply yet. The in-process queue is simpler to reason about, test, and debug. The SQLite backing means it survives restarts without any additional infrastructure.

**Failure modes of the current approach:**

1. **Process crash during a job** — the job stays in `PROCESSING` until the next startup recovery. Recovery re-queues it, so the file must still exist on disk. If the file was already deleted (by a prior worker run that crashed mid-cleanup), the job will fail on retry with a readable error.
2. **No cross-instance coordination** — if two processes run (horizontal scaling), both will see QUEUED jobs and both will try to claim them. The SQLite `BEGIN IMMEDIATE` transaction in `processNext()` provides serialization on a single machine, but not across machines.
3. **Memory pressure** — the EventEmitter queue lives in the same process as the web server. A burst of 500 enqueues would create 500 concurrent filesystem reads. The concurrency cap (default: 3) prevents this.

**Migration to BullMQ for 500 concurrent extractions/min:**

Replace `queue.notify()` calls with `extractionQueue.add(...)` and the worker loop with a BullMQ `Worker`. The job payload (file path, mime type, hash, webhook URL) maps directly to BullMQ job data. The SQLite `jobs` table would still be used for the API polling endpoint — BullMQ is the processing backbone, SQLite is the audit trail.

---

## Question 3 — LLM Provider Abstraction

**Decision: built a full provider abstraction.**

The interface (`LLMProvider`) has three methods: `extract()`, `validate()`, and `healthCheck()`. Each provider implements them independently. The factory (`createProvider()` in `src/llm/index.ts`) reads `LLM_PROVIDER` at startup and returns the appropriate implementation.

This was worth the 30 extra minutes it cost because:

1. The assignment explicitly required the provider to be swappable via environment variables — that's not implementable without an interface.
2. The three providers (Anthropic, Gemini, OpenAI-compatible) have meaningfully different APIs for multimodal content: Anthropic uses a `document` source type for PDFs; Gemini uses `inlineData`; OpenAI-compatible providers don't support PDFs natively so we fall back to text extraction via `pdf-parse`.
3. Any abstraction that would need to be re-written at the first provider swap isn't actually an abstraction.

**Interface:**

```typescript
interface ExtractionInput {
  base64Data: string;
  mimeType: string;
  fileName: string;
  prompt: string;
}

interface LLMProvider {
  extract(input: ExtractionInput): Promise<string>;  // Returns raw text
  validate(prompt: string): Promise<string>;          // Text-only call (validation + repair)
  healthCheck(): Promise<boolean>;
}
```

The factory handles Groq and Mistral through the `OpenAICompatibleProvider` by passing a custom `baseURL`. Adding a fourth provider requires: a new class file + one `case` in the factory switch + updating `.env.example`.

---

## Question 4 — Schema Design

**Current approach:** structured identity fields (name, DOB, SIRB, passport, role) are stored as flat columns on `extractions`. Dynamic document-specific fields are stored as JSON blobs (`fields_json`, `validity_json`, etc.).

**Risks at scale:**

1. **Blob opacity** — you cannot write a SQL query like `WHERE fields_json CONTAINS expired_endorsement` without SQLite's `json_extract()`, which has no index support by default. Full-text search across field values requires reading every row.
2. **Schema drift** — if the LLM starts returning a new key inside `fields_json`, we have no migration path. The blob just gets bigger and less queryable over time.
3. **Validation enforcement** — a `NOT NULL` constraint on a flat column is enforced by the DB. A `NOT NULL` equivalent inside JSON is only enforced by application code.

**What I'd change for production querying:**

For **full-text search** across extracted field values: add a virtual FTS5 table (`extractions_fts`) and maintain it via triggers. Each INSERT/UPDATE to `extractions` would populate the FTS table with the concatenated text of all field values. This enables `MATCH 'expired'` queries without scanning JSON blobs.

For **"all sessions where any document has an expired COC"**: this is already fast with the current schema because `document_type` and `is_expired` are flat columns with indexes:

```sql
SELECT DISTINCT session_id FROM extractions
WHERE document_type = 'COC' AND is_expired = 1;
```

This is why I deliberately denormalized the most common query dimensions (role, expiry, confidence) into flat columns rather than leaving them inside blobs. The dynamic `fields` array is the only genuinely variable part.

---

## Question 5 — What Was Deliberately Skipped

**1. Authentication and API keys**

There is no auth on any endpoint. Every request is anonymous. In production, Manning Agent sessions should be scoped to an authenticated user (JWT or API key), and extractions should only be readable by the user who uploaded them. Skipped because: adding auth before the core pipeline was proven would add scope without reducing risk.

**2. File storage beyond the temp directory**

Uploaded files are deleted after extraction (sync mode) or after the worker processes them (async mode). In production, raw files should be stored in object storage (S3/GCS) with a retention policy for audit trails and re-extraction if the prompt is updated. Skipped because: object storage requires cloud credentials and adds deployment complexity disproportionate to a week-one prototype.

**3. Webhook retry with exponential backoff**

The webhook delivery in `src/utils/webhook.ts` is fire-and-forget. If the caller's endpoint is down, the delivery is lost. A production system would store delivery attempts in a separate table, retry with exponential backoff (1s, 5s, 30s, 5m), and surface failures in the `/api/jobs/:jobId` response. Skipped because: it requires a separate retry queue, which is its own system. The HMAC signature verification — the security-critical part — is implemented.

---

## Bonus — Prompt Versioning

**Implemented.** The `prompt_version` field (`v1.0.0`) is stored on every extraction record and exposed in the API response. This matters in production for two reasons:

1. **Audit reproducibility** — if a Manning Agent disputes an extraction result, you can identify exactly which prompt was used and re-run it.
2. **Regression detection** — when the prompt is updated, you can compare extraction quality before and after by querying `WHERE prompt_version = 'v1.0.0'` vs `'v1.1.0'` on the same document types.

The prompt version is defined as a constant in `config.ts` and injected at extraction time. Changing the prompt requires bumping the version string — a deliberate, visible action.
