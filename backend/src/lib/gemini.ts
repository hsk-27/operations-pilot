import {
  GoogleGenAI,
  type Content,
  type FunctionCall,
  type FunctionDeclaration,
} from '@google/genai';
import { env } from '../config/env.js';
import { AppError } from './errors.js';
import { logger } from './logger.js';

let cachedClient: GoogleGenAI | null = null;

function getClient(): GoogleGenAI {
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  }
  return cachedClient;
}

function isRetryableError(err: unknown): boolean {
  if (err instanceof AppError && err.code === 'AI_TIMEOUT') {
    return true;
  }
  const message = err instanceof Error ? err.message.toLowerCase() : '';
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : undefined;

  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  return (
    message.includes('429') ||
    message.includes('503') ||
    message.includes('rate limit') ||
    message.includes('temporarily unavailable') ||
    message.includes('econnreset') ||
    message.includes('etimedout') ||
    message.includes('fetch failed')
  );
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Request aborted by client', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Request aborted by client', 'AbortError'));
      },
      { once: true },
    );
  });
}

async function withTimeoutAndRetry<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  options?: {
    timeoutMs?: number;
    maxRetries?: number;
    parentSignal?: AbortSignal;
    shouldRetry?: () => boolean;
  },
): Promise<T> {
  const timeoutMs = options?.timeoutMs ?? env.GEMINI_TIMEOUT_MS;
  const maxRetries = options?.maxRetries ?? env.GEMINI_MAX_RETRIES;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (options?.parentSignal?.aborted) {
      throw new DOMException('Request aborted by client', 'AbortError');
    }

    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    options?.parentSignal?.addEventListener('abort', onParentAbort, { once: true });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      const result = await operation(controller.signal);
      clearTimeout(timer);
      options?.parentSignal?.removeEventListener('abort', onParentAbort);
      return result;
    } catch (err) {
      clearTimeout(timer);
      options?.parentSignal?.removeEventListener('abort', onParentAbort);

      lastError = timedOut
        ? new AppError(504, 'AI_TIMEOUT', `Gemini request timed out after ${timeoutMs}ms`)
        : err;

      if (options?.parentSignal?.aborted) {
        throw lastError;
      }

      const retryAllowed = options?.shouldRetry ? options.shouldRetry() : true;
      if (attempt < maxRetries && retryAllowed && isRetryableError(lastError)) {
        const backoffMs = Math.min(4000, 250 * 2 ** attempt) + Math.floor(Math.random() * 150);
        await sleep(backoffMs, options?.parentSignal);
        continue;
      }
      break;
    }
  }

  if (lastError instanceof AppError) {
    throw lastError;
  }
  logger.error('Gemini upstream request failed', { err: lastError });
  throw new AppError(
    502,
    'AI_UPSTREAM_ERROR',
    'AI provider request failed; please retry later',
  );
}

export interface AssistantTurnResult {
  text: string;
  functionCalls: FunctionCall[];
  modelContent: Content | undefined;
}

export const geminiGateway = {
  /**
   * Calls Gemini via `@google/genai` requesting JSON Structured Output matching
   * the provided JSON Schema. Caller validates the returned text with Zod.
   */
  async generateStructuredJson(params: {
    prompt: string;
    systemInstruction: string;
    responseJsonSchema: Record<string, unknown>;
  }): Promise<string> {
    const client = getClient();

    return withTimeoutAndRetry(async (abortSignal) => {
      const response = await client.models.generateContent({
        model: env.GEMINI_MODEL,
        contents: params.prompt,
        config: {
          systemInstruction: params.systemInstruction,
          responseMimeType: 'application/json',
          responseJsonSchema: params.responseJsonSchema,
          temperature: 0,
          abortSignal,
        },
      });
      return response.text ?? '';
    });
  },

  async runAssistantToolTurn(params: {
    contents: Content[];
    systemInstruction: string;
    functionDeclarations: FunctionDeclaration[];
    signal?: AbortSignal;
  }): Promise<AssistantTurnResult> {
    const client = getClient();

    return withTimeoutAndRetry(
      async (abortSignal) => {
        const response = await client.models.generateContent({
          model: env.GEMINI_MODEL,
          contents: params.contents,
          config: {
            systemInstruction: params.systemInstruction,
            tools: [{ functionDeclarations: params.functionDeclarations }],
            temperature: 0.2,
            abortSignal,
          },
        });

        return {
          text: response.text ?? '',
          functionCalls: response.functionCalls ?? [],
          modelContent: response.candidates?.[0]?.content,
        };
      },
      { parentSignal: params.signal },
    );
  },

  async streamAssistantFinalResponse(params: {
    contents: Content[];
    systemInstruction: string;
    onChunk: (text: string) => void;
    signal?: AbortSignal;
  }): Promise<string> {
    const client = getClient();
    let emittedChunk = false;

    return withTimeoutAndRetry(
      async (abortSignal) => {
        const stream = await client.models.generateContentStream({
          model: env.GEMINI_MODEL,
          contents: params.contents,
          config: {
            systemInstruction: params.systemInstruction,
            temperature: 0.2,
            abortSignal,
          },
        });

        let fullText = '';
        for await (const chunk of stream) {
          if (abortSignal.aborted) {
            break;
          }
          const delta = chunk.text ?? '';
          if (delta.length > 0) {
            emittedChunk = true;
            fullText += delta;
            params.onChunk(delta);
          }
        }
        return fullText;
      },
      {
        parentSignal: params.signal,
        // Never retry an SSE stream once tokens have already been flushed to the client.
        shouldRetry: () => !emittedChunk,
      },
    );
  },
};
