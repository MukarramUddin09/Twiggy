import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, parseJsonBody, requireAuth } from "@/lib/http";
import { previewOrder } from "@/services/orders";

const PreviewSchema = z
  .object({
    exclude_allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
    max_total: z.number().int().positive().optional(),
    max_eta: z.number().int().positive().optional(),
  })
  .optional();

export async function POST(req: Request) {
  try {
    const session = await requireAuth(req, { isWrite: true });
    const contentLength = req.headers.get("content-length");
    const body =
      contentLength === "0"
        ? undefined
        : await parseJsonBody(req, PreviewSchema).catch(() => undefined);
    const preview = await previewOrder(session.userId, {
      excludeAllergens: body?.exclude_allergens,
      maxTotal: body?.max_total,
      maxEta: body?.max_eta,
    });
    return NextResponse.json(preview);
  } catch (err) {
    return jsonError(err);
  }
}
