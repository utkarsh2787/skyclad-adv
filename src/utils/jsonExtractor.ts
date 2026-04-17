/**
 * Robust JSON extraction from LLM responses.
 *
 * LLMs frequently wrap their JSON output in:
 *   - markdown code fences: ```json ... ```
 *   - prose preamble before the opening brace
 *   - explanatory text after the closing brace
 *
 * This module extracts the outermost JSON object regardless of surrounding noise.
 */

export class JsonExtractionError extends Error {
  constructor(
    message: string,
    public readonly raw: string,
  ) {
    super(message);
    this.name = 'JsonExtractionError';
  }
}

/**
 * Strips markdown code fences from a string.
 * Handles: ```json\n...\n``` and ```\n...\n```
 */
function stripCodeFences(text: string): string {
  return text
    .replace(/^```(?:json)?\s*/im, '')
    .replace(/\s*```\s*$/im, '')
    .trim();
}

/**
 * Finds the outermost balanced JSON object `{...}` within arbitrary text.
 * Returns the substring from the first `{` to its matching `}`.
 */
function extractOutermostObject(text: string): string {
  const start = text.indexOf('{');
  if (start === -1) {
    throw new JsonExtractionError('No opening brace found in response', text);
  }

  let depth = 0;
  let inString = false;
  let escape = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];

    if (escape) {
      escape = false;
      continue;
    }

    if (ch === '\\' && inString) {
      escape = true;
      continue;
    }

    if (ch === '"') {
      inString = !inString;
      continue;
    }

    if (!inString) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          return text.slice(start, i + 1);
        }
      }
    }
  }

  throw new JsonExtractionError('No balanced JSON object found in response', text);
}

/**
 * Primary extraction path: strip fences → find outermost object → parse.
 * Returns the parsed object on success or throws JsonExtractionError.
 */
export function extractJson<T = unknown>(raw: string): T {
  // Fast path: try parsing the entire response as-is
  try {
    return JSON.parse(raw) as T;
  } catch {
    // fall through
  }

  // Strip markdown code fences
  const stripped = stripCodeFences(raw);
  try {
    return JSON.parse(stripped) as T;
  } catch {
    // fall through
  }

  // Find the outermost balanced object
  try {
    const extracted = extractOutermostObject(stripped.length > 10 ? stripped : raw);
    return JSON.parse(extracted) as T;
  } catch (e) {
    if (e instanceof JsonExtractionError) throw e;
    throw new JsonExtractionError(
      `JSON parse failed after boundary extraction: ${(e as Error).message}`,
      raw,
    );
  }
}
