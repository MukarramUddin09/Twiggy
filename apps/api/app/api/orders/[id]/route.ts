import { NextResponse } from "next/server";
import { jsonError, requireAuth } from "@/lib/http";
import { getOrder } from "@/services/orders";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await requireAuth(req);
    const { id } = await context.params;
    const order = await getOrder(session.userId, id);
    return NextResponse.json(order);
  } catch (err) {
    return jsonError(err);
  }
}
