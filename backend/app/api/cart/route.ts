import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, parseJsonBody, requireAuth } from "@/lib/http";
import { clearCart, removeCartItem, setCartItem, viewCart } from "@/services/cart";

const CartMutationSchema = z.object({
  dish_id: z.string().min(1).max(40),
  quantity: z.number().int().min(0).max(50),
  exclude_allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
});

export async function GET(req: Request) {
  try {
    const session = await requireAuth(req);
    const sp = new URL(req.url).searchParams;
    const rawExclude = sp.get("exclude_allergens");
    const cart = await viewCart(session.userId, {
      excludeAllergens: rawExclude
        ? rawExclude
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined,
    });
    return NextResponse.json(cart);
  } catch (err) {
    return jsonError(err);
  }
}

export async function POST(req: Request) {
  try {
    const session = await requireAuth(req, { isWrite: true });
    const body = await parseJsonBody(req, CartMutationSchema);
    const cart = await setCartItem(session.userId, {
      dishId: body.dish_id,
      quantity: body.quantity,
      excludeAllergens: body.exclude_allergens,
    });
    return NextResponse.json(cart);
  } catch (err) {
    return jsonError(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await requireAuth(req, { isWrite: true });
    const body = await parseJsonBody(req, CartMutationSchema);
    const cart = await setCartItem(session.userId, {
      dishId: body.dish_id,
      quantity: body.quantity,
      excludeAllergens: body.exclude_allergens,
    });
    return NextResponse.json(cart);
  } catch (err) {
    return jsonError(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const session = await requireAuth(req, { isWrite: true });
    const sp = new URL(req.url).searchParams;
    const dishId = sp.get("dish_id");
    const cart = dishId
      ? await removeCartItem(session.userId, dishId)
      : await clearCart(session.userId);
    return NextResponse.json(cart);
  } catch (err) {
    return jsonError(err);
  }
}
