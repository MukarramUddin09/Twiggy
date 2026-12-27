import type { ApiErrorInfo } from "./types";

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  error?: ApiErrorInfo;
}

export function buildHeaders(
  token: string | null,
  authMode: "bearer" | "cookie",
  extra?: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  if (authMode === "bearer" && token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string | null;
    authMode?: "bearer" | "cookie";
  } = {}
): Promise<ApiResult<T>> {
  const method = options.method ?? "GET";
  const authMode = options.authMode ?? "bearer";
  const headers = buildHeaders(
    options.token ?? null,
    authMode,
    options.body !== undefined ? { "Content-Type": "application/json" } : undefined
  );

  try {
    const res = await fetch(path, {
      method,
      headers,
      credentials: "include",
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });

    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok) {
      return { ok: true, status: res.status, data: json as T };
    }

    const errObj = json?.error as ApiErrorInfo | undefined;
    if (errObj?.code) {
      return { ok: false, status: res.status, error: errObj, data: json as T };
    }

    return {
      ok: false,
      status: res.status,
      data: json as T,
      error: {
        code: typeof json?.code === "string" ? json.code : `HTTP_${res.status}`,
        message:
          typeof json?.message === "string"
            ? json.message
            : `Request failed with status ${res.status}`,
      },
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: {
        code: "NETWORK_ERROR",
        message: err instanceof Error ? err.message : "Network request failed.",
      },
    };
  }
}

export async function readChatSseStream(
  res: Response,
  handlers: {
    onTextDelta?: (delta: string) => void;
    onMeta?: (meta: Record<string, unknown>) => void;
    onError?: (errText: string) => void;
  }
): Promise<void> {
  if (!res.body) {
    handlers.onError?.("Empty response stream.");
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const chunk = JSON.parse(payload) as Record<string, unknown>;
        if (chunk.type === "text-delta" && typeof chunk.delta === "string") {
          handlers.onTextDelta?.(chunk.delta);
        } else if (
          chunk.type === "data-genie" &&
          chunk.data &&
          typeof chunk.data === "object"
        ) {
          handlers.onMeta?.(chunk.data as Record<string, unknown>);
        } else if (chunk.type === "error" && typeof chunk.errorText === "string") {
          handlers.onError?.(chunk.errorText);
        }
      } catch {
        // ignore malformed chunk
      }
    }
  }
}
