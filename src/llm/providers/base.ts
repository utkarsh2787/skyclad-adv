/**
 * Abstract LLM provider interface.
 *
 * Every provider must implement:
 *   extract()     — send a document + prompt, return raw text response
 *   repair()      — send a malformed response, return cleaned-up text
 *   validate()    — send validation prompt (text only), return raw text
 *   healthCheck() — confirm the provider is reachable
 *
 * Providers are responsible for handling their own media type differences
 * (e.g. Anthropic uses `document` type for PDFs; Gemini uses inlineData).
 * All timeouts must be honoured at the provider level.
 */

export interface ExtractionInput {
  base64Data: string;
  mimeType: string;
  fileName: string;
  prompt: string;
}

export interface LLMProvider {
  extract(input: ExtractionInput): Promise<string>;
  validate(prompt: string): Promise<string>;
  healthCheck(): Promise<boolean>;
}
