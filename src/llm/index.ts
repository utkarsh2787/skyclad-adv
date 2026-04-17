/**
 * LLM service layer.
 *
 * Responsibilities:
 *  1. Provider selection and instantiation (factory)
 *  2. JSON extraction from raw LLM response (robust boundary extraction)
 *  3. Parse-failure repair (second LLM call with a repair prompt)
 *  4. LOW-confidence retry with a more-focused prompt
 *  5. Timeout enforcement (30s — honoured at provider level)
 *  6. Health check delegation
 *
 * This module never silently swallows failures. Every error surfaces to the
 * caller so it can store the failed record.
 */
import { config } from '../config';
import {
  extractJson,
  JsonExtractionError,
} from '../utils/jsonExtractor';
import {
  EXTRACTION_PROMPT,
  buildFocusedExtractionPrompt,
  buildRepairPrompt,
  buildValidationPrompt,
} from './prompts';
import { AnthropicProvider } from './providers/anthropic';
import { GeminiProvider } from './providers/gemini';
import { OpenAICompatibleProvider } from './providers/openai';
import type { LLMProvider } from './providers/base';
import type { LLMExtractionResult, ValidationResult } from '../types';

export class LlmParseError extends Error {
  constructor(
    message: string,
    public readonly rawResponse: string,
  ) {
    super(message);
    this.name = 'LlmParseError';
  }
}

export class LlmTimeoutError extends Error {
  constructor() {
    super('LLM request timed out');
    this.name = 'LlmTimeoutError';
  }
}

function createProvider(): LLMProvider {
  switch (config.llm.provider) {
    case 'anthropic':
      return new AnthropicProvider();
    case 'gemini':
      return new GeminiProvider();
    case 'openai':
    case 'groq':
    case 'mistral':
      return new OpenAICompatibleProvider();
    default: {
      const exhaustive: never = config.llm.provider;
      throw new Error(`Unknown LLM provider: ${String(exhaustive)}`);
    }
  }
}

// Singleton — created once at first use, reused thereafter
let _provider: LLMProvider | null = null;

function getProvider(): LLMProvider {
  if (!_provider) {
    _provider = createProvider();
  }
  return _provider;
}

function isAbortOrTimeout(err: unknown): boolean {
  if (err instanceof Error) {
    const name = err.name.toLowerCase();
    const msg = err.message.toLowerCase();
    return (
      name === 'aborterror' ||
      name === 'timeouterror' ||
      msg.includes('timeout') ||
      msg.includes('timed out') ||
      msg.includes('econnreset') ||
      msg.includes('aborted')
    );
  }
  return false;
}

async function tryExtract(
  provider: LLMProvider,
  base64Data: string,
  mimeType: string,
  fileName: string,
  prompt: string,
): Promise<{ raw: string; parsed: LLMExtractionResult }> {
  let raw: string;

  try {
    raw = await provider.extract({ base64Data, mimeType, fileName, prompt });
  } catch (err) {
    if (isAbortOrTimeout(err)) throw new LlmTimeoutError();
    throw err;
  }

  // First parse attempt
  try {
    const parsed = extractJson<LLMExtractionResult>(raw);
    return { raw, parsed };
  } catch {
    // fall through to repair
  }

  // Repair attempt: send raw back to LLM
  let repairRaw: string;
  try {
    repairRaw = await provider.validate(buildRepairPrompt(raw));
  } catch (err) {
    if (isAbortOrTimeout(err)) throw new LlmTimeoutError();
    throw new LlmParseError('Parse failed and repair call also timed out', raw);
  }

  try {
    const parsed = extractJson<LLMExtractionResult>(repairRaw);
    return { raw: repairRaw, parsed };
  } catch {
    throw new LlmParseError(
      'LLM returned unparseable response after repair attempt',
      raw,
    );
  }
}

/**
 * Extract structured data from a maritime document.
 *
 * Returns the parsed result and the raw LLM response string.
 * Throws LlmParseError or LlmTimeoutError on failure.
 */
export async function extractDocument(
  base64Data: string,
  mimeType: string,
  fileName: string,
): Promise<{ result: LLMExtractionResult; raw: string }> {
  const provider = getProvider();

  const { raw, parsed } = await tryExtract(
    provider,
    base64Data,
    mimeType,
    fileName,
    EXTRACTION_PROMPT,
  );

  // LOW confidence retry with a more-focused prompt
  if (parsed.detection?.confidence === 'LOW') {
    const focusedPrompt = buildFocusedExtractionPrompt(fileName, mimeType);
    try {
      const retry = await tryExtract(
        provider,
        base64Data,
        mimeType,
        fileName,
        focusedPrompt,
      );
      // Use retry result only if confidence improved
      if (retry.parsed.detection?.confidence !== 'LOW') {
        return { result: retry.parsed, raw: retry.raw };
      }
    } catch {
      // If retry fails, use original result — never discard
    }
  }

  return { result: parsed, raw };
}

/**
 * Cross-document compliance validation.
 */
export async function validateDocuments(
  extractionRecords: unknown[],
): Promise<{ result: ValidationResult; raw: string }> {
  const provider = getProvider();
  const prompt = buildValidationPrompt(JSON.stringify(extractionRecords, null, 2));

  let raw: string;
  try {
    raw = await provider.validate(prompt);
  } catch (err) {
    if (isAbortOrTimeout(err)) throw new LlmTimeoutError();
    throw err;
  }

  try {
    const result = extractJson<ValidationResult>(raw);
    return { result, raw };
  } catch {
    // Attempt repair
    try {
      const repairRaw = await provider.validate(buildRepairPrompt(raw));
      const result = extractJson<ValidationResult>(repairRaw);
      return { result, raw: repairRaw };
    } catch {
      throw new LlmParseError('Validation response could not be parsed', raw);
    }
  }
}

/**
 * Check whether the configured LLM provider is reachable.
 */
export async function checkLlmHealth(): Promise<boolean> {
  try {
    return await getProvider().healthCheck();
  } catch {
    return false;
  }
}
