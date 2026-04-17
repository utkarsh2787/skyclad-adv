import Anthropic from '@anthropic-ai/sdk';
import { config } from '../../config';
import { type ExtractionInput, type LLMProvider } from './base';

type SupportedImageType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';

/**
 * The Anthropic SDK's TypeScript types do not yet include the PDF document
 * block (it's a beta feature). We define the shape locally so we can keep
 * strict types without casting everything to `any`.
 */
interface PdfDocumentBlockParam {
  type: 'document';
  source: {
    type: 'base64';
    media_type: 'application/pdf';
    data: string;
  };
}

export class AnthropicProvider implements LLMProvider {
  private readonly client: Anthropic;
  private readonly model: string;

  constructor() {
    this.client = new Anthropic({
      apiKey: config.llm.apiKey,
      ...(config.llm.baseUrl ? { baseURL: config.llm.baseUrl } : {}),
    });
    this.model = config.llm.model;
  }

  async extract(input: ExtractionInput): Promise<string> {
    const contentBlock = this.buildContentBlock(input);

    const response = await this.client.messages.create(
      {
        model: this.model,
        max_tokens: 4096,
        // Cast needed because the SDK type union does not yet include the
        // PDF document block param (beta feature).
        messages: [
          {
            role: 'user',
            content: [
              contentBlock as Anthropic.ImageBlockParam,
              { type: 'text', text: input.prompt },
            ] as Anthropic.MessageParam['content'],
          },
        ],
      },
      { timeout: config.llm.timeoutMs },
    );

    const block = response.content[0];
    return block.type === 'text' ? block.text : '';
  }

  async validate(prompt: string): Promise<string> {
    const response = await this.client.messages.create(
      {
        model: this.model,
        max_tokens: 4096,
        messages: [{ role: 'user', content: prompt }],
      },
      { timeout: config.llm.timeoutMs },
    );

    const block = response.content[0];
    return block.type === 'text' ? block.text : '';
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.client.messages.create(
        {
          model: this.model,
          max_tokens: 5,
          messages: [{ role: 'user', content: 'ping' }],
        },
        { timeout: 5_000 },
      );
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Build the correct Anthropic content block for the given MIME type.
   *
   * Anthropic supports:
   *   - image/* via the `image` source type (JPEG, PNG, GIF, WebP)
   *   - application/pdf via the `document` source type (Claude 3.5+)
   */
  private buildContentBlock(
    input: ExtractionInput,
  ): Anthropic.ImageBlockParam | PdfDocumentBlockParam {
    if (input.mimeType === 'application/pdf') {
      return {
        type: 'document',
        source: {
          type: 'base64',
          media_type: 'application/pdf',
          data: input.base64Data,
        },
      };
    }

    return {
      type: 'image',
      source: {
        type: 'base64',
        media_type: input.mimeType as SupportedImageType,
        data: input.base64Data,
      },
    };
  }
}
