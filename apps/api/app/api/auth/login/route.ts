import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, parseJsonBody, setAuthCookie } from "@/lib/http";
import { loginUser } from "@/services/auth";

const LoginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(200),
});

export async function POST(req: Request) {
  try {
    const body = await parseJsonBody(req, LoginSchema);
    const result = await loginUser(body);
    const res = NextResponse.json({
      token: result.token,
      user: result.profile,
    });
    setAuthCookie(res, result.token, result.expiresAt);
    return res;
  } catch (err) {
    return jsonError(err);
  }
}
