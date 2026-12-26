import { NextResponse } from "next/server";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/errors";
import { jsonError, requireAuth } from "@/lib/http";
import { searchRestaurants } from "@/services/restaurants";

const optionalNum = z.preprocess((v) => {
  if (v === null || v === undefined || v === "") return undefined;
  return Number(v);
}, z.number().finite().optional());

const QuerySchema = z.object({
  cuisine: z.string().max(80).optional(),
  veg: z.enum(["true", "false", "veg", "egg", "nonveg"]).optional(),
  maxPrice: optionalNum,
  minRating: optionalNum,
  maxEta: optionalNum,
  spice: optionalNum,
  maxSpice: optionalNum,
  query: z.string().max(120).optional(),
  excludeAllergens: z.array(z.string().min(1).max(40)).optional(),
  limit: optionalNum,
});

export async function GET(req: Request) {
  try {
    const session = await requireAuth(req);
    const sp = new URL(req.url).searchParams;
    const rawExclude = sp.get("exclude_allergens") ?? sp.get("excludeAllergens");
    const parsed = QuerySchema.safeParse({
      cuisine: sp.get("cuisine") ?? undefined,
      veg: sp.get("veg") ?? undefined,
      maxPrice: sp.get("max_price") ?? sp.get("maxPrice") ?? undefined,
      minRating: sp.get("min_rating") ?? sp.get("minRating") ?? undefined,
      maxEta: sp.get("max_eta") ?? sp.get("maxEta") ?? undefined,
      spice: sp.get("spice") ?? undefined,
      maxSpice: sp.get("max_spice") ?? sp.get("maxSpice") ?? undefined,
      query: sp.get("query") ?? sp.get("q") ?? undefined,
      excludeAllergens: rawExclude
        ? rawExclude
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined,
      limit: sp.get("limit") ?? undefined,
    });

    if (!parsed.success) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Invalid query parameters.",
        400,
        { issues: parsed.error.issues.map((i) => i.message) }
      );
    }

    const q = parsed.data;
    const vegFilter =
      q.veg === "true"
        ? true
        : q.veg === "veg" || q.veg === "egg" || q.veg === "nonveg"
          ? q.veg
          : undefined;

    const result = await searchRestaurants(session.userId, {
      cuisine: q.cuisine,
      veg: vegFilter,
      maxPrice: q.maxPrice,
      minRating: q.minRating,
      maxEta: q.maxEta,
      spice: q.spice,
      maxSpice: q.maxSpice,
      query: q.query,
      excludeAllergens: q.excludeAllergens,
      limit: q.limit,
    });

    return NextResponse.json(result);
  } catch (err) {
    return jsonError(err);
  }
}
