import type { ApiErrorPayload, AuthResponse } from '../types/api';

export const API_BASE =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ?? '';

export function getApiDocsUrl(): string {
  return `${API_BASE}/api/docs`;
}

const ACCESS_TOKEN_KEY = 'opspilot.accessToken';
const REFRESH_TOKEN_KEY = 'opspilot.refreshToken';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function getStoredTokens(): { accessToken: string | null; refreshToken: string | null } {
  return {
    accessToken: localStorage.getItem(ACCESS_TOKEN_KEY),
    refreshToken: localStorage.getItem(REFRESH_TOKEN_KEY),
  };
}

export function storeTokens(accessToken: string, refreshToken: string): void {
  localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
  localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
}

export function clearTokens(): void {
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
}

let inFlightRefresh: Promise<string | null> | null = null;
let onSessionExpired: (() => void) | null = null;

export function setSessionExpiredHandler(handler: () => void): void {
  onSessionExpired = handler;
}

async function tryRefreshAccessToken(): Promise<string | null> {
  if (inFlightRefresh) {
    return inFlightRefresh;
  }

  inFlightRefresh = (async () => {
    const { refreshToken } = getStoredTokens();
    if (!refreshToken) {
      return null;
    }

    try {
      const res = await fetch(`${API_BASE}/api/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      });

      if (!res.ok) {
        clearTokens();
        onSessionExpired?.();
        return null;
      }

      const data = (await res.json()) as AuthResponse;
      storeTokens(data.accessToken, data.refreshToken);
      return data.accessToken;
    } catch {
      return null;
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as ApiErrorPayload;
    if (body?.error?.code && body?.error?.message) {
      return new ApiError(res.status, body.error.code, body.error.message, body.error.details);
    }
  } catch {
    // Non-JSON error body
  }
  return new ApiError(res.status, 'HTTP_ERROR', `Request failed with status ${res.status}`);
}

export interface ApiRequestResult<T> {
  data: T;
  headers: Headers;
}

export async function apiFetchWithHeaders<T>(
  path: string,
  options: RequestInit & { skipAuthRefresh?: boolean } = {},
): Promise<ApiRequestResult<T>> {
  const { skipAuthRefresh = false, ...fetchOptions } = options;
  const { accessToken } = getStoredTokens();

  const headers = new Headers(fetchOptions.headers);
  if (accessToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${accessToken}`);
  }
  if (
    fetchOptions.body &&
    !(fetchOptions.body instanceof FormData) &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }

  let res = await fetch(`${API_BASE}${path}`, { ...fetchOptions, headers });

  if (res.status === 401 && !skipAuthRefresh) {
    const newAccessToken = await tryRefreshAccessToken();
    if (newAccessToken) {
      headers.set('Authorization', `Bearer ${newAccessToken}`);
      res = await fetch(`${API_BASE}${path}`, { ...fetchOptions, headers });
    }
  }

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  if (res.status === 204) {
    return { data: undefined as T, headers: res.headers };
  }

  const data = (await res.json()) as T;
  return { data, headers: res.headers };
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { skipAuthRefresh?: boolean } = {},
): Promise<T> {
  const { data } = await apiFetchWithHeaders<T>(path, options);
  return data;
}

export interface SseEvent {
  event: string;
  data: unknown;
}

/**
 * Streams POST-based Server-Sent Events using fetch + ReadableStream
 * (native EventSource only supports GET and cannot attach Bearer headers).
 */
export async function streamSsePost(
  path: string,
  body: unknown,
  handlers: {
    onEvent: (event: SseEvent) => void;
    signal?: AbortSignal;
  },
): Promise<void> {
  const { accessToken } = getStoredTokens();
  const headers = new Headers({
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  });
  if (accessToken) {
    headers.set('Authorization', `Bearer ${accessToken}`);
  }

  let res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: handlers.signal,
  });

  if (res.status === 401) {
    const refreshed = await tryRefreshAccessToken();
    if (refreshed) {
      headers.set('Authorization', `Bearer ${refreshed}`);
      res = await fetch(`${API_BASE}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: handlers.signal,
      });
    }
  }

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  if (!res.body) {
    throw new ApiError(500, 'STREAM_UNAVAILABLE', 'Response body stream is missing');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const emitFrame = (frame: string) => {
    if (!frame.trim()) {
      return;
    }
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (dataLines.length > 0) {
      const raw = dataLines.join('\n');
      try {
        handlers.onEvent({ event: eventName, data: JSON.parse(raw) as unknown });
      } catch {
        handlers.onEvent({ event: eventName, data: raw });
      }
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      break;
    }

    buffer += decoder.decode(value, { stream: true }).replaceAll('\r\n', '\n');
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';

    for (const frame of frames) {
      emitFrame(frame);
    }
  }

  // Flush any trailing SSE frame sent right before stream EOF without \n\n.
  if (buffer.trim()) {
    emitFrame(buffer);
  }
}
