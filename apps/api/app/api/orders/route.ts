import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, parseJsonBody, requireAuth } from "@/lib/http";
import { listOrders, placeOrder } from "@/services/orders";

const PlaceOrderSchema = z.object({
  confirmation_id: z.string().min(1).max(120),
  exclude_allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
});

export async function GET(req: Request) {
  try {
    const session = await requireAuth(req);
    const orders = await listOrders(session.userId);
    return NextResponse.json({ orders });
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(req: Request) {
  try {
    const session = await requireAuth(req, { isWrite: true });
    const body = await parseJsonBody(req, PlaceOrderSchema);
    const result = await placeOrder(session.userId, body.confirmation_id, {
      excludeAllergens: body.exclude_allergens,
    });

    if (result.status === "NEEDS_RECONFIRMATION") {
      return NextResponse.json(
        {
          code: "NEEDS_RECONFIRMATION",
          status: "NEEDS_RECONFIRMATION",
          confirmation_id: result.reconfirmation_id,
          reconfirmation_id: result.reconfirmation_id,
          total: result.total,
          threshold: result.threshold,
          expires_at: result.expires_at,
          message: result.message,
        },
        { status: 409 }
      );
    }

    return NextResponse.json(result.order, { status: 201 });
  } catch (err) {
    return jsonError(err);
  }
}
