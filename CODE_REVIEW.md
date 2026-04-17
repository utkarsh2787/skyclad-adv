# Code Review: feat/add-document-extraction-endpoint

**Author:** Junior Engineer  
**Reviewer:** Senior Backend Engineer  
**Status:** Changes Requested

---

## Summary

Good first attempt — you got the core flow working and that's the most important thing at this stage. The code is readable and the intent is clear. But before this goes anywhere near production, there are several issues that would create real problems: a hardcoded API key, an unbounded global state accumulator, and a prompt that would produce unreliable results at scale. I've noted these in order of severity below.

I want to be clear: these are the kinds of mistakes that come from working fast in prototype mode, and they're fixable. My goal in this review is to explain *why* each issue matters, not just tell you what's wrong.

---

## Critical Issues

### 1. Hardcoded API key — Line 6

```typescript
const client = new Anthropic({ apiKey: 'sk-ant-REDACTED' });
```

**Never commit API keys to source code.** Even with `REDACTED` in the value, the pattern of hardcoding credentials here will be repeated. This key has likely already rotated, but the next developer to "fix" this will hardcode theirs.

The fix is one line:

```typescript
const client = new Anthropic({ apiKey: process.env.LLM_API_KEY });
```

And add `LLM_API_KEY=` to a `.env.example` file so the setup process is documented. The rule: secrets come from the environment, never from source.

**Why this matters beyond the obvious:** Secrets committed to git are effectively public, even in private repos — they appear in git history, are copied into forks, and are scanned by credential-harvesting tools within minutes of a public push.

---

### 2. Using `claude-opus-4-6` for every request — Line 22

```typescript
model: 'claude-opus-4-6',
```

The PR description says "Using Opus because it gave better results in my testing." I understand — Opus is the best model. But it costs roughly 15× more than Haiku per token, and for structured JSON extraction from a standard maritime document, Haiku performs nearly identically.

On day one of production with 500 documents/day, that's the difference between ~$3/day and ~$45/day for the LLM line item alone. For a document extraction use case with a structured prompt, you should default to the smallest model that meets quality requirements and move up only when you have evidence that it doesn't.

**Teaching moment:** Model selection is a cost/quality tradeoff that should be explicit and revisited as you collect data. Make it configurable (`LLM_MODEL` env var) so it can be changed without a code deploy.

---

### 3. Global in-memory accumulator — Lines 55–57

```typescript
global.extractions = global.extractions || [];
global.extractions.push(result);
```

This is the most architecturally dangerous pattern here. A few things happen with this code:

- **Unbounded memory growth** — every extraction is appended and never removed. Upload 10,000 documents and the process runs out of memory.
- **Lost on restart** — process restarts (deploys, crashes) wipe the entire history. Every extraction is silently gone.
- **Type-unsafe** — `global.extractions` is `any`, so TypeScript gives you no help catching bugs.
- **No querying** — retrieving a specific extraction by ID requires scanning the entire array.

The fix is a database. SQLite is zero-infrastructure and would work here. Every extraction gets an `id`, is persisted across restarts, and can be queried by session. I know that feels like a bigger lift, but it's the right shape for this data.

---

## Significant Issues

### 4. No timeout on the LLM call — Lines 22–44

```typescript
const response = await client.messages.create({
  model: 'claude-opus-4-6',
  max_tokens: 4096,
  messages: [...],
});
```

If the Anthropic API is slow or unresponsive, this `await` hangs indefinitely. Express does not have a default request timeout, so the HTTP connection stays open, the caller gets no response, and the file handle stays open. Under load, this can exhaust the process's connection pool.

Set a timeout:

```typescript
const response = await client.messages.create({...}, { timeout: 30_000 });
```

Then catch `AbortError`/`TimeoutError` specifically and return a structured `503` response with `retryable: true`.

---

### 5. `JSON.parse(response.content[0].text)` without extracting from fences — Line 47

```typescript
const result = JSON.parse(response.content[0].text);
```

LLMs frequently return their JSON wrapped in markdown code fences:

```
```json
{ "documentType": "PEME" }
```
```

`JSON.parse` will throw on this. In production, about 20–30% of responses include the fence, depending on the model and prompt. This means roughly 1 in 4 extractions would fail with your current code.

Write a small utility that: (1) tries direct parse, (2) strips the fence and tries again, (3) finds the outermost `{` and `}` if that fails. And if all three fail, log the raw response and return a structured error rather than crashing.

---

### 6. Saving files to disk permanently without cleanup — Lines 16–18

```typescript
const savedPath = path.join('./uploads', file.originalname);
fs.copyFileSync(file.path, savedPath);
```

Two issues:

- **PII retention** — maritime documents contain personal data (photos, medical results, passport numbers). Saving them to disk without a retention policy violates the data minimisation principle under GDPR and equivalent regulations. A Manning Agent in the Philippines is subject to the Data Privacy Act; their vendors are liable.
- **Name collision** — if two users upload a file both named `PEME_Samoya.pdf`, the second overwrites the first silently. Use the file's content hash as the filename, or use UUIDs.

If you need to persist the raw file for audit purposes, use object storage (S3/GCS) with server-side encryption and a defined retention policy. If you don't need the raw file, delete it immediately after extracting the base64 data.

---

### 7. Vague extraction prompt — Line 33

```typescript
text: 'Extract all information from this maritime document and return as JSON.',
```

This prompt will produce inconsistent results across document types. "All information" is not a schema — the model will invent field names, vary the structure, sometimes add explanatory text around the JSON, and produce different confidence levels for the same document uploaded twice.

For a production document extraction system, the prompt needs: an explicit JSON schema for the output, a taxonomy of document types, specific fields to extract by type, and an instruction to return *only* the JSON object. We've defined this in the team's shared extraction prompt — use that.

---

## Minor Issues

### 8. `console.log` for errors — Line 60

```typescript
console.log('Error:', error);
```

Use `console.error` for errors. `console.log` goes to stdout; `console.error` goes to stderr. Log aggregation tools (Datadog, CloudWatch, Grafana) parse these separately. Errors buried in stdout logs are harder to alert on.

---

### 9. Overbroad catch — Lines 51–64

```typescript
} catch (error) {
  console.log('Error:', error);
  res.status(500).json({ error: 'Something went wrong' });
}
```

The catch block handles `JSON.parse` failures, LLM API errors, file system errors, and network timeouts identically. The caller gets `"Something went wrong"` for all of them, which gives them no information about whether to retry.

Handle error types explicitly:
- `JSON.parse` failure → 422, explain the extraction failed, include the extractionId
- LLM timeout → 503 with `Retry-After` header
- File read error → 400, the upload may be corrupt
- Everything else → 500

---

## What to Do Next

1. Move the API key to an environment variable immediately.
2. Add a database (SQLite is fine for now — the setup is 20 lines).
3. Robustify the JSON parsing (the utility is reusable).
4. Add a timeout to the LLM call.
5. Switch the model to Haiku and make it configurable.

Items 1 and 2 are blockers before this merges. Items 3–5 can be follow-up tickets if you're under time pressure, but they should be filed and assigned.

The skeleton is solid. Let's iterate from here.
