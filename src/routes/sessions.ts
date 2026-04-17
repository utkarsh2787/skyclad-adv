import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db';
import { validateDocuments, LlmParseError, LlmTimeoutError } from '../llm';
import type {
  ExtractionRow,
  ExtractionResponse,
  ValidationResult,
  OverallHealth,
  OverallDecisionStatus,
} from '../types';

export const sessionsRouter = Router();

// ─── Helpers ─────────────────────────────────────────────────────────────────

export function rowToExtractionResponse(row: ExtractionRow): ExtractionResponse {
  return {
    id: row.id,
    sessionId: row.session_id,
    fileName: row.file_name,
    documentType: row.document_type,
    documentName: row.document_name,
    applicableRole: row.applicable_role,
    category: row.category,
    confidence: row.confidence,
    holderName: row.holder_name,
    dateOfBirth: row.date_of_birth,
    sirbNumber: row.sirb_number,
    passportNumber: row.passport_number,
    fields: JSON.parse(row.fields_json || '[]'),
    validity: JSON.parse(row.validity_json || '{}'),
    compliance: JSON.parse(row.compliance_json || '{}'),
    medicalData: JSON.parse(row.medical_data_json || '{}'),
    flags: JSON.parse(row.flags_json || '[]'),
    isExpired: row.is_expired === 1,
    processingTimeMs: row.processing_time_ms,
    promptVersion: row.prompt_version,
    summary: row.summary,
    createdAt: row.created_at,
  };
}

function deriveSessionHealth(rows: ExtractionRow[]): OverallHealth {
  const flags = rows.flatMap((r) => JSON.parse(r.flags_json || '[]') as Array<{ severity: string; message: string }>);
  const hasCritical = flags.some((f) => f.severity === 'CRITICAL') || rows.some((r) => r.is_expired === 1);
  if (hasCritical) return 'CRITICAL';

  const hasWarn =
    flags.some((f) => f.severity === 'HIGH' || f.severity === 'MEDIUM') ||
    rows.some((r) => {
      const validity = JSON.parse(r.validity_json || '{}') as { daysUntilExpiry?: number | null };
      return typeof validity.daysUntilExpiry === 'number' && validity.daysUntilExpiry <= 90;
    });

  return hasWarn ? 'WARN' : 'OK';
}

/** Ensure a session exists, creating it if the sessionId is null. */
export function ensureSession(sessionId: string | null | undefined): string {
  const db = getDb();
  const id = sessionId || uuidv4();

  const existing = db.prepare('SELECT id FROM sessions WHERE id = ?').get(id);
  if (!existing) {
    db.prepare('INSERT INTO sessions (id) VALUES (?)').run(id);
  }

  return id;
}

// ─── GET /api/sessions/:sessionId ────────────────────────────────────────────

sessionsRouter.get('/:sessionId', (req, res) => {
  const db = getDb();
  const { sessionId } = req.params;

  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
  if (!session) {
    res.status(404).json({ error: 'SESSION_NOT_FOUND', message: 'Session not found' });
    return;
  }

  const rows = db
    .prepare('SELECT * FROM extractions WHERE session_id = ? ORDER BY created_at ASC')
    .all(sessionId) as ExtractionRow[];

  const pendingJobs = db
    .prepare(`SELECT id, status FROM jobs WHERE session_id = ? AND status IN ('QUEUED','PROCESSING')`)
    .all(sessionId) as Array<{ id: string; status: string }>;

  const detectedRole = rows.find((r) => r.applicable_role && r.applicable_role !== 'N/A')?.applicable_role ?? null;
  const overallHealth = deriveSessionHealth(rows);

  res.json({
    sessionId,
    documentCount: rows.length,
    detectedRole,
    overallHealth,
    documents: rows.map((r) => ({
      id: r.id,
      fileName: r.file_name,
      documentType: r.document_type,
      applicableRole: r.applicable_role,
      holderName: r.holder_name,
      confidence: r.confidence,
      isExpired: r.is_expired === 1,
      flagCount: (JSON.parse(r.flags_json || '[]') as unknown[]).length,
      criticalFlagCount: (JSON.parse(r.flags_json || '[]') as Array<{ severity: string }>).filter(
        (f) => f.severity === 'CRITICAL',
      ).length,
      status: r.status,
      createdAt: r.created_at,
    })),
    pendingJobs,
  });
});

// ─── POST /api/sessions/:sessionId/validate ───────────────────────────────────

sessionsRouter.post('/:sessionId/validate', async (req, res) => {
  const db = getDb();
  const { sessionId } = req.params;

  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
  if (!session) {
    res.status(404).json({ error: 'SESSION_NOT_FOUND', message: 'Session not found' });
    return;
  }

  const rows = db
    .prepare(`SELECT * FROM extractions WHERE session_id = ? AND status = 'COMPLETE' ORDER BY created_at ASC`)
    .all(sessionId) as ExtractionRow[];

  if (rows.length < 2) {
    res.status(400).json({
      error: 'INSUFFICIENT_DOCUMENTS',
      message: 'At least 2 successfully extracted documents are required for validation.',
    });
    return;
  }

  // Build a clean summary of each extraction for the LLM prompt
  const summaries = rows.map((r) => ({
    documentType: r.document_type,
    documentName: r.document_name,
    applicableRole: r.applicable_role,
    holderName: r.holder_name,
    dateOfBirth: r.date_of_birth,
    nationality: r.nationality,
    sirbNumber: r.sirb_number,
    passportNumber: r.passport_number,
    rank: r.rank,
    confidence: r.confidence,
    isExpired: r.is_expired === 1,
    validity: JSON.parse(r.validity_json || '{}'),
    medicalData: JSON.parse(r.medical_data_json || '{}'),
    flags: JSON.parse(r.flags_json || '[]'),
    summary: r.summary,
  }));

  try {
    const { result } = await validateDocuments(summaries);

    const validationId = uuidv4();
    db.prepare(`
      INSERT INTO validations (id, session_id, result_json)
      VALUES (?, ?, ?)
    `).run(validationId, sessionId, JSON.stringify(result));

    res.json({ sessionId, ...result });
  } catch (err) {
    if (err instanceof LlmParseError) {
      res.status(422).json({
        error: 'LLM_JSON_PARSE_FAIL',
        message: 'Validation response could not be parsed.',
        retryAfterMs: null,
      });
      return;
    }
    if (err instanceof LlmTimeoutError) {
      res.status(503).json({
        error: 'LLM_TIMEOUT',
        message: 'LLM request timed out. Please retry.',
        retryAfterMs: 5000,
      });
      return;
    }
    console.error('[validate] unexpected error:', err);
    res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Unexpected server error' });
  }
});

// ─── GET /api/sessions/:sessionId/report ──────────────────────────────────────

sessionsRouter.get('/:sessionId/report', (req, res) => {
  const db = getDb();
  const { sessionId } = req.params;

  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
  if (!session) {
    res.status(404).json({ error: 'SESSION_NOT_FOUND', message: 'Session not found' });
    return;
  }

  const rows = db
    .prepare('SELECT * FROM extractions WHERE session_id = ? ORDER BY created_at ASC')
    .all(sessionId) as ExtractionRow[];

  const latestValidation = db
    .prepare(`SELECT * FROM validations WHERE session_id = ? ORDER BY created_at DESC LIMIT 1`)
    .get(sessionId) as { result_json: string; created_at: string } | undefined;

  const validation: ValidationResult | null = latestValidation
    ? JSON.parse(latestValidation.result_json)
    : null;

  const pendingJobCount = (
    db
      .prepare(`SELECT COUNT(*) as cnt FROM jobs WHERE session_id = ? AND status IN ('QUEUED','PROCESSING')`)
      .get(sessionId) as { cnt: number }
  ).cnt;

  // Derive seafarer profile from extraction rows (no LLM call)
  const completeRows = rows.filter((r) => r.status === 'COMPLETE');
  const firstHolder = completeRows[0];

  const seafarer = {
    fullName: validation?.holderProfile?.fullName ?? firstHolder?.holder_name ?? null,
    dateOfBirth: validation?.holderProfile?.dateOfBirth ?? firstHolder?.date_of_birth ?? null,
    nationality: validation?.holderProfile?.nationality ?? completeRows.find((r) => r.nationality)?.nationality ?? null,
    rank: validation?.holderProfile?.rank ?? completeRows.find((r) => r.rank)?.rank ?? null,
    sirbNumber: validation?.holderProfile?.sirbNumber ?? completeRows.find((r) => r.sirb_number)?.sirb_number ?? null,
    passportNumber: validation?.holderProfile?.passportNumber ?? completeRows.find((r) => r.passport_number)?.passport_number ?? null,
    detectedRole: validation?.holderProfile?.detectedRole ?? completeRows.find((r) => r.applicable_role && r.applicable_role !== 'N/A')?.applicable_role ?? 'UNKNOWN',
    photoOnFile: completeRows.some((r) => r.photo_present === 'PRESENT'),
  };

  // Build document list with status
  const documents = rows.map((r) => {
    const validity = JSON.parse(r.validity_json || '{}') as { daysUntilExpiry?: number | null; dateOfExpiry?: string | null };
    const flags = JSON.parse(r.flags_json || '[]') as Array<{ severity: string; message: string }>;
    const daysUntilExpiry = validity.daysUntilExpiry ?? null;

    let docStatus: 'OK' | 'EXPIRING_SOON' | 'EXPIRED' | 'REQUIRES_REVALIDATION' | 'FAILED';
    if (r.status === 'FAILED') {
      docStatus = 'FAILED';
    } else if (r.is_expired === 1) {
      docStatus = 'EXPIRED';
    } else if (typeof daysUntilExpiry === 'number' && daysUntilExpiry <= 90) {
      docStatus = 'EXPIRING_SOON';
    } else {
      docStatus = 'OK';
    }

    return {
      id: r.id,
      fileName: r.file_name,
      documentType: r.document_type,
      documentName: r.document_name,
      category: r.category,
      confidence: r.confidence,
      holderName: r.holder_name,
      isExpired: r.is_expired === 1,
      expiryDate: validity.dateOfExpiry ?? null,
      daysUntilExpiry,
      isRequired: r.is_required === 1,
      docStatus,
      flags,
      criticalFlagCount: flags.filter((f) => f.severity === 'CRITICAL').length,
      extractionStatus: r.status,
    };
  });

  // Aggregate alerts from all documents + validation
  const alerts: Array<{
    severity: string;
    category: string;
    message: string;
    affectedDocument: string | null;
  }> = [];

  for (const doc of documents) {
    if (doc.isExpired) {
      alerts.push({
        severity: 'CRITICAL',
        category: 'EXPIRY',
        message: `${doc.documentName ?? doc.documentType} is expired`,
        affectedDocument: doc.documentType,
      });
    } else if (doc.docStatus === 'EXPIRING_SOON' && doc.daysUntilExpiry !== null) {
      const sev = doc.daysUntilExpiry <= 14 ? 'CRITICAL' : doc.daysUntilExpiry <= 30 ? 'HIGH' : 'MEDIUM';
      alerts.push({
        severity: sev,
        category: 'EXPIRY',
        message: `${doc.documentName ?? doc.documentType} expires in ${doc.daysUntilExpiry} days`,
        affectedDocument: doc.documentType,
      });
    }
    for (const flag of doc.flags) {
      alerts.push({
        severity: flag.severity,
        category: 'COMPLIANCE',
        message: flag.message,
        affectedDocument: doc.documentType,
      });
    }
  }

  if (validation) {
    for (const missing of validation.missingDocuments ?? []) {
      alerts.push({
        severity: missing.severity,
        category: 'MISSING',
        message: `Missing: ${missing.documentName} — ${missing.reason}`,
        affectedDocument: missing.documentType,
      });
    }
    for (const medical of validation.medicalFlags ?? []) {
      alerts.push({
        severity: medical.severity,
        category: 'MEDICAL',
        message: `[${medical.source}] ${medical.finding}`,
        affectedDocument: medical.source,
      });
    }
    for (const check of validation.consistencyChecks ?? []) {
      if (check.status === 'INCONSISTENT') {
        alerts.push({
          severity: 'HIGH',
          category: 'INCONSISTENCY',
          message: `Identity inconsistency: ${check.field} — ${check.details}`,
          affectedDocument: null,
        });
      }
    }
  }

  // Sort alerts: CRITICAL first, then HIGH, MEDIUM, LOW
  const severityOrder: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
  alerts.sort((a, b) => (severityOrder[a.severity] ?? 4) - (severityOrder[b.severity] ?? 4));

  // Medical summary (computed from extraction records, not validation)
  const medicalRow = completeRows.find((r) => r.document_type === 'PEME' || r.document_type === 'DRUG_TEST');
  const medicalData = medicalRow ? JSON.parse(medicalRow.medical_data_json || '{}') : {};
  const drugRow = completeRows.find((r) => r.document_type === 'DRUG_TEST');
  const drugData = drugRow ? JSON.parse(drugRow.medical_data_json || '{}') : {};

  const overallDecision: {
    status: OverallDecisionStatus;
    score: number | null;
    summary: string;
    decidedAt: string | null;
  } = validation
    ? {
        status: validation.overallStatus,
        score: validation.overallScore,
        summary: validation.summary,
        decidedAt: latestValidation?.created_at ?? null,
      }
    : {
        status: pendingJobCount > 0 ? 'INCOMPLETE' : 'INCOMPLETE',
        score: null,
        summary: 'Run POST /validate to generate a compliance assessment.',
        decidedAt: null,
      };

  res.json({
    sessionId,
    generatedAt: new Date().toISOString(),
    seafarer,
    overallDecision,
    documentCount: rows.length,
    documents,
    compliance: {
      missingDocuments: validation?.missingDocuments ?? [],
      inconsistencies: (validation?.consistencyChecks ?? [])
        .filter((c) => c.status === 'INCONSISTENT')
        .map((c) => c.details),
      medicalStatus: {
        fitnessResult: medicalData.fitnessResult ?? 'UNKNOWN',
        drugTestResult: drugData.drugTestResult ?? medicalData.drugTestResult ?? 'UNKNOWN',
        restrictions: medicalData.restrictions ?? null,
        specialNotes: medicalData.specialNotes ?? null,
        medicalExpiryDate: medicalData.expiryDate ?? null,
        medicalIsExpired: medicalRow ? medicalRow.is_expired === 1 : false,
      },
    },
    alerts,
    recommendations: validation?.recommendations ?? [],
    pendingJobs: pendingJobCount,
    lastUpdated: rows[rows.length - 1]?.created_at ?? (session as { created_at: string }).created_at,
  });
});

// ─── GET /api/sessions/:sessionId/expiring?withinDays=90 (bonus) ─────────────

sessionsRouter.get('/:sessionId/expiring', (req, res) => {
  const db = getDb();
  const { sessionId } = req.params;
  const withinDays = parseInt(String(req.query.withinDays ?? '90'), 10);

  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
  if (!session) {
    res.status(404).json({ error: 'SESSION_NOT_FOUND', message: 'Session not found' });
    return;
  }

  // This query does the expiry check in SQL — not an in-memory filter.
  // We store daysUntilExpiry in the validity_json blob; to query it efficiently
  // we use SQLite's json_extract(). This is why we store it as a named field
  // rather than a flat boolean: it enables range queries.
  const rows = db.prepare(`
    SELECT *,
      CAST(json_extract(validity_json, '$.daysUntilExpiry') AS INTEGER) AS days_until_expiry
    FROM extractions
    WHERE session_id = ?
      AND status = 'COMPLETE'
      AND is_expired = 0
      AND json_extract(validity_json, '$.daysUntilExpiry') IS NOT NULL
      AND CAST(json_extract(validity_json, '$.daysUntilExpiry') AS INTEGER) <= ?
    ORDER BY CAST(json_extract(validity_json, '$.daysUntilExpiry') AS INTEGER) ASC
  `).all(sessionId, withinDays) as (ExtractionRow & { days_until_expiry: number })[];

  res.json({
    sessionId,
    withinDays,
    count: rows.length,
    documents: rows.map((r) => ({
      id: r.id,
      fileName: r.file_name,
      documentType: r.document_type,
      documentName: r.document_name,
      daysUntilExpiry: r.days_until_expiry,
      expiryDate: (JSON.parse(r.validity_json || '{}') as { dateOfExpiry?: string }).dateOfExpiry ?? null,
      severity:
        r.days_until_expiry <= 14 ? 'CRITICAL' : r.days_until_expiry <= 30 ? 'HIGH' : 'MEDIUM',
    })),
  });
});
