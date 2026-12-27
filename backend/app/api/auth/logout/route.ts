import { NextResponse } from "next/server";
import { clearAuthCookie, jsonError, requireAuth } from "@/lib/http";
import { revokeToken } from "@/services/auth";

export async function POST(req: Request) {
  try {
    const session = await requireAuth(req, { isWrite: true });
    await revokeToken(session.rawToken);
    const res = NextResponse.json({ ok: true });
    clearAuthCookie(res);
    return res;
  } catch (err) {
    return jsonError(err);
  }
}
