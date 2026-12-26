const SENSITIVE_KEY_PATTERN =
  /password|secret|token|authorization|cookie(?!Secure$|SameSite$)|api[-_]?key|database[-_]?url|dsn|csrf|credential/i;

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 6) {
    return '[TRUNCATED]';
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      ...(process.env.NODE_ENV !== 'production' && value.stack ? { stack: value.stack } : {}),
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY_PATTERN.test(k) ? '[REDACTED]' : redactValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

type LogLevel = 'info' | 'warn' | 'error';

function emit(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
  const safeMeta = meta ? (redactValue(meta) as Record<string, unknown>) : undefined;
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...(safeMeta ? { meta: safeMeta } : {}),
  };

  const line =
    process.env.NODE_ENV === 'production'
      ? JSON.stringify(entry)
      : `[${level}] ${message}${safeMeta ? ` ${JSON.stringify(safeMeta)}` : ''}`;

  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  info(message: string, meta?: Record<string, unknown>): void {
    emit('info', message, meta);
  },
  warn(message: string, meta?: Record<string, unknown>): void {
    emit('warn', message, meta);
  },
  error(message: string, meta?: Record<string, unknown>): void {
    emit('error', message, meta);
  },
};

export { redactValue };
