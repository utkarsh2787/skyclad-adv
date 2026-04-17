import {
  GoogleGenerativeAI,
  type Part,
  HarmCategory,
  HarmBlockThreshold,
} from '@google/generative-ai';
import { config } from '../../config';
import { type ExtractionInput, type LLMProvider } from './base';

export class GeminiProvider implements LLMProvider {
  private readonly genAI: GoogleGenerativeAI;
  private readonly model: string;

  constructor() {
    this.genAI = new GoogleGenerativeAI(config.llm.apiKey);
    this.model = config.llm.model;
  }

  async extract(input: ExtractionInput): Promise<string> {
    const model = this.genAI.getGenerativeModel({
      model: this.model,
      safetySettings: [
        {
          category: HarmCategory.HARM_CATEGORY_HARASSMENT,
          threshold: HarmBlockThreshold.BLOCK_NONE,
        },
      ],
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.llm.timeoutMs);

    try {
      const inlinePart: Part = {
        inlineData: {
          mimeType: input.mimeType,
          data: input.base64Data,
        },
      };

      const textPart: Part = { text: input.prompt };

      const result = await model.generateContent({
        contents: [{ role: 'user', parts: [inlinePart, textPart] }],
      });

      return result.response.text();
    } finally {
      clearTimeout(timer);
    }
  }

  async validate(prompt: string): Promise<string> {
    const model = this.genAI.getGenerativeModel({ model: this.model });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.llm.timeoutMs);

    try {
      const result = await model.generateContent(prompt);
      return result.response.text();
    } finally {
      clearTimeout(timer);
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      const model = this.genAI.getGenerativeModel({ model: this.model });
      await model.generateContent({ contents: [{ role: 'user', parts: [{ text: 'ping' }] }] });
      return true;
    } catch {
      return false;
    }
  }
}
