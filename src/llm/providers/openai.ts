/**
 * OpenAI-compatible provider.
 *
 * Covers: OpenAI (gpt-4o-mini), Groq (llama-3.2-11b-vision-preview),
 *         Mistral (pixtral-12b-2409).
 *
 * PDFs are not natively supported by vision models in this family.
 * When the MIME type is application/pdf, we extract the text with pdf-parse
 * and inject it as a text part alongside the prompt.
 */
import OpenAI from 'openai';
import pdfParse from 'pdf-parse';
import { config } from '../../config';
import { type ExtractionInput, type LLMProvider } from './base';

export class OpenAICompatibleProvider implements LLMProvider {
  private readonly client: OpenAI;
  private readonly model: string;

  constructor() {
    this.client = new OpenAI({
      apiKey: config.llm.apiKey,
      ...(config.llm.baseUrl ? { baseURL: config.llm.baseUrl } : {}),
      timeout: config.llm.timeoutMs,
    });
    this.model = config.llm.model;
  }

  async extract(input: ExtractionInput): Promise<string> {
    const userContent = await this.buildUserContent(input);

    const response = await this.client.chat.completions.create({
      model: this.model,
      max_tokens: 4096,
      messages: [{ role: 'user', content: userContent }],
    });

    return response.choices[0]?.message?.content ?? '';
  }

  async validate(prompt: string): Promise<string> {
    const response = await this.client.chat.completions.create({
      model: this.model,
      max_tokens: 4096,
      messages: [{ role: 'user', content: prompt }],
    });

    return response.choices[0]?.message?.content ?? '';
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.client.chat.completions.create({
        model: this.model,
        max_tokens: 5,
        messages: [{ role: 'user', content: 'ping' }],
      });
      return true;
    } catch {
      return false;
    }
  }

  private async buildUserContent(
    input: ExtractionInput,
  ): Promise<OpenAI.ChatCompletionContentPart[]> {
    if (input.mimeType === 'application/pdf') {
      // PDF → extract text and inject alongside the prompt
      const buffer = Buffer.from(input.base64Data, 'base64');
      let pdfText = '';
      try {
        const parsed = await pdfParse(buffer);
        pdfText = parsed.text;
      } catch {
        pdfText = '[PDF text extraction failed — analyse by file name only]';
      }

      return [
        {
          type: 'text',
          text: `${input.prompt}\n\nExtracted PDF text (analyse this as the document content):\n\`\`\`\n${pdfText.slice(0, 8000)}\n\`\`\``,
        },
      ];
    }

    // Image types: send as base64 data URL
    return [
      {
        type: 'image_url',
        image_url: {
          url: `data:${input.mimeType};base64,${input.base64Data}`,
        },
      },
      { type: 'text', text: input.prompt },
    ];
  }
}
