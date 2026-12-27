import { NextResponse } from "next/server";
import { jsonError, requireAuth } from "@/lib/http";
import { getRestaurantMenu } from "@/services/restaurants";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await requireAuth(req);
    const { id } = await context.params;
    const sp = new URL(req.url).searchParams;
    const rawExclude = sp.get("exclude_allergens") ?? sp.get("excludeAllergens");
    const parseNum = (val: string | null) => {
      if (val === null || val === "") return undefined;
      const n = Number(val);
      return Number.isFinite(n) ? n : undefined;
    };

    const menu = await getRestaurantMenu(session.userId, id, {
      excludeAllergens: rawExclude
        ? rawExclude
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined,
      maxPrice: parseNum(sp.get("max_price") ?? sp.get("maxPrice")),
      maxEta: parseNum(sp.get("max_eta") ?? sp.get("maxEta")),
      spice: parseNum(sp.get("spice")),
      maxSpice: parseNum(sp.get("max_spice") ?? sp.get("maxSpice")),
    });

    return NextResponse.json(menu);
  } catch (err) {
    return jsonError(err);
  }
}
