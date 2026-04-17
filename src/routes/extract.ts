import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';
import { getDb } from '../db';
import { extractDocument, LlmParseError, LlmTimeoutError } from '../llm';
import { upload } from '../middleware/upload';
import { rateLimitExtract } from '../middleware/rateLimiter';
import { hashFile } from '../utils/hash';
import { queue } from '../queue';
import { rowToExtractionResponse, ensureSession } from './sessions';
import { config } from '../config';
import type { ExtractionRow } from '../types';

export const extractRouter = Router();

extractRouter.post(
  '/',
  rateLimitExtract,
  upload.single('document'),
  async (req, res) => {
    const file = req.file;

    // Multer rejects unsupported types and oversized files before we get here,
    // but we still need the explicit 400 for missing files.
    if (!file) {
      res.status(400).json({ error: 'UNSUPPORTED_FORMAT', message: 'No file uploaded' });
      return;
    }

    const mode = (req.query.mode as string) ?? 'sync';
    const requestedSessionId = (req.body.sessionId as string) || null;
    const webhookUrl = (req.body.webhookUrl as string) || null;

    let sessionId: string;
    try {
      sessionId = ensureSession(requestedSessionId);
    } catch {
      // requestedSessionId was provided but doesn't exist
      if (requestedSessionId) {
        try { fs.unlinkSync(file.path); } catch { /* ignore */ }
        res.status(404).json({ error: 'SESSION_NOT_FOUND', message: 'Provided sessionId does not exist' });
        return;
      }
      sessionId = uuidv4();
    }

    const db = getDb();

    // Compute file hash for deduplication
    let fileHash: string;
    try {
      fileHash = hashFile(file.path);
    } catch {
      try { fs.unlinkSync(file.path); } catch { /* ignore */ }
      res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Could not hash uploaded file' });
      return;
    }

    // Deduplication: same file hash + same session → return existing result
    const existing = db
      .prepare(`SELECT * FROM extractions WHERE file_hash = ? AND session_id = ? AND status = 'COMPLETE' LIMIT 1`)
      .get(fileHash, sessionId) as ExtractionRow | undefined;

    if (existing) {
      try { fs.unlinkSync(file.path); } catch { /* ignore */ }
      res.setHeader('X-Deduplicated', 'true');
      res.status(200).json(rowToExtractionResponse(existing));
      return;
    }

    // ─── Async mode ─────────────────────────────────────────────────────────
    if (mode === 'async') {
      const jobId = uuidv4();

      // Count pending jobs for queue position estimate
      const { cnt: queueDepth } = db
        .prepare(`SELECT COUNT(*) as cnt FROM jobs WHERE status IN ('QUEUED','PROCESSING')`)
        .get() as { cnt: number };

      db.prepare(`
        INSERT INTO jobs (id, session_id, status, file_path, file_name, file_mime_type, file_hash, webhook_url)
        VALUES (?, ?, 'QUEUED', ?, ?, ?, ?, ?)
      `).run(jobId, sessionId, file.path, file.originalname, file.mimetype, fileHash, webhookUrl);

      queue.notify();

      res.status(202).json({
        jobId,
        sessionId,
        status: 'QUEUED',
        pollUrl: `/api/jobs/${jobId}`,
        estimatedWaitMs: (queueDepth + 1) * 6000,
      });
      return;
    }

    // ─── Sync mode ───────────────────────────────────────────────────────────
    const startedAt = Date.now();
    let base64Data: string;

    try {
      const buffer = fs.readFileSync(file.path);
      base64Data = buffer.toString('base64');
    } catch {
      try { fs.unlinkSync(file.path); } catch { /* ignore */ }
      res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Failed to read uploaded file' });
      return;
    }

    const extractionId = uuidv4();

    try {
      const { result, raw } = await extractDocument(base64Data, file.mimetype, file.originalname);
      const processingTimeMs = Date.now() - startedAt;
      const det = result.detection;
      const holder = result.holder;

      db.prepare(`
        INSERT INTO extractions (
          id, session_id, file_name, file_hash,
          document_type, document_name, applicable_role, category,
          confidence, detection_reason, is_required,
          holder_name, date_of_birth, nationality, sirb_number,
          passport_number, rank, photo_present,
          fields_json, validity_json, compliance_json,
          medical_data_json, flags_json,
          is_expired, summary, raw_llm_response,
          processing_time_ms, prompt_version, status
        ) VALUES (
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?,
          ?, ?,
          ?, ?, ?,
          ?, ?, 'COMPLETE'
        )
      `).run(
        extractionId, sessionId, file.originalname, fileHash,
        det.documentType, det.documentName, det.applicableRole, det.category,
        det.confidence, det.detectionReason, det.isRequired ? 1 : 0,
        holder.fullName, holder.dateOfBirth, holder.nationality, holder.sirbNumber,
        holder.passportNumber, holder.rank, holder.photo,
        JSON.stringify(result.fields), JSON.stringify(result.validity), JSON.stringify(result.compliance),
        JSON.stringify(result.medicalData), JSON.stringify(result.flags),
        result.validity.isExpired ? 1 : 0, result.summary, raw,
        processingTimeMs, config.promptVersion,
      );

      const row = db.prepare('SELECT * FROM extractions WHERE id = ?').get(extractionId) as ExtractionRow;
      res.status(200).json(rowToExtractionResponse(row));
    } catch (err) {
      const processingTimeMs = Date.now() - startedAt;
      let errorCode = 'INTERNAL_ERROR';
      let rawLlmResponse: string | null = null;

      const errName = (err as Error).name;
      if (err instanceof LlmParseError || errName === 'LlmParseError') {
        errorCode = 'LLM_JSON_PARSE_FAIL';
        rawLlmResponse = (err as LlmParseError).rawResponse ?? null;
      } else if (err instanceof LlmTimeoutError || errName === 'LlmTimeoutError') {
        errorCode = 'LLM_TIMEOUT';
      }

      // Store failed record — never discard
      db.prepare(`
        INSERT INTO extractions (
          id, session_id, file_name, file_hash,
          fields_json, validity_json, compliance_json,
          medical_data_json, flags_json,
          raw_llm_response, processing_time_ms,
          prompt_version, status, error_code
        ) VALUES (?, ?, ?, ?, '[]', '{}', '{}', '{}', '[]', ?, ?, ?, 'FAILED', ?)
      `).run(
        extractionId, sessionId, file.originalname, fileHash,
        rawLlmResponse, processingTimeMs, config.promptVersion, errorCode,
      );

      const statusCode = errorCode === 'LLM_JSON_PARSE_FAIL' ? 422 : 500;
      res.status(statusCode).json({
        error: errorCode,
        message: errorCode === 'LLM_JSON_PARSE_FAIL'
          ? 'Document extraction failed after retry. The raw response has been stored for review.'
          : 'Unexpected error during extraction.',
        extractionId,
        retryAfterMs: null,
      });
    } finally {
      // Clean up temp file
      try { fs.unlinkSync(file.path); } catch { /* ignore */ }
    }
  },
);

// Error handler for Multer-specific errors (file size, mime type)
extractRouter.use(
  (err: Error & { code?: string }, req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) => {
    if (err.name === 'MulterError' || err.code === 'UNSUPPORTED_FORMAT') {
      if (err.message === 'File too large' || (err as { code?: string }).code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'FILE_TOO_LARGE', message: 'File exceeds the 10MB limit' });
        return;
      }
      res.status(400).json({ error: 'UNSUPPORTED_FORMAT', message: 'File type not accepted. Allowed: image/jpeg, image/png, application/pdf' });
      return;
    }
    next(err);
  },
);
