import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Check, Copy, Send, Square, Trash2, Wrench } from 'lucide-react';
import { ApiError, streamSsePost } from '../lib/api';
import { Badge } from '../components/Badge';
import { ErrorBanner } from '../components/StateViews';

interface ToolTrace {
  name: string;
  summary?: string;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  tools: ToolTrace[];
  isStreaming?: boolean;
  isMock?: boolean;
  failed?: boolean;
}

const SUGGESTIONS = [
  'Which SKUs are currently low on stock?',
  'Check recent orders and their statuses',
  'Show the most recent audit logs',
];

function renderInlineMarkdown(line: string): ReactNode[] {
  // Negative lookbehind/lookahead prevents intra-word underscores (like GEMINI_MOCK_MODE)
  // from being treated as italic delimiters.
  const parts = line.split(
    /(\*\*[^*\n]+\*\*|`[^`\n]+`|(?<!\w)_[^_\n]+_(?!\w)|(?<!\*)\*[^*\n]+\*(?!\*))/g,
  );
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={idx} className="font-semibold text-slate-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={idx} className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px] text-slate-800">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (
      (part.startsWith('_') && part.endsWith('_') && part.length > 2) ||
      (part.startsWith('*') && part.endsWith('*') && part.length > 2)
    ) {
      return (
        <em key={idx} className="italic text-slate-600">
          {part.slice(1, -1)}
        </em>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function FormattedText({ text }: { text: string }) {
  const lines = text.split('\n');
  return (
    <div className="space-y-1 text-sm leading-relaxed text-slate-800">
      {lines.map((line, i) => {
        if (!line.trim()) {
          return <div key={i} className="h-1" />;
        }
        if (line.startsWith('- ')) {
          return (
            <div key={i} className="flex gap-2 pl-2">
              <span className="text-slate-400">•</span>
              <span>{renderInlineMarkdown(line.slice(2))}</span>
            </div>
          );
        }
        return <p key={i}>{renderInlineMarkdown(line)}</p>;
      })}
    </div>
  );
}

export function AssistantPage() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  async function copyMessage(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      // Clipboard API unavailable.
    }
  }

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: streaming ? 'auto' : 'smooth' });
  }, [messages, streaming]);

  // Abort any in-flight SSE stream if the user navigates away mid-response.
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  async function sendPrompt(promptText: string) {
    const trimmed = promptText.trim();
    if (!trimmed || streaming) return;

    setError(null);
    setInput('');

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      text: trimmed,
      tools: [],
    };
    const assistantId = crypto.randomUUID();
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: 'model',
      text: '',
      tools: [],
      isStreaming: true,
    };

    const history = messages
      .filter((m) => m.text.trim().length > 0)
      .slice(-10)
      .map((m) => ({ role: m.role, text: m.text.trim().slice(0, 4000) }));

    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamSsePost(
        '/api/ai/ops-assistant',
        { message: trimmed, history },
        {
          signal: controller.signal,
          onEvent: ({ event, data }) => {
            const payload = (typeof data === 'object' && data !== null ? data : {}) as Record<
              string,
              unknown
            >;

            if (event === 'tool_call') {
              const name = String(payload.name ?? 'tool');
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, tools: [...m.tools, { name }] } : m,
                ),
              );
            } else if (event === 'tool_result') {
              const name = String(payload.name ?? 'tool');
              const summary = String(payload.summary ?? '');
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== assistantId) return m;
                  const idx = m.tools.findIndex((t) => t.name === name && !t.summary);
                  if (idx === -1) return m;
                  const updated = [...m.tools];
                  updated[idx] = { name, summary };
                  return { ...m, tools: updated };
                }),
              );
            } else if (event === 'token') {
              const chunk = String(payload.text ?? '');
              setMessages((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, text: m.text + chunk } : m)),
              );
            } else if (event === 'done') {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? { ...m, isStreaming: false, isMock: Boolean(payload.isMock) }
                    : m,
                ),
              );
            } else if (event === 'error') {
              const code = String(payload.code ?? 'STREAM_ERROR');
              const message = String(payload.message ?? 'Streaming error');
              setError({ code, message });
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, isStreaming: false, failed: true } : m,
                ),
              );
            }
          },
        },
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        if (err instanceof ApiError) {
          setError({ code: err.code, message: err.message });
        } else {
          setError({ message: 'Failed to connect to Ops Assistant stream.' });
        }
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId ? { ...m, isStreaming: false, failed: true } : m,
          ),
        );
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, isStreaming: false } : m)),
      );
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void sendPrompt(input);
  }

  return (
    <div className="flex h-[calc(100vh-8.5rem)] flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">Ops Assistant</h1>
          <p className="mt-0.5 text-sm text-slate-600">
            Streaming SSE assistant backed by allowlisted read-only tools:{' '}
            <code className="font-mono text-xs">getLowStockProducts</code>,{' '}
            <code className="font-mono text-xs">getOrderStatus</code>,{' '}
            <code className="font-mono text-xs">getRecentAuditLogs</code>.
          </p>
        </div>
        {messages.length > 0 && !streaming ? (
          <button
            type="button"
            onClick={() => {
              setMessages([]);
              setError(null);
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear chat
          </button>
        ) : null}
      </div>

      {error ? (
        <ErrorBanner
          code={error.code}
          message={error.message}
          onDismiss={() => setError(null)}
        />
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white">
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {messages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <p className="text-sm font-semibold text-slate-900">Ask about live warehouse state</p>
              <p className="mt-1 max-w-md text-xs text-slate-500">
                Tool execution inherits your JWT role and IDOR permissions, so VIEWER accounts
                cannot query audit logs or other users&apos; orders through the assistant.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {SUGGESTIONS.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => void sendPrompt(suggestion)}
                    className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-2xl rounded-lg px-4 py-3 ${
                    msg.role === 'user'
                      ? 'bg-slate-900 text-sm text-white'
                      : 'border border-slate-200 bg-slate-50 text-slate-900'
                  }`}
                >
                  {msg.role === 'model' && msg.tools.length > 0 ? (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {msg.tools.map((tool, idx) => (
                        <Badge key={`${tool.name}-${idx}`} tone="blue">
                          <Wrench className="mr-1 h-3 w-3" />
                          <span className="font-mono">{tool.name}</span>
                          {tool.summary ? <span className="ml-1 opacity-75">· {tool.summary}</span> : null}
                        </Badge>
                      ))}
                    </div>
                  ) : null}

                  {msg.role === 'user' ? (
                    <span>{msg.text}</span>
                  ) : msg.text ? (
                    <FormattedText text={msg.text} />
                  ) : msg.isStreaming ? (
                    <span className="text-xs text-slate-500">Calling allowlisted tools...</span>
                  ) : msg.failed ? (
                    <span className="text-xs text-red-700">Assistant request failed.</span>
                  ) : (
                    <span className="text-xs text-slate-400">Stream stopped.</span>
                  )}

                  {msg.role === 'model' && msg.isStreaming ? (
                    <span className="ml-1 inline-block h-3.5 w-1.5 animate-pulse bg-slate-400 align-middle" />
                  ) : msg.role === 'model' && msg.isMock !== undefined ? (
                    <div className="mt-2 flex items-center justify-end gap-2">
                      {msg.text ? (
                        <button
                          type="button"
                          onClick={() => void copyMessage(msg.id, msg.text)}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
                        >
                          {copiedId === msg.id ? (
                            <>
                              <Check className="h-3 w-3" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              Copy
                            </>
                          )}
                        </button>
                      ) : null}
                      <Badge tone={msg.isMock ? 'amber' : 'emerald'}>
                        {msg.isMock ? 'Mock Mode' : 'Live Gemini'}
                      </Badge>
                    </div>
                  ) : null}
                </div>
              </div>
            ))
          )}
          <div ref={endRef} />
        </div>

        {messages.length > 0 && !streaming ? (
          <div className="no-scrollbar flex gap-1.5 overflow-x-auto border-t border-slate-100 bg-slate-50/70 px-3 py-2">
            {SUGGESTIONS.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                onClick={() => void sendPrompt(suggestion)}
                className="shrink-0 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
              >
                {suggestion}
              </button>
            ))}
          </div>
        ) : null}

        <form
          onSubmit={handleSubmit}
          className="flex items-center gap-2 border-t border-slate-200 bg-white p-3"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about low-stock SKUs, order status, or recent audit events..."
            className="flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900"
          />
          {streaming ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <Square className="h-3.5 w-3.5" />
              Stop
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
              Send
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
