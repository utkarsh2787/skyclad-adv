import { extractJson, JsonExtractionError } from '../../src/utils/jsonExtractor';

describe('extractJson', () => {
  // ─── Happy paths ──────────────────────────────────────────────────────────

  it('parses a clean JSON object directly', () => {
    const raw = '{"foo": "bar", "num": 42}';
    expect(extractJson(raw)).toEqual({ foo: 'bar', num: 42 });
  });

  it('strips a ```json ... ``` markdown fence', () => {
    const raw = '```json\n{"detection": {"documentType": "COC"}}\n```';
    const result = extractJson<{ detection: { documentType: string } }>(raw);
    expect(result.detection.documentType).toBe('COC');
  });

  it('strips a bare ``` ... ``` fence', () => {
    const raw = '```\n{"key": "value"}\n```';
    expect(extractJson(raw)).toEqual({ key: 'value' });
  });

  it('extracts JSON embedded in prose preamble', () => {
    const raw = 'Here is the extraction result as requested:\n{"documentType": "PEME", "confidence": "HIGH"}';
    const result = extractJson<{ documentType: string; confidence: string }>(raw);
    expect(result.documentType).toBe('PEME');
    expect(result.confidence).toBe('HIGH');
  });

  it('extracts JSON followed by trailing explanation', () => {
    const raw = '{"status": "ok"}\n\nI hope this helps! Let me know if you need anything else.';
    expect(extractJson(raw)).toEqual({ status: 'ok' });
  });

  it('handles nested objects correctly', () => {
    const raw = `{
      "detection": {
        "documentType": "COC",
        "confidence": "HIGH"
      },
      "holder": {
        "fullName": "Juan dela Cruz"
      }
    }`;
    const result = extractJson<{
      detection: { documentType: string; confidence: string };
      holder: { fullName: string };
    }>(raw);
    expect(result.detection.documentType).toBe('COC');
    expect(result.holder.fullName).toBe('Juan dela Cruz');
  });

  it('handles strings containing braces without confusing the parser', () => {
    const raw = '{"message": "Use {this} syntax", "count": 1}';
    const result = extractJson<{ message: string; count: number }>(raw);
    expect(result.message).toBe('Use {this} syntax');
    expect(result.count).toBe(1);
  });

  it('handles escaped quotes inside strings', () => {
    const raw = '{"note": "He said \\"hello\\"", "value": 7}';
    const result = extractJson<{ note: string; value: number }>(raw);
    expect(result.note).toBe('He said "hello"');
  });

  it('handles arrays as root JSON within an object', () => {
    const raw = '{"flags": [{"severity": "HIGH", "message": "Expired"}]}';
    const result = extractJson<{ flags: Array<{ severity: string; message: string }> }>(raw);
    expect(result.flags).toHaveLength(1);
    expect(result.flags[0].severity).toBe('HIGH');
  });

  it('handles fence with trailing whitespace', () => {
    const raw = '  ```json  \n{"x": 1}\n```  ';
    expect(extractJson(raw)).toEqual({ x: 1 });
  });

  // ─── Repair / failure paths ───────────────────────────────────────────────

  it('throws JsonExtractionError when no opening brace found', () => {
    const raw = 'This is just a sentence with no JSON at all.';
    expect(() => extractJson(raw)).toThrow(JsonExtractionError);
  });

  it('throws JsonExtractionError when braces are unbalanced', () => {
    const raw = '{"key": "value"'; // missing closing brace
    // Fast path JSON.parse will fail, boundary extraction finds no balanced object
    expect(() => extractJson(raw)).toThrow(JsonExtractionError);
  });

  it('throws JsonExtractionError with the original raw text attached', () => {
    const raw = 'not json at all';
    try {
      extractJson(raw);
      fail('expected to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(JsonExtractionError);
      expect((err as JsonExtractionError).raw).toBe(raw);
    }
  });

  // ─── Real-world LLM response patterns ────────────────────────────────────

  it('parses a realistic full extraction response', () => {
    const raw = `
Sure! Here is the extraction:

\`\`\`json
{
  "detection": {
    "documentType": "PEME",
    "documentName": "Pre-Employment Medical Examination",
    "category": "MEDICAL",
    "applicableRole": "BOTH",
    "isRequired": true,
    "confidence": "HIGH",
    "detectionReason": "Document header clearly states PEME with POEA logo"
  },
  "holder": {
    "fullName": "Samuel P. Samoya",
    "dateOfBirth": "12/03/1988",
    "nationality": "Filipino",
    "passportNumber": null,
    "sirbNumber": "C0869326",
    "rank": "Chief Engineer",
    "photo": "PRESENT"
  },
  "fields": [],
  "validity": {
    "dateOfIssue": "06/01/2025",
    "dateOfExpiry": "06/01/2027",
    "isExpired": false,
    "daysUntilExpiry": 660,
    "revalidationRequired": false
  },
  "compliance": {
    "issuingAuthority": "Maritime Medical Center",
    "regulationReference": null,
    "imoModelCourse": null,
    "recognizedAuthority": true,
    "limitations": null
  },
  "medicalData": {
    "fitnessResult": "FIT",
    "drugTestResult": "NEGATIVE",
    "restrictions": null,
    "specialNotes": null,
    "expiryDate": "06/01/2027"
  },
  "flags": [],
  "summary": "This PEME confirms Samuel P. Samoya is medically fit for duty. Drug test is negative with no restrictions noted."
}
\`\`\`
    `;

    const result = extractJson<{
      detection: { documentType: string; confidence: string };
      medicalData: { fitnessResult: string };
    }>(raw);

    expect(result.detection.documentType).toBe('PEME');
    expect(result.detection.confidence).toBe('HIGH');
    expect(result.medicalData.fitnessResult).toBe('FIT');
  });
});
