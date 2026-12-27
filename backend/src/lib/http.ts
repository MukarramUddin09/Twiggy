import { NextResponse } from "next/server";
import { getAllowedOrigins, isCookieSecure } from "@/lib/env";
import { AppError, ERROR_CODES, toErrorPayload } from "@/lib/errors";
import { verifyAuthToken, type AuthSession } from "@/services/auth";

export const AUTH_COOKIE_NAME = "twiggy_session";

function parseCookieHeader(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx < 0) continue;
    const k = part.slice(0, eqIdx).trim();
    const v = part.slice(eqIdx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function extractAuthToken(req: Request): {
  token: string | null;
  source: "bearer" | "cookie" | null;
} {
  const authHeader = req.headers.get("authorization");
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return { token, source: "bearer" };
  }

  const cookies = parseCookieHeader(req.headers.get("cookie"));
  const cookieToken = cookies[AUTH_COOKIE_NAME];
  if (cookieToken) {
    return { token: cookieToken, source: "cookie" };
  }

  return { token: null, source: null };
}

export function assertValidOriginForCookieWrite(req: Request): void {
  const origin = req.headers.get("origin");
  if (!origin) {
    throw new AppError(
      ERROR_CODES.CSRF_ORIGIN_MISMATCH,
      "Missing Origin header for cookie-authenticated write request.",
      403
    );
  }

  const reqUrl = new URL(req.url);
  const allowed = new Set([...getAllowedOrigins(), reqUrl.origin]);
  if (!allowed.has(origin)) {
    throw new AppError(
      ERROR_CODES.CSRF_ORIGIN_MISMATCH,
      `Origin "${origin}" is not allowed for cookie-authenticated write requests.`,
      403
    );
  }
}

export async function requireAuth(
  req: Request,
  options?: { isWrite?: boolean }
): Promise<AuthSession & { source: "bearer" | "cookie"; rawToken: string }> {
  const { token, source } = extractAuthToken(req);
  if (!token || !source) {
    throw new AppError(
      ERROR_CODES.UNAUTHORIZED,
      "Authentication required. Provide a Bearer token or session cookie.",
      401
    );
  }

  if (options?.isWrite && source === "cookie") {
    assertValidOriginForCookieWrite(req);
  }

  const session = await verifyAuthToken(token);
  if (!session) {
    throw new AppError(
      ERROR_CODES.UNAUTHORIZED,
      "Invalid or expired authentication token.",
      401
    );
  }

  return { ...session, source, rawToken: token };
}

export function setAuthCookie(
  res: NextResponse,
  token: string,
  expiresAt: Date
): void {
  res.cookies.set({
    name: AUTH_COOKIE_NAME,
    value: token,
    httpOnly: true,
    secure: isCookieSecure(),
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export function clearAuthCookie(res: NextResponse): void {
  res.cookies.set({
    name: AUTH_COOKIE_NAME,
    value: "",
    httpOnly: true,
    secure: isCookieSecure(),
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}

export function jsonError(err: unknown): NextResponse {
  const { status, body } = toErrorPayload(err);
  return NextResponse.json(body, { status });
}

export function getClientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim() || "unknown";
  return req.headers.get("x-real-ip")?.trim() || "local";
}

export async function parseJsonBody<T>(
  req: Request,
  schema: { safeParse: (data: unknown) => { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }
): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "Request body must be valid JSON.",
      400
    );
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues.map(
      (i) => `${i.path.join(".") || "body"}: ${i.message}`
    );
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      `Invalid request body: ${details.join("; ")}`,
      400,
      { issues: details }
    );
  }
  return parsed.data;
}
