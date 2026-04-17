// ─── Document taxonomy ──────────────────────────────────────────────────────

export type DocumentType =
  | 'COC'
  | 'COP_BT'
  | 'COP_PSCRB'
  | 'COP_AFF'
  | 'COP_MEFA'
  | 'COP_MECA'
  | 'COP_SSO'
  | 'COP_SDSD'
  | 'ECDIS_GENERIC'
  | 'ECDIS_TYPE'
  | 'SIRB'
  | 'PASSPORT'
  | 'PEME'
  | 'DRUG_TEST'
  | 'YELLOW_FEVER'
  | 'ERM'
  | 'MARPOL'
  | 'SULPHUR_CAP'
  | 'BALLAST_WATER'
  | 'HATCH_COVER'
  | 'BRM_SSBT'
  | 'TRAIN_TRAINER'
  | 'HAZMAT'
  | 'FLAG_STATE'
  | 'OTHER';

export type DocumentCategory =
  | 'IDENTITY'
  | 'CERTIFICATION'
  | 'STCW_ENDORSEMENT'
  | 'MEDICAL'
  | 'TRAINING'
  | 'FLAG_STATE'
  | 'OTHER';

export type ApplicableRole = 'DECK' | 'ENGINE' | 'BOTH' | 'N/A';
export type Confidence = 'HIGH' | 'MEDIUM' | 'LOW';
export type FitnessResult = 'FIT' | 'UNFIT' | 'N/A';
export type DrugTestResult = 'NEGATIVE' | 'POSITIVE' | 'N/A';
export type FlagSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export type FieldImportance = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export type FieldStatus = 'OK' | 'EXPIRED' | 'WARNING' | 'MISSING' | 'N/A';
export type JobStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETE' | 'FAILED';
export type ExtractionStatus = 'COMPLETE' | 'FAILED' | 'PROCESSING';
export type OverallHealth = 'OK' | 'WARN' | 'CRITICAL';
export type OverallDecisionStatus = 'APPROVED' | 'CONDITIONAL' | 'REJECTED' | 'INCOMPLETE';

// ─── LLM output shapes ───────────────────────────────────────────────────────

export interface LLMDetection {
  documentType: DocumentType;
  documentName: string;
  category: DocumentCategory;
  applicableRole: ApplicableRole;
  isRequired: boolean;
  confidence: Confidence;
  detectionReason: string;
}

export interface LLMHolder {
  fullName: string | null;
  dateOfBirth: string | null;
  nationality: string | null;
  passportNumber: string | null;
  sirbNumber: string | null;
  rank: string | null;
  photo: 'PRESENT' | 'ABSENT';
}

export interface LLMField {
  key: string;
  label: string;
  value: string;
  importance: FieldImportance;
  status: FieldStatus;
}

export interface LLMValidity {
  dateOfIssue: string | null;
  dateOfExpiry: string | null;
  isExpired: boolean;
  daysUntilExpiry: number | null;
  revalidationRequired: boolean | null;
}

export interface LLMCompliance {
  issuingAuthority: string;
  regulationReference: string | null;
  imoModelCourse: string | null;
  recognizedAuthority: boolean;
  limitations: string | null;
}

export interface LLMMedicalData {
  fitnessResult: FitnessResult;
  drugTestResult: DrugTestResult;
  restrictions: string | null;
  specialNotes: string | null;
  expiryDate: string | null;
}

export interface LLMFlag {
  severity: FlagSeverity;
  message: string;
}

export interface LLMExtractionResult {
  detection: LLMDetection;
  holder: LLMHolder;
  fields: LLMField[];
  validity: LLMValidity;
  compliance: LLMCompliance;
  medicalData: LLMMedicalData;
  flags: LLMFlag[];
  summary: string;
}

// ─── Database row shapes ─────────────────────────────────────────────────────

export interface ExtractionRow {
  id: string;
  session_id: string;
  file_name: string;
  file_hash: string;
  document_type: string | null;
  document_name: string | null;
  applicable_role: string | null;
  category: string | null;
  confidence: string | null;
  detection_reason: string | null;
  holder_name: string | null;
  date_of_birth: string | null;
  nationality: string | null;
  sirb_number: string | null;
  passport_number: string | null;
  rank: string | null;
  photo_present: string | null;
  is_required: number;
  fields_json: string;
  validity_json: string;
  compliance_json: string;
  medical_data_json: string;
  flags_json: string;
  is_expired: number;
  summary: string | null;
  raw_llm_response: string | null;
  processing_time_ms: number | null;
  prompt_version: string | null;
  status: string;
  error_code: string | null;
  created_at: string;
}

export interface JobRow {
  id: string;
  session_id: string | null;
  extraction_id: string | null;
  status: string;
  error_code: string | null;
  error_message: string | null;
  queue_position: number | null;
  file_path: string | null;
  file_name: string | null;
  file_mime_type: string | null;
  file_hash: string | null;
  webhook_url: string | null;
  queued_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export interface SessionRow {
  id: string;
  created_at: string;
}

export interface ValidationRow {
  id: string;
  session_id: string;
  result_json: string;
  created_at: string;
}

// ─── API response shapes ─────────────────────────────────────────────────────

export interface ApiError {
  error: string;
  message: string;
  extractionId?: string;
  retryAfterMs?: number | null;
}

export interface ExtractionResponse {
  id: string;
  sessionId: string;
  fileName: string;
  documentType: string | null;
  documentName: string | null;
  applicableRole: string | null;
  category: string | null;
  confidence: string | null;
  holderName: string | null;
  dateOfBirth: string | null;
  sirbNumber: string | null;
  passportNumber: string | null;
  fields: LLMField[];
  validity: LLMValidity;
  compliance: LLMCompliance;
  medicalData: LLMMedicalData;
  flags: LLMFlag[];
  isExpired: boolean;
  processingTimeMs: number | null;
  promptVersion: string | null;
  summary: string | null;
  createdAt: string;
}

export interface AsyncJobResponse {
  jobId: string;
  sessionId: string;
  status: 'QUEUED';
  pollUrl: string;
  estimatedWaitMs: number;
}

export interface ValidationResult {
  holderProfile: {
    fullName: string | null;
    dateOfBirth: string | null;
    nationality: string | null;
    rank: string | null;
    sirbNumber: string | null;
    passportNumber: string | null;
    detectedRole: string;
    identityConsistent: boolean;
    inconsistencies: string[];
  };
  consistencyChecks: Array<{
    field: string;
    status: 'CONSISTENT' | 'INCONSISTENT' | 'INSUFFICIENT_DATA';
    details: string;
    affectedDocuments: string[];
  }>;
  missingDocuments: Array<{
    documentType: string;
    documentName: string;
    severity: FlagSeverity;
    reason: string;
  }>;
  expiringDocuments: Array<{
    documentType: string;
    documentName: string;
    expiryDate: string;
    daysUntilExpiry: number;
    severity: FlagSeverity;
  }>;
  medicalFlags: Array<{
    source: string;
    severity: FlagSeverity;
    finding: string;
  }>;
  overallStatus: 'APPROVED' | 'CONDITIONAL' | 'REJECTED';
  overallScore: number;
  summary: string;
  recommendations: string[];
  validatedAt: string;
}
