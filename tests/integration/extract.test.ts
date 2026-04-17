/**
 * Integration tests for POST /api/extract and supporting endpoints.
 *
 * LLM calls are mocked; the database uses a real SQLite file in /tmp to avoid
 * in-memory singleton conflicts with the jest worker. Temp files are cleaned
 * up in afterAll.
 */
import path from 'path';
import fs from 'fs';
import os from 'os';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const request = require('supertest');

// ─── Module mocking ───────────────────────────────────────────────────────────

jest.mock('../../src/llm', () => {
  class LlmParseError extends Error {
    rawResponse: string;
    constructor(message: string, rawResponse: string) {
      super(message);
      this.name = 'LlmParseError';
      this.rawResponse = rawResponse;
    }
  }

  class LlmTimeoutError extends Error {
    constructor() {
      super('LLM request timed out');
      this.name = 'LlmTimeoutError';
    }
  }

  return {
    extractDocument: jest.fn(),
    validateDocuments: jest.fn(),
    checkLlmHealth: jest.fn().mockResolvedValue(true),
    LlmParseError,
    LlmTimeoutError,
  };
});

// ─── Test helpers ─────────────────────────────────────────────────────────────

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smde-test-'));
const dbPath = path.join(tmpDir, 'test.db');
const uploadsDir = path.join(tmpDir, 'uploads');

// Override env before importing DB-dependent modules
process.env.DATABASE_PATH = dbPath;
process.env.UPLOAD_TEMP_DIR = uploadsDir;

fs.mkdirSync(uploadsDir, { recursive: true });

// Now import modules that depend on config
import { initDb } from '../../src/db';
import { createApp } from '../../src/app';
import { extractDocument, checkLlmHealth } from '../../src/llm';

const mockExtract = extractDocument as jest.MockedFunction<typeof extractDocument>;
const mockLlmHealth = checkLlmHealth as jest.MockedFunction<typeof checkLlmHealth>;

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const FIXTURE_DIR = path.join(__dirname, 'fixtures');
if (!fs.existsSync(FIXTURE_DIR)) fs.mkdirSync(FIXTURE_DIR, { recursive: true });

const jpegPath = path.join(FIXTURE_DIR, 'test.jpg');
if (!fs.existsSync(jpegPath)) {
  // Minimal valid JPEG bytes (SOI + EOI)
  fs.writeFileSync(jpegPath, Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex'));
}

function makeMockResult() {
  return {
    result: {
      detection: {
        documentType: 'PEME' as const,
        documentName: 'Pre-Employment Medical Examination',
        category: 'MEDICAL' as const,
        applicableRole: 'BOTH' as const,
        isRequired: true,
        confidence: 'HIGH' as const,
        detectionReason: 'PEME header detected',
      },
      holder: {
        fullName: 'Juan dela Cruz',
        dateOfBirth: '15/06/1990',
        nationality: 'Filipino',
        passportNumber: 'P1234567',
        sirbNumber: 'C1234567',
        rank: 'Chief Officer',
        photo: 'PRESENT' as const,
      },
      fields: [],
      validity: {
        dateOfIssue: '01/01/2024',
        dateOfExpiry: '01/01/2026',
        isExpired: false,
        daysUntilExpiry: 200,
        revalidationRequired: false,
      },
      compliance: {
        issuingAuthority: 'Maritime Medical Center',
        regulationReference: null,
        imoModelCourse: null,
        recognizedAuthority: true,
        limitations: null,
      },
      medicalData: {
        fitnessResult: 'FIT' as const,
        drugTestResult: 'NEGATIVE' as const,
        restrictions: null,
        specialNotes: null,
        expiryDate: '01/01/2026',
      },
      flags: [],
      summary: 'Test document.',
    },
    raw: '{}',
  };
}

// ─── Suite setup ─────────────────────────────────────────────────────────────

let app: ReturnType<typeof createApp>;

beforeAll(() => {
  initDb();
  app = createApp();
});

afterAll(() => {
  // Clean up temp directory
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

beforeEach(() => {
  // resetAllMocks clears both call records AND queued implementations
  // (clearAllMocks only clears call records, leaving stale queued impls)
  jest.resetAllMocks();
  // Re-apply persistent stubs that all tests expect to be in place
  mockLlmHealth.mockResolvedValue(true);
});

// ─── Tests: POST /api/extract (sync) ────────────────────────────────────────

describe('POST /api/extract — sync', () => {
  it('returns 200 with extraction result for a valid JPEG', async () => {
    mockExtract.mockResolvedValueOnce(makeMockResult());

    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const res = await request(app)
      .post('/api/extract')
      .attach('document', jpegPath);

    expect(res.status).toBe(200);
    expect(res.body.documentType).toBe('PEME');
    expect(res.body.holderName).toBe('Juan dela Cruz');
    expect(res.body.confidence).toBe('HIGH');
    expect(res.body.sessionId).toBeTruthy();
    expect(res.body.id).toBeTruthy();
    expect(res.body.processingTimeMs).toBeGreaterThanOrEqual(0);
  });

  it('scopes the result to a provided sessionId', async () => {
    mockExtract.mockResolvedValueOnce(makeMockResult());

    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const first = await request(app).post('/api/extract').attach('document', jpegPath);
    const sessionId = first.body.sessionId as string;

    mockExtract.mockResolvedValueOnce(makeMockResult());

    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const second = await request(app)
      .post('/api/extract')
      .field('sessionId', sessionId)
      .attach('document', jpegPath);

    // Same file = deduplicated, same session
    expect(second.headers['x-deduplicated']).toBe('true');
    expect(second.body.sessionId).toBe(sessionId);
  });

  it('deduplicates: same file + same session → 200 with X-Deduplicated header, no LLM call', async () => {
    mockExtract.mockResolvedValueOnce(makeMockResult());

    // First call — creates a new session
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const first = await request(app).post('/api/extract').attach('document', jpegPath);
    expect(first.status).toBe(200);
    const sessionId = first.body.sessionId as string;

    // Second call — same file, same session
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const second = await request(app)
      .post('/api/extract')
      .field('sessionId', sessionId)
      .attach('document', jpegPath);

    expect(second.status).toBe(200);
    expect(second.headers['x-deduplicated']).toBe('true');
    // LLM was only called once
    expect(mockExtract).toHaveBeenCalledTimes(1);
  });

  it('returns 400 UNSUPPORTED_FORMAT for a plain text file', async () => {
    const txtPath = path.join(FIXTURE_DIR, 'test.txt');
    fs.writeFileSync(txtPath, 'not a document');

    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const res = await request(app)
      .post('/api/extract')
      .attach('document', txtPath, { contentType: 'text/plain' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('UNSUPPORTED_FORMAT');
  });

  it('returns 422 LLM_JSON_PARSE_FAIL and persists a FAILED record', async () => {
    // Use a unique file so the hash never matches a cached extraction from
    // another test (dedup is hash+sessionId scoped but this makes it explicit).
    const uniqueFile = path.join(tmpDir, `parse-fail-${Date.now()}.jpg`);
    const uniquePayload = Buffer.alloc(30);
    uniquePayload.write('ffd8ffe0', 0, 'hex');
    uniquePayload.writeBigUInt64BE(BigInt(Date.now()), 4); // unique timestamp
    uniquePayload.write('ffd9', 28, 'hex');
    fs.writeFileSync(uniqueFile, uniquePayload);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const llmMod = require('../../src/llm') as any;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    mockExtract.mockRejectedValueOnce(new llmMod.LlmParseError('bad json', 'garbage response'));

    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const res = await request(app).post('/api/extract').attach('document', uniqueFile);

    try { fs.unlinkSync(uniqueFile); } catch { /* ignore */ }

    expect(res.status).toBe(422);
    expect(res.body.error).toBe('LLM_JSON_PARSE_FAIL');
    // extractionId is set even for failures — nothing is silently dropped
    expect(res.body.extractionId).toBeTruthy();
  });
});

// ─── Tests: POST /api/extract (async) ───────────────────────────────────────

describe('POST /api/extract — async', () => {
  it('returns 202 with jobId and pollUrl', async () => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const res = await request(app)
      .post('/api/extract?mode=async')
      .attach('document', jpegPath);

    expect(res.status).toBe(202);
    expect(res.body.status).toBe('QUEUED');
    expect(res.body.jobId).toBeTruthy();
    expect(res.body.pollUrl).toMatch(/^\/api\/jobs\//);
    expect(typeof res.body.estimatedWaitMs).toBe('number');
  });

  it('GET /api/jobs/:jobId returns a trackable status for a queued job', async () => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const uploadRes = await request(app)
      .post('/api/extract?mode=async')
      .attach('document', jpegPath);

    const { jobId } = uploadRes.body as { jobId: string };

    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const pollRes = await request(app).get(`/api/jobs/${jobId}`);

    expect(pollRes.status).toBe(200);
    expect(['QUEUED', 'PROCESSING', 'COMPLETE', 'FAILED']).toContain(pollRes.body.status);
  });

  it('GET /api/jobs/:jobId returns 404 for an unknown jobId', async () => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const res = await request(app).get('/api/jobs/does-not-exist-xyz');
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('JOB_NOT_FOUND');
  });
});

// ─── Tests: GET /api/sessions/:sessionId ─────────────────────────────────────

describe('GET /api/sessions/:sessionId', () => {
  it('returns the session summary after extraction', async () => {
    mockExtract.mockResolvedValueOnce(makeMockResult());

    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const extraction = await request(app).post('/api/extract').attach('document', jpegPath);
    const { sessionId } = extraction.body as { sessionId: string };

    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const res = await request(app).get(`/api/sessions/${sessionId}`);

    expect(res.status).toBe(200);
    expect(res.body.sessionId).toBe(sessionId);
    expect(res.body.documentCount).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(res.body.documents)).toBe(true);
    expect(['OK', 'WARN', 'CRITICAL']).toContain(res.body.overallHealth);
  });

  it('returns 404 for an unknown sessionId', async () => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const res = await request(app).get('/api/sessions/no-such-session');
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('SESSION_NOT_FOUND');
  });
});

// ─── Tests: GET /api/health ──────────────────────────────────────────────────

describe('GET /api/health', () => {
  it('returns 200 with OK status and dependency states', async () => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const res = await request(app).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('OK');
    expect(res.body.dependencies.database).toBe('OK');
    expect(res.body.dependencies.queue).toBe('OK');
    expect(typeof res.body.uptime).toBe('number');
    expect(res.body.timestamp).toBeTruthy();
  });
});
