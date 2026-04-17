/**
 * Async job worker.
 *
 * Called by the queue for each job in QUEUED state.
 * Reads the file from disk, calls the LLM, stores the extraction,
 * updates the job record, delivers the webhook (if configured), then
 * cleans up the temp file.
 *
 * On any failure, a FAILED extraction record is still stored — nothing
 * uploaded by the user is ever silently lost.
 */
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db';
import { extractDocument, LlmParseError, LlmTimeoutError } from '../llm';
import { deliverWebhook } from '../utils/webhook';
import { config } from '../config';
import type { JobRow } from '../types';
import { rowToExtractionResponse } from '../routes/sessions';

export async function processJob(job: JobRow): Promise<void> {
  const db = getDb();

  if (!job.file_path || !job.file_name || !job.file_mime_type || !job.session_id) {
    throw new Error('Job is missing required payload fields');
  }

  let base64Data: string;
  try {
    const buffer = fs.readFileSync(job.file_path);
    base64Data = buffer.toString('base64');
  } catch (err) {
    throw new Error(`Cannot read temp file: ${(err as Error).message}`);
  }

  const startedAt = Date.now();
  const extractionId = uuidv4();

  try {
    const { result, raw } = await extractDocument(
      base64Data,
      job.file_mime_type,
      job.file_name,
    );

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
      extractionId, job.session_id, job.file_name, job.file_hash ?? '',
      det.documentType, det.documentName, det.applicableRole, det.category,
      det.confidence, det.detectionReason, det.isRequired ? 1 : 0,
      holder.fullName, holder.dateOfBirth, holder.nationality, holder.sirbNumber,
      holder.passportNumber, holder.rank, holder.photo,
      JSON.stringify(result.fields), JSON.stringify(result.validity), JSON.stringify(result.compliance),
      JSON.stringify(result.medicalData), JSON.stringify(result.flags),
      result.validity.isExpired ? 1 : 0, result.summary, raw,
      processingTimeMs, config.promptVersion,
    );

    db.prepare(`
      UPDATE jobs
      SET status = 'COMPLETE', extraction_id = ?, completed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
      WHERE id = ?
    `).run(extractionId, job.id);

    // Deliver webhook if the caller requested it
    if (job.webhook_url) {
      const extractionRow = db.prepare('SELECT * FROM extractions WHERE id = ?').get(extractionId);
      if (extractionRow) {
        void deliverWebhook(job.webhook_url, {
          event: 'extraction.complete',
          jobId: job.id,
          extraction: rowToExtractionResponse(extractionRow as Parameters<typeof rowToExtractionResponse>[0]),
        });
      }
    }
  } catch (err) {
    const processingTimeMs = Date.now() - startedAt;
    let errorCode = 'INTERNAL_ERROR';
    let errorMessage = (err as Error).message;
    let rawLlmResponse: string | null = null;

    if (err instanceof LlmParseError) {
      errorCode = 'LLM_JSON_PARSE_FAIL';
      rawLlmResponse = err.rawResponse;
    } else if (err instanceof LlmTimeoutError) {
      errorCode = 'LLM_TIMEOUT';
    }

    // Store the failed record — never silently discard
    db.prepare(`
      INSERT INTO extractions (
        id, session_id, file_name, file_hash,
        fields_json, validity_json, compliance_json,
        medical_data_json, flags_json,
        raw_llm_response, processing_time_ms,
        prompt_version, status, error_code
      ) VALUES (?, ?, ?, ?, '[]', '{}', '{}', '{}', '[]', ?, ?, ?, 'FAILED', ?)
    `).run(
      extractionId, job.session_id, job.file_name, job.file_hash ?? '',
      rawLlmResponse, processingTimeMs, config.promptVersion, errorCode,
    );

    db.prepare(`
      UPDATE jobs
      SET status = 'FAILED', extraction_id = ?,
          error_code = ?, error_message = ?,
          completed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
      WHERE id = ?
    `).run(extractionId, errorCode, errorMessage, job.id);

    // Deliver failure webhook
    if (job.webhook_url) {
      void deliverWebhook(job.webhook_url, {
        event: 'extraction.failed',
        jobId: job.id,
        errorCode,
        errorMessage,
        extractionId,
        retryable: errorCode === 'LLM_TIMEOUT' || errorCode === 'LLM_JSON_PARSE_FAIL',
      });
    }
  } finally {
    // Clean up temp file regardless of outcome
    try {
      if (job.file_path && fs.existsSync(job.file_path)) {
        fs.unlinkSync(job.file_path);
      }
    } catch {
      // Non-fatal — temp file cleanup failure should not affect the job result
    }
  }
}

export { rowToExtractionResponse };
