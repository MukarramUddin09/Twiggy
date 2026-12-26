import { NextResponse } from "next/server";
import { z } from "zod";
import { DIETS } from "@/lib/domain";
import { jsonError, parseJsonBody, setAuthCookie } from "@/lib/http";
import { signupUser } from "@/services/auth";

const SignupSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(200),
  city: z.string().min(1).max(80).optional(),
  address: z.string().min(1).max(300).optional(),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  diet: z.enum(DIETS).optional(),
  allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
  budget: z.number().int().positive().max(100_000).optional(),
});

export async function POST(req: Request) {
  try {
    const body = await parseJsonBody(req, SignupSchema);
    const result = await signupUser(body);
    const res = NextResponse.json(
      { token: result.token, user: result.profile },
      { status: 201 }
    );
    setAuthCookie(res, result.token, result.expiresAt);
    return res;
  } catch (err) {
    return jsonError(err);
  }
}
