import { NextResponse } from "next/server";
import { z } from "zod";
import { DIETS } from "@/lib/domain";
import { getEvalRateLimitPerMin } from "@/lib/env";
import { AppError, ERROR_CODES } from "@/lib/errors";
import { getClientIp, jsonError, parseJsonBody } from "@/lib/http";
import { checkRateLimit } from "@/lib/rate-limit";
import { createEvalToken } from "@/services/auth";

const EvalTokenSchema = z.object({
  diet: z.enum(DIETS),
  allergens: z.array(z.string().min(1).max(40)).max(20).default([]),
  city: z.string().min(1).max(80),
  budget: z.number().int().positive().max(100_000).default(500),
});

export async function POST(req: Request) {
  try {
    const ip = getClientIp(req);
    const rl = checkRateLimit(`eval_token:${ip}`, getEvalRateLimitPerMin());
    if (!rl.allowed) {
      throw new AppError(
        ERROR_CODES.RATE_LIMITED,
        `Too many requests. Retry after ${rl.retryAfterSec}s.`,
        429,
        { retry_after_sec: rl.retryAfterSec }
      );
    }

    const body = await parseJsonBody(req, EvalTokenSchema);
    const result = await createEvalToken(body);
    return NextResponse.json({ token: result.token });
  } catch (err) {
    return jsonError(err);
  }
}
