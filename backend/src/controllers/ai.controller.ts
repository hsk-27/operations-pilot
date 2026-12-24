import type { Request, Response } from 'express';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { aiService } from '../services/ai.service.js';
import { extractTextFromUpload } from '../services/pdf.service.js';
import { getAuthenticatedUser } from '../middleware/auth.middleware.js';
import {
  extractDocumentBodySchema,
  type ListExtractionsQuery,
  type OpsAssistantRequest,
} from '../validators/ai.validator.js';

function writeSseEvent(res: Response, event: string, data: unknown): void {
  if (!res.writableEnded) {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  }
}

export const aiController = {
  async extractDocument(req: Request, res: Response): Promise<void> {
    const actor = getAuthenticatedUser(req);

    let sourceText: string;
    let fileName: string | undefined;
    let mimeType: string | undefined;
    let truncated = false;

    if (req.file) {
      const uploaded = await extractTextFromUpload(req.file);
      sourceText = uploaded.text;
      fileName = uploaded.fileName;
      mimeType = uploaded.mimeType;
      truncated = uploaded.truncated;
    } else {
      const parsed = extractDocumentBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Provide either a .txt/.pdf file upload or valid JSON { text } payload',
          parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        );
      }
      sourceText = parsed.data.text;
      fileName = parsed.data.fileName;
      mimeType = parsed.data.mimeType ?? 'text/plain';
    }

    const extraction = await aiService.extractDocument(
      { sourceText, fileName, mimeType, truncated },
      actor,
    );
    res.status(201).json({ extraction });
  },

  async listExtractions(req: Request, res: Response): Promise<void> {
    const query = req.validatedQuery as ListExtractionsQuery;
    const actor = getAuthenticatedUser(req);
    const result = await aiService.listExtractions(query, actor);
    res.status(200).json(result);
  },

  async getExtractionById(req: Request, res: Response): Promise<void> {
    const { id } = req.validatedParams as { id: string };
    const actor = getAuthenticatedUser(req);
    const extraction = await aiService.getExtractionById(id, actor);
    res.status(200).json({ extraction });
  },

  async opsAssistant(req: Request, res: Response): Promise<void> {
    const actor = getAuthenticatedUser(req);
    const input = req.validatedBody as OpsAssistantRequest;

    const abortController = new AbortController();
    // Listen on `res` (not `req`): in Node 18+/24, `req`'s 'close' fires as soon
    // as the POST request body is consumed, before SSE streaming finishes.
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    try {
      await aiService.runOpsAssistantStream(
        input,
        actor,
        {
          onToolCall: (event) => writeSseEvent(res, 'tool_call', event),
          onToolResult: (event) => writeSseEvent(res, 'tool_result', event),
          onToken: (text) => writeSseEvent(res, 'token', { text }),
          onDone: (event) => writeSseEvent(res, 'done', event),
        },
        abortController.signal,
      );
    } catch (err) {
      if (!abortController.signal.aborted) {
        const isAppError = err instanceof AppError;
        if (!isAppError) {
          logger.error('Ops assistant streaming failed unexpectedly', { err });
        }
        const code = isAppError ? err.code : 'AI_UPSTREAM_ERROR';
        const message = isAppError ? err.message : 'Ops assistant streaming failed';
        writeSseEvent(res, 'error', { code, message });
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  },
};
