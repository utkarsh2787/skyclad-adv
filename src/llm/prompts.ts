/**
 * All LLM prompts live here so they can be versioned together and referenced
 * from multiple providers without duplication.
 *
 * The extraction prompt is specified by the assignment and must not be modified.
 * The validation prompt is our own design.
 */

export const EXTRACTION_PROMPT = `You are an expert maritime document analyst with deep knowledge of STCW, MARINA, IMO, and international seafarer certification standards.

A document has been provided. Perform the following in a single pass:
1. IDENTIFY the document type from the taxonomy below
2. DETERMINE if this belongs to a DECK officer, ENGINE officer, BOTH, or is role-agnostic (N/A)
3. EXTRACT all fields that are meaningful for this specific document type
4. FLAG any compliance issues, anomalies, or concerns

Document type taxonomy (use these exact codes):
COC | COP_BT | COP_PSCRB | COP_AFF | COP_MEFA | COP_MECA | COP_SSO | COP_SDSD |
ECDIS_GENERIC | ECDIS_TYPE | SIRB | PASSPORT | PEME | DRUG_TEST | YELLOW_FEVER |
ERM | MARPOL | SULPHUR_CAP | BALLAST_WATER | HATCH_COVER | BRM_SSBT |
TRAIN_TRAINER | HAZMAT | FLAG_STATE | OTHER

Return ONLY a valid JSON object. No markdown. No code fences. No preamble.

{
  "detection": {
    "documentType": "SHORT_CODE",
    "documentName": "Full human-readable document name",
    "category": "IDENTITY | CERTIFICATION | STCW_ENDORSEMENT | MEDICAL | TRAINING | FLAG_STATE | OTHER",
    "applicableRole": "DECK | ENGINE | BOTH | N/A",
    "isRequired": true,
    "confidence": "HIGH | MEDIUM | LOW",
    "detectionReason": "One sentence explaining how you identified this document"
  },
  "holder": {
    "fullName": "string or null",
    "dateOfBirth": "DD/MM/YYYY or null",
    "nationality": "string or null",
    "passportNumber": "string or null",
    "sirbNumber": "string or null",
    "rank": "string or null",
    "photo": "PRESENT | ABSENT"
  },
  "fields": [
    {
      "key": "snake_case_key",
      "label": "Human-readable label",
      "value": "extracted value as string",
      "importance": "CRITICAL | HIGH | MEDIUM | LOW",
      "status": "OK | EXPIRED | WARNING | MISSING | N/A"
    }
  ],
  "validity": {
    "dateOfIssue": "string or null",
    "dateOfExpiry": "string | 'No Expiry' | 'Lifetime' | null",
    "isExpired": false,
    "daysUntilExpiry": null,
    "revalidationRequired": null
  },
  "compliance": {
    "issuingAuthority": "string",
    "regulationReference": "e.g. STCW Reg VI/1 or null",
    "imoModelCourse": "e.g. IMO 1.22 or null",
    "recognizedAuthority": true,
    "limitations": "string or null"
  },
  "medicalData": {
    "fitnessResult": "FIT | UNFIT | N/A",
    "drugTestResult": "NEGATIVE | POSITIVE | N/A",
    "restrictions": "string or null",
    "specialNotes": "string or null",
    "expiryDate": "string or null"
  },
  "flags": [
    {
      "severity": "CRITICAL | HIGH | MEDIUM | LOW",
      "message": "Description of issue or concern"
    }
  ],
  "summary": "Two-sentence plain English summary of what this document confirms about the holder."
}`;

/**
 * Focused retry prompt used when the first extraction returns LOW confidence.
 * We inject the file name and MIME type as extra hints.
 */
export function buildFocusedExtractionPrompt(
  fileName: string,
  mimeType: string,
): string {
  return `${EXTRACTION_PROMPT}

Additional context for this document:
- File name: ${fileName}
- MIME type: ${mimeType}

The previous attempt returned LOW confidence. Re-examine the document more carefully.
Pay particular attention to any visible text, stamps, seals, logos, or watermarks.`;
}

/**
 * Repair prompt: sent when JSON extraction fails entirely.
 * We paste the raw LLM output and ask it to return clean JSON.
 */
export function buildRepairPrompt(rawResponse: string): string {
  return `The following text was supposed to be a valid JSON object conforming to our maritime document extraction schema, but it failed to parse.

Extract and return ONLY the valid JSON object. No markdown. No code fences. No explanation.

If the text contains partial or malformed JSON, repair it while preserving all field values.
If the content cannot be salvaged, return a minimal valid object with confidence: "LOW" and an appropriate detectionReason.

Raw text to repair:
---
${rawResponse.slice(0, 8000)}
---`;
}

/**
 * Cross-document compliance validation prompt.
 *
 * Design goals:
 *   1. Structured output so it can be stored and served directly
 *   2. Explicit rubrics for each check (no vague "check if valid")
 *   3. Enum-constrained fields to prevent hallucination drift
 *   4. Self-contained — the model does not need external knowledge beyond what's provided
 */
export function buildValidationPrompt(documentsJson: string): string {
  return `You are a maritime compliance analyst reviewing a seafarer's complete document portfolio for a Manning Agent making a hire/no-hire decision.

You have been provided with structured extraction records from all documents in this session.
Today's date for expiry calculations: ${new Date().toISOString().split('T')[0]}

DOCUMENTS:
${documentsJson}

Perform the following analysis precisely:

1. HOLDER PROFILE
   - Identify the seafarer from the document data (name, DOB, nationality, rank, IDs).
   - Flag any inconsistencies across documents (name variants, DOB mismatches, conflicting SIRB numbers).
   - Determine the detected role: DECK if COC/ECDIS documents are present, ENGINE if engineering endorsements dominate, UNKNOWN if unclear.

2. CONSISTENCY CHECKS
   For each of these fields: holderName, dateOfBirth, sirbNumber, rank — check whether all documents that contain the field agree on its value.
   Status options: CONSISTENT (all agree), INCONSISTENT (contradiction found), INSUFFICIENT_DATA (only one document has this field).

3. MISSING DOCUMENTS
   Based on the detected role, identify required documents that are absent from the portfolio.
   Required for DECK: COC, SIRB, PASSPORT, PEME, DRUG_TEST, COP_BT, COP_PSCRB, COP_AFF, COP_MEFA, ECDIS_GENERIC (or ECDIS_TYPE)
   Required for ENGINE: COC, SIRB, PASSPORT, PEME, DRUG_TEST, COP_BT, COP_PSCRB, COP_AFF, COP_MEFA
   Required for ALL: SIRB, PASSPORT, PEME
   Only flag as CRITICAL if the document is required for the detected role and absent entirely.

4. EXPIRING DOCUMENTS
   List documents expiring within 90 days (use daysUntilExpiry from the extraction data).
   Severity: CRITICAL if < 14 days, HIGH if 14–30 days, MEDIUM if 31–90 days.

5. MEDICAL FLAGS
   Analyze all medical data from PEME, DRUG_TEST, YELLOW_FEVER records.
   Flag: UNFIT fitness result (CRITICAL), POSITIVE drug test (CRITICAL), restrictions present (HIGH), expired medical (HIGH).

6. OVERALL ASSESSMENT
   APPROVED: All required documents present, valid, consistent, no CRITICAL flags, no expired required certs.
   CONDITIONAL: Any MEDIUM or HIGH flags, or documents expiring within 90 days, but no CRITICAL issues.
   REJECTED: Any CRITICAL flag, expired required certificate, UNFIT medical, POSITIVE drug test, or identity inconsistency.

7. OVERALL SCORE (0–100)
   Start at 100. Deduct: 25 per CRITICAL flag, 10 per HIGH flag, 5 per MEDIUM flag, 3 per missing optional doc, 5 per expiring doc.
   Floor at 0.

Return ONLY a valid JSON object. No markdown. No code fences. No preamble.

{
  "holderProfile": {
    "fullName": "string or null",
    "dateOfBirth": "DD/MM/YYYY or null",
    "nationality": "string or null",
    "rank": "string or null",
    "sirbNumber": "string or null",
    "passportNumber": "string or null",
    "detectedRole": "DECK | ENGINE | UNKNOWN",
    "identityConsistent": true,
    "inconsistencies": []
  },
  "consistencyChecks": [
    {
      "field": "holderName",
      "status": "CONSISTENT | INCONSISTENT | INSUFFICIENT_DATA",
      "details": "string",
      "affectedDocuments": ["COC", "SIRB"]
    }
  ],
  "missingDocuments": [
    {
      "documentType": "SHORT_CODE",
      "documentName": "Human-readable name",
      "severity": "CRITICAL | HIGH | MEDIUM | LOW",
      "reason": "Why this is required for the detected role"
    }
  ],
  "expiringDocuments": [
    {
      "documentType": "SHORT_CODE",
      "documentName": "string",
      "expiryDate": "DD/MM/YYYY",
      "daysUntilExpiry": 45,
      "severity": "CRITICAL | HIGH | MEDIUM"
    }
  ],
  "medicalFlags": [
    {
      "source": "PEME | DRUG_TEST | YELLOW_FEVER",
      "severity": "CRITICAL | HIGH | MEDIUM | LOW",
      "finding": "string"
    }
  ],
  "overallStatus": "APPROVED | CONDITIONAL | REJECTED",
  "overallScore": 74,
  "summary": "Two to three sentence assessment of the seafarer's document portfolio and readiness for deployment.",
  "recommendations": [
    "Specific, actionable recommendation"
  ],
  "validatedAt": "${new Date().toISOString()}"
}`;
}
