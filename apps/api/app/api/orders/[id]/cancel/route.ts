import { NextResponse } from "next/server";
import { jsonError, requireAuth } from "@/lib/http";
import { cancelOrder } from "@/services/orders";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await requireAuth(req, { isWrite: true });
    const { id } = await context.params;
    const order = await cancelOrder(session.userId, id);
    return NextResponse.json(order);
  } catch (err) {
    return jsonError(err);
  }
}
