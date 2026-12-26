import { NextResponse } from "next/server";
import { z } from "zod";
import { DIETS } from "@/lib/domain";
import { jsonError, parseJsonBody, requireAuth } from "@/lib/http";
import { getProfile, updateProfile } from "@/services/auth";

const UpdateProfileSchema = z
  .object({
    lat: z.number().finite().min(-90).max(90).optional(),
    lng: z.number().finite().min(-180).max(180).optional(),
    address: z.string().min(1).max(300).optional(),
    city: z.string().min(1).max(80).optional(),
    diet: z.enum(DIETS).optional(),
    allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
    budget: z.number().int().positive().max(100_000).optional(),
  })
  .strict();

export async function GET(req: Request) {
  try {
    const session = await requireAuth(req);
    const profile = await getProfile(session.userId);
    return NextResponse.json(profile);
  } catch (err) {
    return jsonError(err);
  }
}

export async function PUT(req: Request) {
  try {
    const session = await requireAuth(req, { isWrite: true });
    const body = await parseJsonBody(req, UpdateProfileSchema);
    const profile = await updateProfile(session.userId, body);
    return NextResponse.json(profile);
  } catch (err) {
    return jsonError(err);
  }
}
