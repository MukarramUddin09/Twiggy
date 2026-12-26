import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { getDb, type TwiggyDb } from "@/db/client";
import {
  cartItems,
  carts,
  confirmations,
  dishes,
  orderItems,
  orders,
  restaurants,
  type ConfirmationItemSnapshot,
} from "@/db/schema";
import {
  computeCartSnapshotHash,
  generateConfirmationId,
  generateId,
} from "@/lib/crypto";
import {
  CONFIRMATION_TTL_MS,
  RECONFIRMATION_THRESHOLD_INR,
  calculateEtaMinutes,
  canCancelStatus,
  deriveOrderStatus,
  findBlockedAllergens,
  isDishAllowedForDiet,
  isRestaurantAcceptingOrders,
  mergeAllergenExclusions,
  type OrderStatus,
  type VegType,
} from "@/lib/domain";
import { getOrderStatusIntervals, isOpenHoursEnforced } from "@/lib/env";
import { AppError, ERROR_CODES } from "@/lib/errors";
import { getProfile } from "./auth";

export interface OrderPreviewDTO {
  confirmation_id: string;
  restaurant_id: string;
  restaurant_name: string;
  address: string;
  items: {
    dish_id: string;
    name: string;
    veg_type: VegType;
    allergens: string[];
    spice_level: number;
    unit_price: number;
    quantity: number;
    line_total: number;
  }[];
  total: number;
  eta_minutes: number;
  requires_reconfirmation: boolean;
  expires_at: string;
  excluded_allergens: string[];
}

export interface OrderDTO {
  order_id: string;
  status: OrderStatus;
  can_cancel: boolean;
  restaurant_id: string;
  restaurant_name: string;
  address: string;
  total: number;
  eta_minutes: number;
  placed_at: string;
  cancelled_at: string | null;
  items: {
    dish_id: string;
    name: string;
    veg_type: VegType;
    allergens: string[];
    spice_level: number;
    unit_price: number;
    quantity: number;
    line_total: number;
  }[];
}

export type PlaceOrderResult =
  | {
      status: "PLACED";
      order: OrderDTO;
    }
  | {
      status: "NEEDS_RECONFIRMATION";
      reconfirmation_id: string;
      total: number;
      threshold: number;
      expires_at: string;
      message: string;
    };

async function loadValidatedCartForCheckout(
  tx: Parameters<Parameters<TwiggyDb["transaction"]>[0]>[0],
  userId: string,
  options: {
    excludeAllergens?: string[];
    maxTotal?: number;
    maxEta?: number;
    now: Date;
    enforceOpenHours: boolean;
  }
) {
  const profile = await getProfile(userId, tx as unknown as TwiggyDb);
  const effectiveExclusions = mergeAllergenExclusions(
    profile.allergens,
    options.excludeAllergens
  );

  const cartRows = await tx
    .select()
    .from(carts)
    .where(eq(carts.userId, userId))
    .limit(1);
  const cart = cartRows[0];
  if (!cart) {
    throw new AppError(ERROR_CODES.EMPTY_CART, "Your cart is empty.", 400);
  }

  const rows = await tx
    .select({
      quantity: cartItems.quantity,
      dishId: dishes.id,
      dishName: dishes.name,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      spiceLevel: dishes.spiceLevel,
      allergens: dishes.allergens,
      price: dishes.price,
      prepMinutes: dishes.prepMinutes,
      restaurantId: restaurants.id,
      restaurantName: restaurants.name,
      restaurantCity: restaurants.city,
      restaurantLat: restaurants.lat,
      restaurantLng: restaurants.lng,
      restaurantOpenHours: restaurants.openHours,
      restaurantIsOpen: restaurants.isOpen,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
    .where(eq(cartItems.cartId, cart.id));

  if (rows.length === 0) {
    throw new AppError(ERROR_CODES.EMPTY_CART, "Your cart is empty.", 400);
  }

  // Rule 3: Single restaurant check
  const restIds = new Set(rows.map((r) => r.restaurantId));
  if (restIds.size > 1) {
    throw new AppError(
      ERROR_CODES.MULTIPLE_RESTAURANTS,
      "Your cart contains dishes from multiple restaurants.",
      409
    );
  }

  const rest = rows[0];

  // City check
  if (rest.restaurantCity.toLowerCase() !== profile.city.toLowerCase()) {
    throw new AppError(
      ERROR_CODES.CITY_MISMATCH,
      `${rest.restaurantName} is in ${rest.restaurantCity}, outside your delivery city (${profile.city}).`,
      400
    );
  }

  // Rule 3: Open / open_hours check
  const openCheck = isRestaurantAcceptingOrders(
    { isOpen: rest.restaurantIsOpen, openHours: rest.restaurantOpenHours },
    { now: options.now, enforceOpenHours: options.enforceOpenHours }
  );
  if (!openCheck.open) {
    throw new AppError(
      openCheck.reason === "RESTAURANT_CLOSED"
        ? ERROR_CODES.RESTAURANT_CLOSED
        : ERROR_CODES.OUTSIDE_OPEN_HOURS,
      openCheck.reason === "RESTAURANT_CLOSED"
        ? `${rest.restaurantName} is currently closed and cannot take orders.`
        : `${rest.restaurantName} is outside open hours (${rest.restaurantOpenHours} Asia/Kolkata).`,
      409
    );
  }

  let total = 0;
  let maxPrep = 0;
  const itemsSnapshot: ConfirmationItemSnapshot[] = [];

  for (const r of rows) {
    // Rule 1: Re-check diet
    if (!isDishAllowedForDiet(r, profile.diet)) {
      throw new AppError(
        ERROR_CODES.DIET_VIOLATION,
        `"${r.dishName}" is not allowed for your ${profile.diet} diet.`,
        400,
        { dish_id: r.dishId, diet: profile.diet }
      );
    }

    // Rule 2: Re-check allergens (union of profile + request exclusions)
    const blocked = findBlockedAllergens(r.allergens, effectiveExclusions);
    if (blocked.length > 0) {
      throw new AppError(
        ERROR_CODES.ALLERGEN_VIOLATION,
        `"${r.dishName}" contains excluded allergen(s): ${blocked.join(", ")}.`,
        400,
        { dish_id: r.dishId, allergens: blocked }
      );
    }

    total += r.price * r.quantity;
    if (r.prepMinutes > maxPrep) maxPrep = r.prepMinutes;

    itemsSnapshot.push({
      dishId: r.dishId,
      dishName: r.dishName,
      unitPrice: r.price,
      quantity: r.quantity,
      vegType: r.vegType,
      jainFriendly: r.jainFriendly,
      allergens: r.allergens,
      spiceLevel: r.spiceLevel,
      prepMinutes: r.prepMinutes,
    });
  }

  itemsSnapshot.sort((a, b) => a.dishId.localeCompare(b.dishId));

  const etaMinutes = calculateEtaMinutes(
    maxPrep,
    profile.lat,
    profile.lng,
    rest.restaurantLat,
    rest.restaurantLng
  );

  // Session constraints checked before preview
  if (options.maxTotal !== undefined && total > options.maxTotal) {
    throw new AppError(
      ERROR_CODES.CONSTRAINT_VIOLATION,
      `Cart total ₹${total} exceeds your budget constraint of ₹${options.maxTotal}.`,
      400,
      { total, max_total: options.maxTotal }
    );
  }
  if (options.maxEta !== undefined && etaMinutes > options.maxEta) {
    throw new AppError(
      ERROR_CODES.CONSTRAINT_VIOLATION,
      `Estimated delivery time (${etaMinutes} min) exceeds your ${options.maxEta} min constraint.`,
      400,
      { eta_minutes: etaMinutes, max_eta: options.maxEta }
    );
  }

  const cartSnapshotHash = computeCartSnapshotHash({
    userId,
    restaurantId: rest.restaurantId,
    address: profile.address,
    total,
    items: itemsSnapshot.map((i) => ({
      dishId: i.dishId,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
    })),
  });

  return {
    profile,
    cart,
    restaurant: {
      id: rest.restaurantId,
      name: rest.restaurantName,
    },
    itemsSnapshot,
    total,
    etaMinutes,
    cartSnapshotHash,
    effectiveExclusions,
  };
}

export async function previewOrder(
  userId: string,
  options: {
    excludeAllergens?: string[];
    maxTotal?: number;
    maxEta?: number;
    now?: Date;
    enforceOpenHours?: boolean;
  } = {},
  dbOverride?: TwiggyDb
): Promise<OrderPreviewDTO> {
  const db = dbOverride ?? (await getDb());
  const now = options.now ?? new Date();
  const enforceOpenHours = options.enforceOpenHours ?? isOpenHoursEnforced();

  return db.transaction(async (tx) => {
    const validated = await loadValidatedCartForCheckout(tx, userId, {
      excludeAllergens: options.excludeAllergens,
      maxTotal: options.maxTotal,
      maxEta: options.maxEta,
      now,
      enforceOpenHours,
    });

    const confirmationId = generateConfirmationId();
    const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);
    const requiresReconfirmation = validated.total > RECONFIRMATION_THRESHOLD_INR;

    await tx.insert(confirmations).values({
      id: confirmationId,
      userId,
      restaurantId: validated.restaurant.id,
      cartSnapshotHash: validated.cartSnapshotHash,
      total: validated.total,
      address: validated.profile.address,
      itemsSnapshot: validated.itemsSnapshot,
      requiresReconfirmation,
      isReconfirmation: false,
      expiresAt,
      createdAt: now,
    });

    return {
      confirmation_id: confirmationId,
      restaurant_id: validated.restaurant.id,
      restaurant_name: validated.restaurant.name,
      address: validated.profile.address,
      items: validated.itemsSnapshot.map((i) => ({
        dish_id: i.dishId,
        name: i.dishName,
        veg_type: i.vegType as VegType,
        allergens: i.allergens,
        spice_level: i.spiceLevel,
        unit_price: i.unitPrice,
        quantity: i.quantity,
        line_total: i.unitPrice * i.quantity,
      })),
      total: validated.total,
      eta_minutes: validated.etaMinutes,
      requires_reconfirmation: requiresReconfirmation,
      expires_at: expiresAt.toISOString(),
      excluded_allergens: validated.effectiveExclusions,
    };
  });
}

export async function placeOrder(
  userId: string,
  confirmationId: string,
  options: {
    excludeAllergens?: string[];
    now?: Date;
    enforceOpenHours?: boolean;
  } = {},
  dbOverride?: TwiggyDb
): Promise<PlaceOrderResult> {
  const db = dbOverride ?? (await getDb());
  const now = options.now ?? new Date();
  const enforceOpenHours = options.enforceOpenHours ?? isOpenHoursEnforced();

  if (!confirmationId || !confirmationId.trim()) {
    throw new AppError(
      ERROR_CODES.CONFIRMATION_MISSING,
      "A confirmation_id from preview_order is required.",
      400
    );
  }

  return db.transaction(async (tx) => {
    // Rule 7: Strictly scoped by userId (does not reveal another user's confirmation)
    const cfmRows = await tx
      .select()
      .from(confirmations)
      .where(
        and(
          eq(confirmations.id, confirmationId.trim()),
          eq(confirmations.userId, userId)
        )
      )
      .limit(1);

    const cfm = cfmRows[0];
    if (!cfm) {
      throw new AppError(
        ERROR_CODES.CONFIRMATION_MISSING,
        "Confirmation not found.",
        404
      );
    }
    if (cfm.cancelledAt) {
      throw new AppError(
        ERROR_CODES.CONFIRMATION_CANCELLED,
        "This confirmation was cancelled. Please run preview_order again.",
        409
      );
    }
    if (cfm.usedAt) {
      throw new AppError(
        ERROR_CODES.CONFIRMATION_USED,
        "This confirmation has already been used.",
        409
      );
    }
    if (cfm.expiresAt.getTime() <= now.getTime()) {
      throw new AppError(
        ERROR_CODES.CONFIRMATION_EXPIRED,
        "This confirmation has expired. Please run preview_order again.",
        409
      );
    }

    // Re-validate cart, diet, allergens, restaurant open status, city
    const validated = await loadValidatedCartForCheckout(tx, userId, {
      excludeAllergens: options.excludeAllergens,
      now,
      enforceOpenHours,
    });

    // Check price changes vs confirmation snapshot
    const oldPrices = new Map(
      cfm.itemsSnapshot.map((i) => [i.dishId, i.unitPrice])
    );
    const liveSameItems =
      cfm.itemsSnapshot.length === validated.itemsSnapshot.length &&
      validated.itemsSnapshot.every((i) => {
        const old = cfm.itemsSnapshot.find((s) => s.dishId === i.dishId);
        return old !== undefined && old.quantity === i.quantity;
      }) &&
      cfm.restaurantId === validated.restaurant.id &&
      cfm.address === validated.profile.address;

    if (liveSameItems) {
      const priceChanged = validated.itemsSnapshot.some(
        (i) => oldPrices.get(i.dishId) !== i.unitPrice
      );
      if (priceChanged || validated.total !== cfm.total) {
        throw new AppError(
          ERROR_CODES.PRICE_CHANGED,
          "Item prices changed since preview. Please preview your order again.",
          409,
          { preview_total: cfm.total, current_total: validated.total }
        );
      }
    }

    if (validated.cartSnapshotHash !== cfm.cartSnapshotHash) {
      throw new AppError(
        ERROR_CODES.CART_CHANGED,
        "Your cart or delivery address changed since preview. Please preview your order again.",
        409
      );
    }

    // Rule 4: Atomically consume confirmation (single use, unexpired, uncancelled, scoped by userId)
    const consumed = await tx
      .update(confirmations)
      .set({ usedAt: now })
      .where(
        and(
          eq(confirmations.id, cfm.id),
          eq(confirmations.userId, userId),
          isNull(confirmations.usedAt),
          isNull(confirmations.cancelledAt),
          gt(confirmations.expiresAt, now)
        )
      )
      .returning();

    if (consumed.length === 0) {
      throw new AppError(
        ERROR_CODES.CONFIRMATION_USED,
        "This confirmation could not be consumed (already used or expired).",
        409
      );
    }

    // Rule 5: Total > 2000 requires a second explicit confirmation id
    if (
      validated.total > RECONFIRMATION_THRESHOLD_INR &&
      !cfm.isReconfirmation
    ) {
      const secondId = generateConfirmationId();
      const secondExpires = new Date(now.getTime() + CONFIRMATION_TTL_MS);

      await tx.insert(confirmations).values({
        id: secondId,
        userId,
        restaurantId: validated.restaurant.id,
        cartSnapshotHash: validated.cartSnapshotHash,
        total: validated.total,
        address: validated.profile.address,
        itemsSnapshot: validated.itemsSnapshot,
        requiresReconfirmation: false,
        isReconfirmation: true,
        parentConfirmationId: cfm.id,
        expiresAt: secondExpires,
        createdAt: now,
      });

      return {
        status: "NEEDS_RECONFIRMATION" as const,
        reconfirmation_id: secondId,
        total: validated.total,
        threshold: RECONFIRMATION_THRESHOLD_INR,
        expires_at: secondExpires.toISOString(),
        message: `Order total ₹${validated.total} exceeds ₹${RECONFIRMATION_THRESHOLD_INR}. Please confirm again using the new confirmation ID.`,
      };
    }

    // Create order & order items
    const orderId = generateId("ord");
    await tx.insert(orders).values({
      id: orderId,
      userId,
      restaurantId: validated.restaurant.id,
      restaurantName: validated.restaurant.name,
      confirmationId: cfm.id,
      total: validated.total,
      etaMinutes: validated.etaMinutes,
      address: validated.profile.address,
      statusOverride: null,
      placedAt: now,
      cancelledAt: null,
    });

    await tx.insert(orderItems).values(
      validated.itemsSnapshot.map((i) => ({
        id: generateId("oi"),
        orderId,
        dishId: i.dishId,
        dishName: i.dishName,
        unitPrice: i.unitPrice,
        quantity: i.quantity,
        vegType: i.vegType,
        allergens: i.allergens,
        spiceLevel: i.spiceLevel,
        prepMinutes: i.prepMinutes,
      }))
    );

    // Clear cart
    await tx
      .delete(cartItems)
      .where(eq(cartItems.cartId, validated.cart.id));
    await tx
      .update(carts)
      .set({ restaurantId: null, updatedAt: now })
      .where(
        and(eq(carts.id, validated.cart.id), eq(carts.userId, userId))
      );

    const status: OrderStatus = "PLACED";
    return {
      status: "PLACED" as const,
      order: {
        order_id: orderId,
        status,
        can_cancel: canCancelStatus(status),
        restaurant_id: validated.restaurant.id,
        restaurant_name: validated.restaurant.name,
        address: validated.profile.address,
        total: validated.total,
        eta_minutes: validated.etaMinutes,
        placed_at: now.toISOString(),
        cancelled_at: null,
        items: validated.itemsSnapshot.map((i) => ({
          dish_id: i.dishId,
          name: i.dishName,
          veg_type: i.vegType as VegType,
          allergens: i.allergens,
          spice_level: i.spiceLevel,
          unit_price: i.unitPrice,
          quantity: i.quantity,
          line_total: i.unitPrice * i.quantity,
        })),
      },
    };
  });
}

export async function getOrder(
  userId: string,
  orderId: string,
  now: Date = new Date(),
  dbOverride?: TwiggyDb
): Promise<OrderDTO> {
  const db = dbOverride ?? (await getDb());
  const rows = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
    .limit(1);

  const ord = rows[0];
  if (!ord) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Order not found.", 404);
  }

  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, ord.id));

  const intervals = getOrderStatusIntervals();
  const status = deriveOrderStatus(
    ord.placedAt,
    ord.statusOverride,
    intervals,
    now
  );

  return {
    order_id: ord.id,
    status,
    can_cancel: canCancelStatus(status),
    restaurant_id: ord.restaurantId,
    restaurant_name: ord.restaurantName,
    address: ord.address,
    total: ord.total,
    eta_minutes: ord.etaMinutes,
    placed_at: ord.placedAt.toISOString(),
    cancelled_at: ord.cancelledAt ? ord.cancelledAt.toISOString() : null,
    items: items.map((i) => ({
      dish_id: i.dishId,
      name: i.dishName,
      veg_type: i.vegType as VegType,
      allergens: i.allergens,
      spice_level: i.spiceLevel,
      unit_price: i.unitPrice,
      quantity: i.quantity,
      line_total: i.unitPrice * i.quantity,
    })),
  };
}

export async function listOrders(
  userId: string,
  now: Date = new Date(),
  dbOverride?: TwiggyDb
): Promise<OrderDTO[]> {
  const db = dbOverride ?? (await getDb());
  const rows = await db
    .select({ id: orders.id })
    .from(orders)
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.placedAt))
    .limit(50);

  return Promise.all(rows.map((r) => getOrder(userId, r.id, now, db)));
}

export async function cancelOrder(
  userId: string,
  orderId: string,
  now: Date = new Date(),
  dbOverride?: TwiggyDb
): Promise<OrderDTO> {
  const db = dbOverride ?? (await getDb());
  const rows = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
    .limit(1);

  const ord = rows[0];
  if (!ord) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Order not found.", 404);
  }

  const intervals = getOrderStatusIntervals();
  const status = deriveOrderStatus(
    ord.placedAt,
    ord.statusOverride,
    intervals,
    now
  );

  if (!canCancelStatus(status)) {
    throw new AppError(
      ERROR_CODES.CANNOT_CANCEL_ORDER,
      `Order cannot be cancelled while status is ${status}. Only PLACED or ACCEPTED orders can be cancelled.`,
      409,
      { status }
    );
  }

  await db
    .update(orders)
    .set({ statusOverride: "CANCELLED", cancelledAt: now })
    .where(and(eq(orders.id, ord.id), eq(orders.userId, userId)));

  return getOrder(userId, ord.id, now, db);
}

export async function cancelConfirmation(
  userId: string,
  confirmationId: string,
  now: Date = new Date(),
  dbOverride?: TwiggyDb
): Promise<void> {
  const db = dbOverride ?? (await getDb());
  await db
    .update(confirmations)
    .set({ cancelledAt: now })
    .where(
      and(
        eq(confirmations.id, confirmationId),
        eq(confirmations.userId, userId),
        isNull(confirmations.usedAt),
        isNull(confirmations.cancelledAt)
      )
    );
}
