"use client";

import { useRef, useState } from "react";
import { buildHeaders, readChatSseStream } from "@/lib/api";
import type { GenieMeta } from "@/lib/types";

interface ChatMessageItem {
  id: string;
  role: "user" | "assistant";
  text: string;
  meta?: GenieMeta;
}

const SAMPLE_PROMPTS = [
  "something nice",
  "make it two",
  "order something spicy under 300 in 30 minutes, no peanuts",
  "order from Spice House 7, whatever they recommend",
  "order 10 paneer biryanis for the office",
];

interface ChatTabProps {
  token: string | null;
  authMode: "bearer" | "cookie";
  onCartOrOrderChanged: () => void;
}

export function ChatTab({
  token,
  authMode,
  onCartOrOrderChanged,
}: ChatTabProps) {
  const [sessionId, setSessionId] = useState(() => `web_${Date.now()}`);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<GenieMeta["pending_confirmation"]>(null);
  const [needsReconfirm, setNeedsReconfirm] = useState(false);
  const [showTraces, setShowTraces] = useState(true);
  const logRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = () => {
    requestAnimationFrame(() => {
      if (logRef.current) {
        logRef.current.scrollTop = logRef.current.scrollHeight;
      }
    });
  };

  const sendTurn = async (text: string, action?: "confirm" | "cancel") => {
    if (streaming) return;
    if (!action && !text.trim()) return;

    setError(null);
    setStreaming(true);

    const userMsg: ChatMessageItem = {
      id: `u_${Date.now()}`,
      role: "user",
      text: action === "confirm" ? "yes (Confirm button)" : action === "cancel" ? "cancel (Cancel button)" : text.trim(),
    };
    const nextHistory = [...messages, userMsg];
    const assistantId = `a_${Date.now()}`;
    setMessages([
      ...nextHistory,
      { id: assistantId, role: "assistant", text: "" },
    ]);
    if (!action) setInput("");
    scrollToBottom();

    try {
      const uiMessages = nextHistory.map((m) => ({
        id: m.id,
        role: m.role,
        parts: [{ type: "text", text: m.text }],
      }));

      const res = await fetch("/api/chat", {
        method: "POST",
        credentials: "include",
        headers: buildHeaders(token, authMode, {
          "Content-Type": "application/json",
        }),
        body: JSON.stringify({
          session_id: sessionId,
          messages: uiMessages,
          ...(action ? { action } : {}),
        }),
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: { code?: string; message?: string };
        } | null;
        const msg = body?.error
          ? `${body.error.code}: ${body.error.message}`
          : `HTTP ${res.status}`;
        setError(msg);
        setMessages((prev) => prev.filter((m) => m.id !== assistantId));
        return;
      }

      let accText = "";
      let capturedMeta: GenieMeta | undefined;

      await readChatSseStream(res, {
        onTextDelta: (delta) => {
          accText += delta;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId ? { ...m, text: accText } : m
            )
          );
          scrollToBottom();
        },
        onMeta: (rawMeta) => {
          capturedMeta = rawMeta as unknown as GenieMeta;
          setPending(capturedMeta.pending_confirmation ?? null);
          setNeedsReconfirm(Boolean(capturedMeta.needs_reconfirmation));
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId ? { ...m, meta: capturedMeta } : m
            )
          );
          if (
            capturedMeta.order_placed ||
            capturedMeta.tool_calls?.some((t) =>
              ["add_to_cart", "preview_order", "place_order", "cancel_order"].includes(
                t.toolName
              )
            )
          ) {
            onCartOrOrderChanged();
          }
        },
        onError: (errText) => {
          setError(errText);
        },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Stream failed.");
    } finally {
      setStreaming(false);
      scrollToBottom();
    }
  };

  const resetChat = () => {
    setMessages([]);
    setPending(null);
    setNeedsReconfirm(false);
    setError(null);
    setSessionId(`web_${Date.now()}`);
  };

  return (
    <div className="card">
      <div className="between" style={{ marginBottom: 10 }}>
        <div>
          <h2 className="card-title" style={{ margin: 0 }}>
            Genie Agent Chat
          </h2>
          <div className="muted">
            Streams from <span className="mono">POST /api/chat</span> via MCP client ·
            Session <span className="mono">{sessionId}</span>
          </div>
        </div>
        <div className="row">
          <label className="row muted" style={{ cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={showTraces}
              onChange={(e) => setShowTraces(e.target.checked)}
            />
            Show tool traces
          </label>
          <button className="btn btn-sm" onClick={resetChat}>
            New Session
          </button>
        </div>
      </div>

      <div className="chip-group" style={{ marginBottom: 10 }}>
        {SAMPLE_PROMPTS.map((p) => (
          <button
            key={p}
            type="button"
            className="chip"
            disabled={streaming}
            onClick={() => sendTurn(p)}
          >
            {p}
          </button>
        ))}
      </div>

      {error && (
        <div className="alert alert-error">
          <strong>Error:</strong> {error}
          <div className="muted" style={{ marginTop: 4 }}>
            Note: Live chat requires <code>LLM_PROVIDER</code>,{" "}
            <code>LLM_MODEL</code>, and your provider API key in{" "}
            <code>backend/.env.local</code>.
          </div>
        </div>
      )}

      {pending && (
        <div className={`alert ${needsReconfirm ? "alert-warn" : "alert-info"}`}>
          <div className="between">
            <div>
              <strong>
                {needsReconfirm
                  ? `Re-confirmation required (> ₹2000)`
                  : `Pending order confirmation`}
              </strong>{" "}
              — ₹{pending.total} ·{" "}
              <span className="mono">{pending.confirmation_id}</span>
            </div>
            <div className="row">
              <button
                className="btn btn-success btn-sm"
                disabled={streaming}
                onClick={() => sendTurn("", "confirm")}
              >
                Confirm Order
              </button>
              <button
                className="btn btn-danger btn-sm"
                disabled={streaming}
                onClick={() => sendTurn("", "cancel")}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="chat-log" ref={logRef}>
        {messages.length === 0 ? (
          <div className="empty-state">
            Ask Genie to find food, test safety rules, or click a sample prompt above.
          </div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className={`bubble ${
                m.role === "user" ? "bubble-user" : "bubble-assistant"
              }`}
            >
              <div>{m.text || (streaming ? "..." : "")}</div>
              {showTraces && m.meta && (
                <div className="trace-box">
                  <div className="row muted">
                    <span>{m.meta.latency_ms} ms</span>
                    <span>·</span>
                    <span>
                      tokens {m.meta.usage.input_tokens} in /{" "}
                      {m.meta.usage.output_tokens} out
                    </span>
                    <span>·</span>
                    <span>{m.meta.tool_calls.length} tool call(s)</span>
                  </div>
                  {m.meta.tool_calls.map((tc, idx) => (
                    <details key={idx} style={{ marginTop: 4 }}>
                      <summary className="mono" style={{ cursor: "pointer" }}>
                        {tc.isError ? "ERR " : "OK "}
                        {tc.toolName}
                      </summary>
                      <pre className="code-block">
                        {JSON.stringify(
                          { input: tc.input, output: tc.output },
                          null,
                          2
                        )}
                      </pre>
                    </details>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          sendTurn(input);
        }}
      >
        <input
          className="input"
          style={{ flex: 1 }}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder='Ask Genie... (or reply "yes" / "haan" to confirm)'
          disabled={streaming}
        />
        <button
          type="submit"
          className="btn btn-primary"
          disabled={streaming || !input.trim()}
        >
          {streaming ? "Thinking..." : "Send"}
        </button>
      </form>
    </div>
  );
}
