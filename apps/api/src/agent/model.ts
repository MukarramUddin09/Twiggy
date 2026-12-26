import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import { AppError, ERROR_CODES } from "@/lib/errors";

export interface ModelConfig {
  provider: string;
  modelName: string;
  model: LanguageModel;
}

export function resolveModelFromEnv(): ModelConfig {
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
    const apiKey = process.env.ANTHROPIC_API_KEY ?? process.env.LLM_API_KEY;
    if (!apiKey) {
      throw new AppError(
        ERROR_CODES.INTERNAL_ERROR,
        "ANTHROPIC_API_KEY (or LLM_API_KEY) is required when LLM_PROVIDER=anthropic.",
        500
      );
    }
    const baseURL = process.env.ANTHROPIC_BASE_URL ?? process.env.LLM_BASE_URL;
    const anthropic = createAnthropic({
      apiKey,
      ...(baseURL ? { baseURL } : {}),
    });
    return { provider, modelName, model: anthropic(modelName) };
  }

  if (provider === "openai" || provider === "openai-compatible") {
    const apiKey = process.env.OPENAI_API_KEY ?? process.env.LLM_API_KEY;
    if (!apiKey) {
      throw new AppError(
        ERROR_CODES.INTERNAL_ERROR,
        "OPENAI_API_KEY (or LLM_API_KEY) is required when LLM_PROVIDER=openai.",
        500
      );
    }
    const baseURL = process.env.OPENAI_BASE_URL ?? process.env.LLM_BASE_URL;
    const openai = createOpenAI({
      apiKey,
      ...(baseURL ? { baseURL } : {}),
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
