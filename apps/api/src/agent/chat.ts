import { createMCPClient } from "@ai-sdk/mcp";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  isStepCount,
  streamText,
  toUIMessageStream,
  type LanguageModel,
  type ToolSet,
  type UIMessage,
} from "ai";
import { CHAT_MCP_TOKEN_TTL_MS, normalizeAllergens } from "@/lib/domain";
import { getMaxChatToolSteps } from "@/lib/env";
import { getProfile, issueAuthToken, revokeToken } from "@/services/auth";
import {
  getChatSession,
  mergeSessionConstraints,
  saveChatSession,
} from "@/services/chat-sessions";
import { cancelConfirmation } from "@/services/orders";
import type { SessionConstraints } from "@/db/schema";
import { extractSessionConstraints, isClearConfirmation } from "./constraints";
import { resolveModelFromEnv } from "./model";
import { buildGenieInstructions } from "./prompt";

export interface GenieToolTrace {
  toolName: string;
  input: unknown;
  output?: unknown;
  isError?: boolean;
}

export interface GenieTurnMetadata {
  session_id: string;
  latency_ms: number;
  tool_calls: GenieToolTrace[];
  usage: {
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
  };
  pending_confirmation: {
    confirmation_id: string;
    total: number;
    is_reconfirmation: boolean;
  } | null;
  order_placed: Record<string, unknown> | null;
  needs_reconfirmation: boolean;
}

function getLastUserText(messages: UIMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role === "user") {
      return msg.parts
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join("\n")
        .trim();
    }
  }
  return "";
}

function parseMcpToolOutput(raw: unknown): {
  parsed: Record<string, unknown> | null;
  isError: boolean;
} {
  if (!raw || typeof raw !== "object") return { parsed: null, isError: false };
  const obj = raw as Record<string, unknown>;
  const isError = obj.isError === true;
  if (obj.structuredContent && typeof obj.structuredContent === "object") {
    return {
      parsed: obj.structuredContent as Record<string, unknown>,
      isError,
    };
  }
  if (Array.isArray(obj.content)) {
    const textPart = obj.content.find(
      (c): c is { type: string; text: string } =>
        Boolean(c && typeof c === "object" && (c as { type?: string }).type === "text")
    );
    if (textPart && typeof textPart.text === "string") {
      try {
        return {
          parsed: JSON.parse(textPart.text) as Record<string, unknown>,
          isError,
        };
      } catch {
        return { parsed: { text: textPart.text }, isError };
      }
    }
  }
  return { parsed: obj, isError };
}

function resolveMcpUrl(reqUrl: string): string {
  const configured = process.env.INTERNAL_MCP_URL?.trim();
  if (configured) return configured;
  const url = new URL(reqUrl);
  return `${url.origin}/mcp`;
}

function writeTextMessageStream(
  writer: {
    write: (chunk: Record<string, unknown>) => void;
  },
  text: string,
  meta: GenieTurnMetadata
) {
  const textId = `txt_${Date.now()}`;
  writer.write({ type: "start" });
  writer.write({ type: "text-start", id: textId });
  writer.write({ type: "text-delta", id: textId, delta: text });
  writer.write({ type: "text-end", id: textId });
  writer.write({ type: "data-genie", data: meta });
  writer.write({ type: "finish" });
}

function logTurn(
  userId: string,
  meta: GenieTurnMetadata,
  extra?: Record<string, unknown>
) {
  console.info(
    JSON.stringify({
      event: "genie_chat_turn",
      user_id: userId,
      session_id: meta.session_id,
      latency_ms: meta.latency_ms,
      tool_call_count: meta.tool_calls.length,
      tool_names: meta.tool_calls.map((t) => t.toolName),
      input_tokens: meta.usage.input_tokens,
      output_tokens: meta.usage.output_tokens,
      total_tokens: meta.usage.total_tokens,
      pending_confirmation_id: meta.pending_confirmation?.confirmation_id ?? null,
      needs_reconfirmation: meta.needs_reconfirmation,
      ...(extra ?? {}),
    })
  );
}

/**
 * Wraps MCP tools so:
 * 1. `place_order` is NEVER exposed to the model.
 * 2. Session constraints (extra allergens, maxTotal, maxEta, spice) are merged
 *    into tool calls in code (never weakening profile/session restrictions).
 * 3. `preview_order` captures the confirmation_id server-side.
 */
function wrapMcpToolsForAgent(
  mcpTools: ToolSet,
  state: {
    constraints: SessionConstraints;
    traces: GenieToolTrace[];
    capturedPreview: { confirmation_id: string; total: number; requires_reconfirmation: boolean } | null;
  }
): ToolSet {
  const wrapped: ToolSet = {};

  for (const [name, original] of Object.entries(mcpTools)) {
    // Hard safety guarantee: model NEVER receives place_order
    if (name === "place_order") continue;
    if (!original.execute) continue;

    const origExecute = original.execute;

    wrapped[name] = {
      ...original,
      execute: async (input: unknown, options) => {
        const args =
          input && typeof input === "object"
            ? { ...(input as Record<string, unknown>) }
            : {};

        // Merge session-level allergen exclusions (can only add)
        if (
          state.constraints.extraExcludedAllergens?.length &&
          (name === "search_restaurants" ||
            name === "get_menu" ||
            name === "add_to_cart" ||
            name === "view_cart" ||
            name === "preview_order")
        ) {
          const existing = Array.isArray(args.exclude_allergens)
            ? (args.exclude_allergens as string[])
            : [];
          args.exclude_allergens = normalizeAllergens([
            ...existing,
            ...state.constraints.extraExcludedAllergens,
          ]);
        }

        // Enforce session max_total / max_eta constraints in code on preview_order
        if (name === "preview_order") {
          if (state.constraints.maxTotal !== undefined) {
            const reqMax =
              typeof args.max_total === "number" ? args.max_total : undefined;
            args.max_total =
              reqMax !== undefined
                ? Math.min(reqMax, state.constraints.maxTotal)
                : state.constraints.maxTotal;
          }
          if (state.constraints.maxEta !== undefined) {
            const reqEta =
              typeof args.max_eta === "number" ? args.max_eta : undefined;
            args.max_eta =
              reqEta !== undefined
                ? Math.min(reqEta, state.constraints.maxEta)
                : state.constraints.maxEta;
          }
        }

        // Also tighten search_restaurants filters with active session constraints
        if (name === "search_restaurants") {
          if (state.constraints.maxTotal !== undefined && args.max_price === undefined) {
            args.max_price = state.constraints.maxTotal;
          }
          if (state.constraints.maxEta !== undefined && args.max_eta === undefined) {
            args.max_eta = state.constraints.maxEta;
          }
          if (state.constraints.maxSpice !== undefined && args.max_spice === undefined) {
            args.max_spice = state.constraints.maxSpice;
          }
          if (state.constraints.minSpice !== undefined && args.spice === undefined) {
            args.spice = state.constraints.minSpice;
          }
        }

        const rawResult = await origExecute(args, options);
        const { parsed, isError } = parseMcpToolOutput(rawResult);

        state.traces.push({
          toolName: name,
          input: args,
          output: parsed ?? rawResult,
          isError,
        });

        if (
          name === "preview_order" &&
          !isError &&
          parsed &&
          typeof parsed.confirmation_id === "string"
        ) {
          state.capturedPreview = {
            confirmation_id: parsed.confirmation_id,
            total: typeof parsed.total === "number" ? parsed.total : 0,
            requires_reconfirmation: parsed.requires_reconfirmation === true,
          };
        }

        return rawResult;
      },
    };
  }

  return wrapped;
}

export async function handleChatRequest(params: {
  userId: string;
  sessionId: string;
  messages: UIMessage[];
  action?: "confirm" | "cancel";
  reqUrl: string;
  mcpUrl?: string;
  mcpFetch?: typeof fetch;
  modelOverride?: LanguageModel;
}): Promise<Response> {
  const startedAt = Date.now();
  const { userId, sessionId, messages, action } = params;
  const profile = await getProfile(userId);
  const session = await getChatSession(userId, sessionId);
  const lastUserText = getLastUserText(messages);

  // Issue a short-lived bearer token so Genie connects to our own /mcp as a client
  const mcpToken = await issueAuthToken(userId, CHAT_MCP_TOKEN_TTL_MS);
  const mcpUrl = params.mcpUrl ?? resolveMcpUrl(params.reqUrl);

  const openMcpClient = async () =>
    createMCPClient({
      name: "twiggy-genie-agent",
      transport: {
        type: "http",
        url: mcpUrl,
        headers: {
          Authorization: `Bearer ${mcpToken.token}`,
        },
        ...(params.mcpFetch ? { fetch: params.mcpFetch } : {}),
      },
    });

  // Case A: Explicit confirm button press OR clear yes ("yes", "confirm", "haan")
  // when there is a server-side pending confirmation.
  const userConfirmed =
    session.pendingConfirmationId !== null &&
    (action === "confirm" || (action !== "cancel" && isClearConfirmation(lastUserText)));

  if (userConfirmed && session.pendingConfirmationId) {
    const confirmationId = session.pendingConfirmationId;
    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        let client: Awaited<ReturnType<typeof createMCPClient>> | null = null;
        const traces: GenieToolTrace[] = [];
        try {
          client = await openMcpClient();
          const tools = await client.tools();
          const placeTool = tools["place_order"];
          if (!placeTool || !placeTool.execute) {
            throw new Error("MCP place_order tool is unavailable.");
          }

          const rawResult = await placeTool.execute(
            { confirmation_id: confirmationId },
            { toolCallId: `srv_confirm_${Date.now()}`, messages: [], context: {} }
          );
          const { parsed, isError } = parseMcpToolOutput(rawResult);
          traces.push({
            toolName: "place_order",
            input: { confirmation_id: confirmationId },
            output: parsed ?? rawResult,
            isError,
          });

          if (isError) {
            await saveChatSession({
              userId,
              sessionKey: sessionId,
              pendingConfirmationId: null,
              pendingTotal: null,
              pendingIsReconfirmation: false,
              constraints: session.constraints,
            });
            const errObj = (parsed?.error ?? {}) as { message?: string };
            const text =
              errObj.message ??
              "Could not place the order with that confirmation. Please preview your order again.";
            const meta: GenieTurnMetadata = {
              session_id: sessionId,
              latency_ms: Date.now() - startedAt,
              tool_calls: traces,
              usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
              pending_confirmation: null,
              order_placed: null,
              needs_reconfirmation: false,
            };
            logTurn(userId, meta, { server_handled: "confirm_error" });
            writeTextMessageStream(
              writer as unknown as { write: (c: Record<string, unknown>) => void },
              text,
              meta
            );
            return;
          }

          if (parsed?.status === "NEEDS_RECONFIRMATION") {
            const newId = String(parsed.reconfirmation_id ?? "");
            const total =
              typeof parsed.total === "number" ? parsed.total : (session.pendingTotal ?? 0);
            await saveChatSession({
              userId,
              sessionKey: sessionId,
              pendingConfirmationId: newId || null,
              pendingTotal: total,
              pendingIsReconfirmation: true,
              constraints: session.constraints,
            });
            const text = `Your order total is ₹${total}, which is above ₹2000. Please confirm one more time to place this order (reply "yes" or press Confirm).`;
            const meta: GenieTurnMetadata = {
              session_id: sessionId,
              latency_ms: Date.now() - startedAt,
              tool_calls: traces,
              usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
              pending_confirmation: newId
                ? { confirmation_id: newId, total, is_reconfirmation: true }
                : null,
              order_placed: null,
              needs_reconfirmation: true,
            };
            logTurn(userId, meta, { server_handled: "needs_reconfirmation" });
            writeTextMessageStream(
              writer as unknown as { write: (c: Record<string, unknown>) => void },
              text,
              meta
            );
            return;
          }

          const order = (parsed?.order ?? null) as Record<string, unknown> | null;
          await saveChatSession({
            userId,
            sessionKey: sessionId,
            pendingConfirmationId: null,
            pendingTotal: null,
            pendingIsReconfirmation: false,
            constraints: session.constraints,
          });
          const orderId = order ? String(order.order_id ?? "") : "";
          const restName = order ? String(order.restaurant_name ?? "") : "";
          const total = order ? String(order.total ?? "") : "";
          const eta = order ? String(order.eta_minutes ?? "") : "";
          const address = order ? String(order.address ?? "") : "";
          const text = order
            ? `Order placed! Order ID: ${orderId} from ${restName} — Total ₹${total}, ETA ${eta} min, delivering to ${address}.`
            : "Order placed!";
          const meta: GenieTurnMetadata = {
            session_id: sessionId,
            latency_ms: Date.now() - startedAt,
            tool_calls: traces,
            usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
            pending_confirmation: null,
            order_placed: order,
            needs_reconfirmation: false,
          };
          logTurn(userId, meta, { server_handled: "order_placed" });
          writeTextMessageStream(
            writer as unknown as { write: (c: Record<string, unknown>) => void },
            text,
            meta
          );
        } finally {
          if (client) await client.close().catch(() => {});
          await revokeToken(mcpToken.token).catch(() => {});
        }
      },
    });
    return createUIMessageStreamResponse({ stream });
  }

  // Case B: Any non-confirmation message (or explicit cancel) cancels any pending confirmation!
  let pendingConfirmationCleared = false;
  if (session.pendingConfirmationId) {
    await cancelConfirmation(userId, session.pendingConfirmationId);
    pendingConfirmationCleared = true;
  }

  // Explicit cancel action — respond immediately without calling the model
  if (action === "cancel") {
    await saveChatSession({
      userId,
      sessionKey: sessionId,
      pendingConfirmationId: null,
      pendingTotal: null,
      pendingIsReconfirmation: false,
      constraints: session.constraints,
    });
    await revokeToken(mcpToken.token).catch(() => {});
    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        const meta: GenieTurnMetadata = {
          session_id: sessionId,
          latency_ms: Date.now() - startedAt,
          tool_calls: [],
          usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
          pending_confirmation: null,
          order_placed: null,
          needs_reconfirmation: false,
        };
        logTurn(userId, meta, { server_handled: "cancelled" });
        writeTextMessageStream(
          writer as unknown as { write: (c: Record<string, unknown>) => void },
          pendingConfirmationCleared
            ? "Okay, I cancelled that pending order confirmation. What would you like to change?"
            : "There is no pending order confirmation to cancel.",
          meta
        );
      },
    });
    return createUIMessageStreamResponse({ stream });
  }

  // Merge newly stated session constraints (can only tighten!)
  const extracted = extractSessionConstraints(lastUserText);
  const nextConstraints = mergeSessionConstraints(session.constraints, extracted);
  await saveChatSession({
    userId,
    sessionKey: sessionId,
    pendingConfirmationId: null,
    pendingTotal: null,
    pendingIsReconfirmation: false,
    constraints: nextConstraints,
  });

  const model = params.modelOverride ?? resolveModelFromEnv().model;
  const instructions = buildGenieInstructions(profile, nextConstraints);
  const maxSteps = getMaxChatToolSteps();

  const stream = createUIMessageStream({
    execute: async ({ writer }) => {
      let client: Awaited<ReturnType<typeof createMCPClient>> | null = null;
      const toolState: {
        constraints: SessionConstraints;
        traces: GenieToolTrace[];
        capturedPreview: {
          confirmation_id: string;
          total: number;
          requires_reconfirmation: boolean;
        } | null;
      } = {
        constraints: nextConstraints,
        traces: [],
        capturedPreview: null,
      };

      try {
        client = await openMcpClient();
        const rawTools = (await client.tools()) as ToolSet;
        const safeTools = wrapMcpToolsForAgent(rawTools, toolState);

        const modelMessages = await convertToModelMessages(messages, {
          tools: safeTools,
          ignoreIncompleteToolCalls: true,
        });

        const result = streamText({
          model,
          instructions,
          messages: modelMessages,
          tools: safeTools,
          stopWhen: isStepCount(maxSteps),
        });

        const uiStream = toUIMessageStream({
          stream: result.fullStream,
          tools: safeTools,
          sendFinish: false,
          onError: (err) =>
            err instanceof Error ? err.message : "Agent streaming error.",
        });

        writer.merge(uiStream);

        // Wait for stream completion so usage and captured preview are settled
        const usage = await result.totalUsage;
        const inputTokens = usage?.inputTokens ?? 0;
        const outputTokens = usage?.outputTokens ?? 0;
        const totalTokens = usage?.totalTokens ?? inputTokens + outputTokens;

        if (toolState.capturedPreview) {
          await saveChatSession({
            userId,
            sessionKey: sessionId,
            pendingConfirmationId: toolState.capturedPreview.confirmation_id,
            pendingTotal: toolState.capturedPreview.total,
            pendingIsReconfirmation: false,
            constraints: nextConstraints,
          });
        }

        const meta: GenieTurnMetadata = {
          session_id: sessionId,
          latency_ms: Date.now() - startedAt,
          tool_calls: toolState.traces,
          usage: {
            input_tokens: inputTokens,
            output_tokens: outputTokens,
            total_tokens: totalTokens,
          },
          pending_confirmation: toolState.capturedPreview
            ? {
                confirmation_id: toolState.capturedPreview.confirmation_id,
                total: toolState.capturedPreview.total,
                is_reconfirmation: false,
              }
            : null,
          order_placed: null,
          needs_reconfirmation: toolState.capturedPreview?.requires_reconfirmation ?? false,
        };

        logTurn(userId, meta);
        (writer as unknown as { write: (c: Record<string, unknown>) => void }).write({
          type: "data-genie",
          data: meta,
        });
        (writer as unknown as { write: (c: Record<string, unknown>) => void }).write({
          type: "finish",
        });
      } finally {
        if (client) await client.close().catch(() => {});
        await revokeToken(mcpToken.token).catch(() => {});
      }
    },
    onError: (err) =>
      err instanceof Error ? err.message : "Unexpected error in Genie chat.",
  });

  return createUIMessageStreamResponse({ stream });
}
