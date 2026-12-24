import type { ApiErrorPayload, AuthResponse } from '../types/api';

export const API_BASE =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ?? '';

export function getApiDocsUrl(): string {
  return `${API_BASE}/api/docs`;
}

const CSRF_COOKIE_NAME = 'opspilot_csrf';
const AUTH_CHANNEL_NAME = 'opspilot-auth';

// Security design: access tokens live strictly in JS memory (never localStorage
// or sessionStorage). Refresh tokens live in an HttpOnly cookie set by the backend.
let memoryAccessToken: string | null = null;
let memoryCsrfToken: string | null = null;
let inFlightRefresh: Promise<string | null> | null = null;
let onSessionExpired: (() => void) | null = null;
let lastRefreshedAt = 0;

export type AuthBroadcastMessage =
  | { type: 'token_refreshed'; accessToken: string; csrfToken: string }
  | { type: 'signed_out' };

let authChannel: BroadcastChannel | null = null;
function getAuthChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') {
    return null;
  }
  if (!authChannel) {
    authChannel = new BroadcastChannel(AUTH_CHANNEL_NAME);
  }
  return authChannel;
}

export function subscribeAuthBroadcast(
  handler: (message: AuthBroadcastMessage) => void,
): () => void {
  const channel = getAuthChannel();
  if (!channel) {
    return () => undefined;
  }
  const listener = (event: MessageEvent<AuthBroadcastMessage>) => {
    handler(event.data);
  };
  channel.addEventListener('message', listener);
  return () => channel.removeEventListener('message', listener);
}

export function setAuthTokens(accessToken: string, csrfToken: string, broadcast = true): void {
  memoryAccessToken = accessToken;
  memoryCsrfToken = csrfToken;
  lastRefreshedAt = Date.now();
  if (broadcast) {
    getAuthChannel()?.postMessage({
      type: 'token_refreshed',
      accessToken,
      csrfToken,
    } satisfies AuthBroadcastMessage);
  }
}

export function clearAuthTokens(broadcast = true): void {
  memoryAccessToken = null;
  memoryCsrfToken = null;
  if (broadcast) {
    getAuthChannel()?.postMessage({ type: 'signed_out' } satisfies AuthBroadcastMessage);
  }
}

export function getAccessToken(): string | null {
  return memoryAccessToken;
}

export function readCsrfToken(): string | null {
  if (typeof document !== 'undefined') {
    const match = document.cookie
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${CSRF_COOKIE_NAME}=`));
    if (match) {
      const value = match.slice(CSRF_COOKIE_NAME.length + 1);
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return memoryCsrfToken;
}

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

export function setSessionExpiredHandler(handler: () => void): void {
  onSessionExpired = handler;
}

async function performRefreshRequest(attempt = 0): Promise<string | null> {
  const csrfToken = readCsrfToken();
  if (!csrfToken) {
    return null;
  }

  try {
    const res = await fetch(`${API_BASE}/api/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'X-CSRF-Token': csrfToken,
      },
    });

    if (res.status === 409) {
      // Another tab just rotated the cookie inside the server grace window;
      // wait briefly and retry once using the updated cookie or broadcast token.
      // Never clear auth tokens on 409 so we do not falsely sign out the winning tab.
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (memoryAccessToken && Date.now() - lastRefreshedAt < 5000) {
          return memoryAccessToken;
        }
        return performRefreshRequest(1);
      }
      return memoryAccessToken && Date.now() - lastRefreshedAt < 5000
        ? memoryAccessToken
        : null;
    }

    if (!res.ok) {
      clearAuthTokens();
      onSessionExpired?.();
      return null;
    }

    const data = (await res.json()) as AuthResponse;
    setAuthTokens(data.accessToken, data.csrfToken);
    return data.accessToken;
  } catch {
    return null;
  }
}

/**
 * Coordinates refresh calls both within one tab (single-flight Promise) and
 * across tabs (Web Locks API + BroadcastChannel) so concurrent tabs never race
 * each other into false refresh-token reuse revocation.
 */
export async function tryRefreshAccessToken(): Promise<string | null> {
  if (inFlightRefresh) {
    return inFlightRefresh;
  }

  const run = async (): Promise<string | null> => {
    const tokenBeforeLock = memoryAccessToken;
    const timestampBeforeLock = lastRefreshedAt;

    const executeLocked = async (): Promise<string | null> => {
      // Another tab may have refreshed and broadcast a newer token while waiting for the lock.
      if (
        memoryAccessToken &&
        (memoryAccessToken !== tokenBeforeLock || lastRefreshedAt > timestampBeforeLock)
      ) {
        return memoryAccessToken;
      }
      return performRefreshRequest(0);
    };

    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      return navigator.locks.request('opspilot-auth-refresh', executeLocked);
    }
    return executeLocked();
  };

  inFlightRefresh = run().finally(() => {
    inFlightRefresh = null;
  });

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
  options: RequestInit & { skipAuthRefresh?: boolean; includeCsrf?: boolean } = {},
): Promise<ApiRequestResult<T>> {
  const { skipAuthRefresh = false, includeCsrf = false, ...fetchOptions } = options;

  const headers = new Headers(fetchOptions.headers);
  if (memoryAccessToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${memoryAccessToken}`);
  }
  if (includeCsrf) {
    const csrf = readCsrfToken();
    if (csrf) {
      headers.set('X-CSRF-Token', csrf);
    }
  }
  if (
    fetchOptions.body &&
    !(fetchOptions.body instanceof FormData) &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }

  let res = await fetch(`${API_BASE}${path}`, {
    ...fetchOptions,
    credentials: 'include',
    headers,
  });

  if (res.status === 401 && !skipAuthRefresh) {
    const newAccessToken = await tryRefreshAccessToken();
    if (newAccessToken) {
      headers.set('Authorization', `Bearer ${newAccessToken}`);
      res = await fetch(`${API_BASE}${path}`, {
        ...fetchOptions,
        credentials: 'include',
        headers,
      });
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
  options: RequestInit & { skipAuthRefresh?: boolean; includeCsrf?: boolean } = {},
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
  const headers = new Headers({
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  });
  if (memoryAccessToken) {
    headers.set('Authorization', `Bearer ${memoryAccessToken}`);
  }

  let res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    credentials: 'include',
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
        credentials: 'include',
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

  if (buffer.trim()) {
    emitFrame(buffer);
  }
}
