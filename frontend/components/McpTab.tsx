"use client";

import { useState } from "react";

interface McpTabProps {
  token: string | null;
}

export function McpTab({ token }: McpTabProps) {
  const [toolName, setToolName] = useState("search_restaurants");
  const [toolArgs, setToolArgs] = useState('{\n  "max_price": 400\n}');
  const [busy, setBusy] = useState(false);
  const [responseText, setResponseText] = useState<string>("");
  const [statusLine, setStatusLine] = useState<string | null>(null);

  const callMcp = async (method: string, params?: Record<string, unknown>) => {
    setBusy(true);
    setStatusLine(null);
    try {
      const res = await fetch("/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Date.now(),
          method,
          ...(params ? { params } : {}),
        }),
      });
      setStatusLine(`HTTP ${res.status} ${res.statusText}`);
      const text = await res.text();
      try {
        setResponseText(JSON.stringify(JSON.parse(text), null, 2));
      } catch {
        setResponseText(text);
      }
    } catch (err) {
      setStatusLine("Network Error");
      setResponseText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCallTool = async (e: React.FormEvent) => {
    e.preventDefault();
    let parsedArgs: Record<string, unknown> = {};
    try {
      parsedArgs = JSON.parse(toolArgs || "{}");
    } catch {
      setStatusLine("Invalid JSON arguments");
      return;
    }
    await callMcp("tools/call", { name: toolName, arguments: parsedArgs });
  };

  return (
    <div className="card">
      <div className="between" style={{ marginBottom: 10 }}>
        <div>
          <h2 className="card-title" style={{ margin: 0 }}>
            MCP Endpoint Tester (<span className="mono">/mcp</span>)
          </h2>
          <div className="muted">
            Sends Streamable HTTP JSON-RPC calls with your Bearer token.
          </div>
        </div>
        <div className="row">
          <button
            className="btn btn-sm"
            disabled={busy}
            onClick={() =>
              callMcp("initialize", {
                protocolVersion: "2025-11-25",
                capabilities: {},
                clientInfo: { name: "twiggy-web-tester", version: "1.0.0" },
              })
            }
          >
            initialize
          </button>
          <button
            className="btn btn-sm"
            disabled={busy}
            onClick={() => callMcp("tools/list")}
          >
            tools/list
          </button>
        </div>
      </div>

      {!token && (
        <div className="alert alert-warn">
          No Bearer token in memory — calls to <code>/mcp</code> should return{" "}
          <strong>401 Unauthorized</strong>.
        </div>
      )}

      <form onSubmit={handleCallTool} className="grid">
        <div className="grid grid-2">
          <div>
            <label className="label">Tool Name</label>
            <select
              className="select mono"
              value={toolName}
              onChange={(e) => {
                const name = e.target.value;
                setToolName(name);
                if (name === "search_restaurants") {
                  setToolArgs('{\n  "max_price": 400\n}');
                } else if (name === "get_menu") {
                  setToolArgs('{\n  "restaurant_id": "R001"\n}');
                } else if (name === "add_to_cart") {
                  setToolArgs('{\n  "dish_id": "D0001",\n  "quantity": 1\n}');
                } else if (name === "view_cart" || name === "preview_order") {
                  setToolArgs("{}");
                } else if (name === "place_order") {
                  setToolArgs('{\n  "confirmation_id": "cfm_..."\n}');
                } else {
                  setToolArgs('{\n  "order_id": "ord_..."\n}');
                }
              }}
            >
              <option value="search_restaurants">search_restaurants</option>
              <option value="get_menu">get_menu</option>
              <option value="add_to_cart">add_to_cart</option>
              <option value="view_cart">view_cart</option>
              <option value="preview_order">preview_order</option>
              <option value="place_order">place_order</option>
              <option value="track_order">track_order</option>
              <option value="cancel_order">cancel_order</option>
            </select>
          </div>
          <div style={{ display: "flex", alignItems: "flex-end" }}>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={busy}
            >
              {busy ? "Calling..." : "Call Tool (tools/call)"}
            </button>
          </div>
        </div>
        <div>
          <label className="label">Arguments (JSON)</label>
          <textarea
            className="textarea mono"
            rows={4}
            value={toolArgs}
            onChange={(e) => setToolArgs(e.target.value)}
          />
        </div>
      </form>

      {statusLine && (
        <div style={{ marginTop: 12 }}>
          <span className="badge badge-blue">{statusLine}</span>
          <pre className="code-block" style={{ maxHeight: 360 }}>
            {responseText}
          </pre>
        </div>
      )}
    </div>
  );
}
