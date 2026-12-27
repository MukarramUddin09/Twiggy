import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import { config as loadDotenv } from "dotenv";
import { AppError, ERROR_CODES } from "@/lib/errors";

export interface ModelConfig {
  provider: string;
  modelName: string;
  model: LanguageModel;
}

/**
 * Some OpenAI-compatible endpoints (notably Google's /v1beta/openai/) omit
 * `delta.tool_calls[i].index` in SSE chunks and require `extra_content.google.thought_signature`
 * to be echoed back on subsequent tool-result turns.
 */
function createOpenAICompatFetch(): typeof fetch {
  const thoughtSignatures = new Map<string, Record<string, unknown>>();

  const rememberSignature = (tc: Record<string, unknown>) => {
    const id = typeof tc.id === "string" ? tc.id : null;
    const extra = tc.extra_content;
    if (id && extra && typeof extra === "object") {
      if (thoughtSignatures.size > 500) {
        const firstKey = thoughtSignatures.keys().next().value;
        if (firstKey) thoughtSignatures.delete(firstKey);
      }
      thoughtSignatures.set(id, extra as Record<string, unknown>);
    }
  };

  return async (input, init) => {
    let nextInit = init;
    if (typeof init?.body === "string") {
      try {
        const reqJson = JSON.parse(init.body) as {
          messages?: Array<{
            role?: string;
            tool_calls?: Array<Record<string, unknown>>;
          }>;
        };
        let reqChanged = false;
        for (const msg of reqJson.messages ?? []) {
          if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
            for (const tc of msg.tool_calls) {
              if (!tc.extra_content) {
                const id = typeof tc.id === "string" ? tc.id : "";
                const saved = id ? thoughtSignatures.get(id) : undefined;
                tc.extra_content = saved ?? {
                  google: { thought_signature: "skip_thought_signature_validator" },
                };
                reqChanged = true;
              }
            }
          }
        }
        if (reqChanged) {
          nextInit = { ...init, body: JSON.stringify(reqJson) };
        }
      } catch {
        // leave body untouched if not JSON
      }
    }

    const res = await fetch(input, nextInit);
    const ct = res.headers.get("content-type") ?? "";
    if (!res.body || !ct.includes("text/event-stream")) {
      return res;
    }

    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let buffer = "";

    const patchedStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const reader = res.body!.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              if (buffer.length > 0) {
                controller.enqueue(encoder.encode(buffer));
              }
              controller.close();
              break;
            }
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";
            const outLines: string[] = [];

            for (const rawLine of lines) {
              const line = rawLine.replace(/\r$/, "");
              if (line.startsWith("data: ") && line !== "data: [DONE]") {
                try {
                  const json = JSON.parse(line.slice(6)) as {
                    choices?: Array<{
                      delta?: {
                        tool_calls?: Array<Record<string, unknown>>;
                      };
                    }>;
                  };
                  let changed = false;
                  for (const ch of json.choices ?? []) {
                    const tcs = ch.delta?.tool_calls;
                    if (Array.isArray(tcs)) {
                      tcs.forEach((tc, idx) => {
                        rememberSignature(tc);
                        if (typeof tc.index !== "number") {
                          tc.index = idx;
                          changed = true;
                        }
                      });
                    }
                  }
                  outLines.push(changed ? `data: ${JSON.stringify(json)}` : line);
                } catch {
                  outLines.push(line);
                }
              } else {
                outLines.push(line);
              }
            }
            if (outLines.length > 0) {
              controller.enqueue(encoder.encode(outLines.join("\n") + "\n"));
            }
          }
        } catch (err) {
          controller.error(err);
        }
      },
    });

    return new Response(patchedStream, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  };
}

export function resolveModelFromEnv(): ModelConfig {
  if (!process.env.LLM_MODEL || (!process.env.LLM_API_KEY && !process.env.OPENAI_API_KEY && !process.env.ANTHROPIC_API_KEY)) {
    loadDotenv({ path: [".env.local", ".env"], quiet: true });
  }
  const provider = (process.env.LLM_PROVIDER ?? "openai").trim().toLowerCase();
  const modelName = (process.env.LLM_MODEL ?? "").trim();

  if (!modelName) {
    throw new AppError(
      ERROR_CODES.INTERNAL_ERROR,
      "LLM_MODEL environment variable is not configured.",
      500
    );
  }

  if (provider === "anthropic") {
    const apiKey =
      process.env.ANTHROPIC_API_KEY?.trim() || process.env.LLM_API_KEY?.trim();
    if (!apiKey) {
      throw new AppError(
        ERROR_CODES.INTERNAL_ERROR,
        "ANTHROPIC_API_KEY (or LLM_API_KEY) is required when LLM_PROVIDER=anthropic.",
        500
      );
    }
    const baseURL =
      process.env.ANTHROPIC_BASE_URL?.trim() || process.env.LLM_BASE_URL?.trim();
    const anthropic = createAnthropic({
      apiKey,
      ...(baseURL ? { baseURL } : {}),
    });
    return { provider, modelName, model: anthropic(modelName) };
  }

  if (provider === "openai" || provider === "openai-compatible") {
    const apiKey =
      process.env.OPENAI_API_KEY?.trim() || process.env.LLM_API_KEY?.trim();
    if (!apiKey) {
      throw new AppError(
        ERROR_CODES.INTERNAL_ERROR,
        `OPENAI_API_KEY (or LLM_API_KEY) is required when LLM_PROVIDER=${provider}.`,
        500
      );
    }
    const baseURL =
      process.env.OPENAI_BASE_URL?.trim() || process.env.LLM_BASE_URL?.trim();
    const openai = createOpenAI({
      apiKey,
      ...(baseURL ? { baseURL } : {}),
      ...(provider === "openai-compatible"
        ? { fetch: createOpenAICompatFetch() }
        : {}),
    });
    const model =
      provider === "openai-compatible" ? openai.chat(modelName) : openai(modelName);
    return { provider, modelName, model };
  }

  throw new AppError(
    ERROR_CODES.INTERNAL_ERROR,
    `Unsupported LLM_PROVIDER "${provider}". Use "openai", "openai-compatible", or "anthropic".`,
    500
  );
}
