import { and, eq } from "drizzle-orm";
import { getDb, type TwiggyDb } from "@/db/client";
import { cartItems, carts, dishes, restaurants } from "@/db/schema";
import { generateId } from "@/lib/crypto";
import {
  calculateEtaMinutes,
  findBlockedAllergens,
  isDishAllowedForDiet,
  isRestaurantAcceptingOrders,
  mergeAllergenExclusions,
  type VegType,
} from "@/lib/domain";
import { isOpenHoursEnforced } from "@/lib/env";
import { AppError, ERROR_CODES } from "@/lib/errors";
import { getProfile } from "./auth";

export interface CartItemDTO {
  dish_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
}

export interface CartDTO {
  cart_id: string | null;
  restaurant_id: string | null;
  restaurant_name: string | null;
  restaurant_city: string | null;
  is_open: boolean | null;
  accepting_orders: boolean | null;
  items: CartItemDTO[];
  item_count: number;
  total: number;
  eta_minutes: number | null;
  excluded_allergens: string[];
  safe: boolean;
  issues: string[];
}

export async function viewCart(
  userId: string,
  options: {
    excludeAllergens?: string[];
    now?: Date;
    enforceOpenHours?: boolean;
  } = {},
  dbOverride?: TwiggyDb
): Promise<CartDTO> {
  const db = dbOverride ?? (await getDb());
  const profile = await getProfile(userId, db);
  const effectiveExclusions = mergeAllergenExclusions(
    profile.allergens,
    options.excludeAllergens
  );
  const now = options.now ?? new Date();
  const enforceOpenHours = options.enforceOpenHours ?? isOpenHoursEnforced();

  const cartRows = await db
    .select()
    .from(carts)
    .where(eq(carts.userId, userId))
    .limit(1);

  const cart = cartRows[0];
  if (!cart) {
    return {
      cart_id: null,
      restaurant_id: null,
      restaurant_name: null,
      restaurant_city: null,
      is_open: null,
      accepting_orders: null,
      items: [],
      item_count: 0,
      total: 0,
      eta_minutes: null,
      excluded_allergens: effectiveExclusions,
      safe: true,
      issues: [],
    };
  }

  const rows = await db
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
    return {
      cart_id: cart.id,
      restaurant_id: null,
      restaurant_name: null,
      restaurant_city: null,
      is_open: null,
      accepting_orders: null,
      items: [],
      item_count: 0,
      total: 0,
      eta_minutes: null,
      excluded_allergens: effectiveExclusions,
      safe: true,
      issues: [],
    };
  }

  const rest = rows[0];
  const openStatus = isRestaurantAcceptingOrders(
    { isOpen: rest.restaurantIsOpen, openHours: rest.restaurantOpenHours },
    { now, enforceOpenHours }
  );

  const issues: string[] = [];
  if (!openStatus.open) {
    issues.push(
      openStatus.reason === "RESTAURANT_CLOSED"
        ? `${rest.restaurantName} is currently closed.`
        : `${rest.restaurantName} is outside open hours (${rest.restaurantOpenHours} IST).`
    );
  }
  if (rest.restaurantCity.toLowerCase() !== profile.city.toLowerCase()) {
    issues.push(
      `${rest.restaurantName} is in ${rest.restaurantCity}, which does not match your city (${profile.city}).`
    );
  }

  let total = 0;
  let itemCount = 0;
  let maxPrep = 0;
  const items: CartItemDTO[] = [];

  for (const row of rows) {
    if (!isDishAllowedForDiet(row, profile.diet)) {
      issues.push(`${row.dishName} does not match your ${profile.diet} diet.`);
    }
    const blocked = findBlockedAllergens(row.allergens, effectiveExclusions);
    if (blocked.length > 0) {
      issues.push(
        `${row.dishName} contains excluded allergen(s): ${blocked.join(", ")}.`
      );
    }
    const lineTotal = row.price * row.quantity;
    total += lineTotal;
    itemCount += row.quantity;
    if (row.prepMinutes > maxPrep) maxPrep = row.prepMinutes;

    items.push({
      dish_id: row.dishId,
      name: row.dishName,
      veg_type: row.vegType as VegType,
      jain_friendly: row.jainFriendly,
      spice_level: row.spiceLevel,
      allergens: row.allergens,
      unit_price: row.price,
      quantity: row.quantity,
      line_total: lineTotal,
      prep_minutes: row.prepMinutes,
    });
  }

  items.sort((a, b) => a.dish_id.localeCompare(b.dish_id));
  const eta = calculateEtaMinutes(
    maxPrep,
    profile.lat,
    profile.lng,
    rest.restaurantLat,
    rest.restaurantLng
  );

  return {
    cart_id: cart.id,
    restaurant_id: rest.restaurantId,
    restaurant_name: rest.restaurantName,
    restaurant_city: rest.restaurantCity,
    is_open: rest.restaurantIsOpen,
    accepting_orders: openStatus.open,
    items,
    item_count: itemCount,
    total,
    eta_minutes: eta,
    excluded_allergens: effectiveExclusions,
    safe: issues.length === 0,
    issues,
  };
}

/**
 * Adds/updates/removes a dish in the user's cart.
 * Quantity 0 removes the item.
 * Strictly enforces:
 * - Diet rule (rule 1)
 * - Allergen rule with union(profile, request exclusions) (rule 2)
 * - One restaurant per cart & open status (rule 3)
 * - User scoping (rule 7)
 */
export async function setCartItem(
  userId: string,
  input: {
    dishId: string;
    quantity: number;
    excludeAllergens?: string[];
    now?: Date;
    enforceOpenHours?: boolean;
  },
  dbOverride?: TwiggyDb
): Promise<CartDTO> {
  const db = dbOverride ?? (await getDb());
  const now = input.now ?? new Date();
  const enforceOpenHours = input.enforceOpenHours ?? isOpenHoursEnforced();

  if (!Number.isInteger(input.quantity) || input.quantity < 0 || input.quantity > 50) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "Quantity must be an integer between 0 and 50.",
      400
    );
  }

  if (input.quantity === 0) {
    return removeCartItem(userId, input.dishId, {
      excludeAllergens: input.excludeAllergens,
      now,
      enforceOpenHours,
    }, db);
  }

  const profile = await getProfile(userId, db);
  const effectiveExclusions = mergeAllergenExclusions(
    profile.allergens,
    input.excludeAllergens
  );

  await db.transaction(async (tx) => {
    const found = await tx
      .select({
        dishId: dishes.id,
        dishName: dishes.name,
        vegType: dishes.vegType,
        jainFriendly: dishes.jainFriendly,
        allergens: dishes.allergens,
        price: dishes.price,
        restaurantId: restaurants.id,
        restaurantName: restaurants.name,
        restaurantCity: restaurants.city,
        restaurantOpenHours: restaurants.openHours,
        restaurantIsOpen: restaurants.isOpen,
      })
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(dishes.id, input.dishId))
      .limit(1);

    const row = found[0];
    if (!row) {
      throw new AppError(
        ERROR_CODES.NOT_FOUND,
        `Dish "${input.dishId}" was not found.`,
        404
      );
    }

    // City check
    if (row.restaurantCity.toLowerCase() !== profile.city.toLowerCase()) {
      throw new AppError(
        ERROR_CODES.CITY_MISMATCH,
        `${row.restaurantName} is in ${row.restaurantCity}, outside your delivery city (${profile.city}).`,
        400,
        { restaurant_city: row.restaurantCity, user_city: profile.city }
      );
    }

    // Rule 3: Restaurant open status & open hours in Asia/Kolkata
    const openCheck = isRestaurantAcceptingOrders(
      { isOpen: row.restaurantIsOpen, openHours: row.restaurantOpenHours },
      { now, enforceOpenHours }
    );
    if (!openCheck.open) {
      if (openCheck.reason === "RESTAURANT_CLOSED") {
        throw new AppError(
          ERROR_CODES.RESTAURANT_CLOSED,
          `${row.restaurantName} is currently closed and cannot take orders.`,
          409,
          { restaurant_id: row.restaurantId }
        );
      }
      throw new AppError(
        ERROR_CODES.OUTSIDE_OPEN_HOURS,
        `${row.restaurantName} is outside open hours (${row.restaurantOpenHours} Asia/Kolkata).`,
        409,
        { restaurant_id: row.restaurantId, open_hours: row.restaurantOpenHours }
      );
    }

    // Rule 1: Diet
    if (!isDishAllowedForDiet(row, profile.diet)) {
      throw new AppError(
        ERROR_CODES.DIET_VIOLATION,
        `"${row.dishName}" (${row.vegType}${row.jainFriendly ? ", jain" : ""}) is not allowed for your ${profile.diet} diet.`,
        400,
        {
          dish_id: row.dishId,
          diet: profile.diet,
          veg_type: row.vegType,
          jain_friendly: row.jainFriendly,
        }
      );
    }

    // Rule 2: Allergens (union of profile + request exclusions)
    const blocked = findBlockedAllergens(row.allergens, effectiveExclusions);
    if (blocked.length > 0) {
      throw new AppError(
        ERROR_CODES.ALLERGEN_VIOLATION,
        `"${row.dishName}" contains excluded allergen(s): ${blocked.join(", ")}.`,
        400,
        { dish_id: row.dishId, allergens: blocked }
      );
    }

    // Ensure cart exists for this user
    let cartRows = await tx
      .select()
      .from(carts)
      .where(eq(carts.userId, userId))
      .limit(1);

    let cart = cartRows[0];
    if (!cart) {
      const cartId = generateId("crt");
      await tx.insert(carts).values({
        id: cartId,
        userId,
        restaurantId: row.restaurantId,
      });
      cartRows = await tx
        .select()
        .from(carts)
        .where(eq(carts.userId, userId))
        .limit(1);
      cart = cartRows[0];
    }

    // Rule 3: One restaurant per cart
    const existingItems = await tx
      .select({
        dishId: cartItems.dishId,
        restaurantId: dishes.restaurantId,
      })
      .from(cartItems)
      .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
      .where(eq(cartItems.cartId, cart.id));

    const existingRestaurantId =
      existingItems[0]?.restaurantId ?? cart.restaurantId;
    if (
      existingItems.length > 0 &&
      existingRestaurantId &&
      existingRestaurantId !== row.restaurantId
    ) {
      throw new AppError(
        ERROR_CODES.MULTIPLE_RESTAURANTS,
        "Your cart already has items from another restaurant. Clear your cart before adding from a different restaurant.",
        409,
        {
          current_restaurant_id: existingRestaurantId,
          requested_restaurant_id: row.restaurantId,
        }
      );
    }

    await tx
      .update(carts)
      .set({ restaurantId: row.restaurantId, updatedAt: now })
      .where(and(eq(carts.id, cart.id), eq(carts.userId, userId)));

    const existingLine = existingItems.find((i) => i.dishId === row.dishId);
    if (existingLine) {
      await tx
        .update(cartItems)
        .set({ quantity: input.quantity })
        .where(
          and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, row.dishId))
        );
    } else {
      await tx.insert(cartItems).values({
        id: generateId("ci"),
        cartId: cart.id,
        dishId: row.dishId,
        quantity: input.quantity,
      });
    }
  });

  return viewCart(
    userId,
    { excludeAllergens: input.excludeAllergens, now, enforceOpenHours },
    db
  );
}

export async function removeCartItem(
  userId: string,
  dishId: string,
  options: {
    excludeAllergens?: string[];
    now?: Date;
    enforceOpenHours?: boolean;
  } = {},
  dbOverride?: TwiggyDb
): Promise<CartDTO> {
  const db = dbOverride ?? (await getDb());
  await db.transaction(async (tx) => {
    const cartRows = await tx
      .select()
      .from(carts)
      .where(eq(carts.userId, userId))
      .limit(1);
    const cart = cartRows[0];
    if (!cart) return;

    await tx
      .delete(cartItems)
      .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)));

    const remaining = await tx
      .select({ id: cartItems.id })
      .from(cartItems)
      .where(eq(cartItems.cartId, cart.id))
      .limit(1);

    if (remaining.length === 0) {
      await tx
        .update(carts)
        .set({ restaurantId: null, updatedAt: options.now ?? new Date() })
        .where(and(eq(carts.id, cart.id), eq(carts.userId, userId)));
    }
  });

  return viewCart(userId, options, db);
}

export async function clearCart(
  userId: string,
  dbOverride?: TwiggyDb
): Promise<CartDTO> {
  const db = dbOverride ?? (await getDb());
  await db.transaction(async (tx) => {
    const cartRows = await tx
      .select()
      .from(carts)
      .where(eq(carts.userId, userId))
      .limit(1);
    const cart = cartRows[0];
    if (!cart) return;
    await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    await tx
      .update(carts)
      .set({ restaurantId: null, updatedAt: new Date() })
      .where(and(eq(carts.id, cart.id), eq(carts.userId, userId)));
  });
  return viewCart(userId, {}, db);
}
