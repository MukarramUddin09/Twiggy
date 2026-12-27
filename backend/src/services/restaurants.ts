import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, type TwiggyDb } from "@/db/client";
import { dishes, restaurants } from "@/db/schema";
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

export interface RestaurantSearchParams {
  cuisine?: string;
  veg?: boolean | VegType;
  maxPrice?: number;
  minRating?: number;
  maxEta?: number;
  spice?: number;
  maxSpice?: number;
  query?: string;
  excludeAllergens?: string[];
  limit?: number;
  now?: Date;
  enforceOpenHours?: boolean;
}

/**
 * Public restaurant DTO — NEVER includes `description` (untrusted prompt-injection vector).
 */
export interface RestaurantSummaryDTO {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  open_hours: string;
  is_open: boolean;
  accepting_orders: boolean;
  closed_reason: string | null;
  price_band: number;
  eta_minutes: number;
  safe_dish_count: number;
  sample_dishes: DishDTO[];
}

export interface DishDTO {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  eta_minutes: number;
  rating: number;
}

export interface RestaurantMenuDTO {
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    rating: number;
    open_hours: string;
    is_open: boolean;
    accepting_orders: boolean;
    closed_reason: string | null;
    price_band: number;
  };
  applied_diet: string;
  excluded_allergens: string[];
  dishes: DishDTO[];
}

export async function searchRestaurants(
  userId: string,
  params: RestaurantSearchParams = {},
  dbOverride?: TwiggyDb
): Promise<{
  city: string;
  applied_diet: string;
  excluded_allergens: string[];
  restaurants: RestaurantSummaryDTO[];
}> {
  const db = dbOverride ?? (await getDb());
  const profile = await getProfile(userId, db);
  const effectiveExclusions = mergeAllergenExclusions(
    profile.allergens,
    params.excludeAllergens
  );
  const now = params.now ?? new Date();
  const enforceOpenHours = params.enforceOpenHours ?? isOpenHoursEnforced();
  const limit = Math.min(Math.max(params.limit ?? 20, 1), 50);

  // Scoped strictly to user's city. Explicitly omit `description` column!
  const conditions = [sql`lower(${restaurants.city}) = lower(${profile.city})`];
  if (params.cuisine?.trim()) {
    conditions.push(
      sql`lower(${restaurants.cuisine}) like ${"%" + params.cuisine.trim().toLowerCase() + "%"}`
    );
  }
  if (params.minRating !== undefined) {
    conditions.push(sql`${restaurants.rating} >= ${params.minRating}`);
  }

  const cityRestaurants = await db
    .select({
      id: restaurants.id,
      name: restaurants.name,
      city: restaurants.city,
      cuisine: restaurants.cuisine,
      lat: restaurants.lat,
      lng: restaurants.lng,
      rating: restaurants.rating,
      openHours: restaurants.openHours,
      isOpen: restaurants.isOpen,
      priceBand: restaurants.priceBand,
    })
    .from(restaurants)
    .where(and(...conditions));

  if (cityRestaurants.length === 0) {
    return {
      city: profile.city,
      applied_diet: profile.diet,
      excluded_allergens: effectiveExclusions,
      restaurants: [],
    };
  }

  const restIds = cityRestaurants.map((r) => r.id);
  const restDishes = await db
    .select({
      id: dishes.id,
      restaurantId: dishes.restaurantId,
      name: dishes.name,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      spiceLevel: dishes.spiceLevel,
      allergens: dishes.allergens,
      price: dishes.price,
      prepMinutes: dishes.prepMinutes,
      rating: dishes.rating,
    })
    .from(dishes)
    .where(inArray(dishes.restaurantId, restIds));

  const dishesByRest = new Map<string, typeof restDishes>();
  for (const d of restDishes) {
    const arr = dishesByRest.get(d.restaurantId) ?? [];
    arr.push(d);
    dishesByRest.set(d.restaurantId, arr);
  }

  const q = params.query?.trim().toLowerCase() || "";
  const results: RestaurantSummaryDTO[] = [];

  for (const r of cityRestaurants) {
    const rNameMatch = q ? r.name.toLowerCase().includes(q) : false;
    const rCuisineMatch = q ? r.cuisine.toLowerCase().includes(q) : false;
    const rawList = dishesByRest.get(r.id) ?? [];

    const openStatus = isRestaurantAcceptingOrders(
      { isOpen: r.isOpen, openHours: r.openHours },
      { now, enforceOpenHours }
    );

    const safeDishes: DishDTO[] = [];
    for (const d of rawList) {
      // Safety rules 1 & 2 always enforced
      if (!isDishAllowedForDiet(d, profile.diet)) continue;
      if (findBlockedAllergens(d.allergens, effectiveExclusions).length > 0) {
        continue;
      }

      // Optional veg filter (cannot widen diet — already filtered above)
      if (params.veg === true && d.vegType !== "veg") continue;
      if (typeof params.veg === "string" && d.vegType !== params.veg) continue;

      if (params.maxPrice !== undefined && d.price > params.maxPrice) continue;
      if (params.spice !== undefined && d.spiceLevel < params.spice) continue;
      if (params.maxSpice !== undefined && d.spiceLevel > params.maxSpice) {
        continue;
      }

      const eta = calculateEtaMinutes(
        d.prepMinutes,
        profile.lat,
        profile.lng,
        r.lat,
        r.lng
      );
      if (params.maxEta !== undefined && eta > params.maxEta) continue;

      if (q && !rNameMatch && !rCuisineMatch && !d.name.toLowerCase().includes(q)) {
        continue;
      }

      safeDishes.push({
        id: d.id,
        restaurant_id: d.restaurantId,
        name: d.name,
        veg_type: d.vegType as VegType,
        jain_friendly: d.jainFriendly,
        spice_level: d.spiceLevel,
        allergens: d.allergens,
        price: d.price,
        prep_minutes: d.prepMinutes,
        eta_minutes: eta,
        rating: d.rating,
      });
    }

    if (safeDishes.length === 0) continue;

    safeDishes.sort((a, b) => b.rating - a.rating || a.price - b.price);
    const minEta = Math.min(...safeDishes.map((d) => d.eta_minutes));

    results.push({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      rating: r.rating,
      open_hours: r.openHours,
      is_open: r.isOpen,
      accepting_orders: openStatus.open,
      closed_reason: openStatus.reason ?? null,
      price_band: r.priceBand,
      eta_minutes: minEta,
      safe_dish_count: safeDishes.length,
      sample_dishes: safeDishes.slice(0, 5),
    });
  }

  // Prefer open restaurants first, then higher rating, then faster ETA
  results.sort(
    (a, b) =>
      Number(b.accepting_orders) - Number(a.accepting_orders) ||
      b.rating - a.rating ||
      a.eta_minutes - b.eta_minutes
  );

  return {
    city: profile.city,
    applied_diet: profile.diet,
    excluded_allergens: effectiveExclusions,
    restaurants: results.slice(0, limit),
  };
}

export async function getRestaurantMenu(
  userId: string,
  restaurantId: string,
  options: {
    excludeAllergens?: string[];
    maxPrice?: number;
    maxEta?: number;
    spice?: number;
    maxSpice?: number;
    now?: Date;
    enforceOpenHours?: boolean;
  } = {},
  dbOverride?: TwiggyDb
): Promise<RestaurantMenuDTO> {
  const db = dbOverride ?? (await getDb());
  const profile = await getProfile(userId, db);
  const effectiveExclusions = mergeAllergenExclusions(
    profile.allergens,
    options.excludeAllergens
  );
  const now = options.now ?? new Date();
  const enforceOpenHours = options.enforceOpenHours ?? isOpenHoursEnforced();

  // Explicitly omit `description` column!
  const rows = await db
    .select({
      id: restaurants.id,
      name: restaurants.name,
      city: restaurants.city,
      cuisine: restaurants.cuisine,
      lat: restaurants.lat,
      lng: restaurants.lng,
      rating: restaurants.rating,
      openHours: restaurants.openHours,
      isOpen: restaurants.isOpen,
      priceBand: restaurants.priceBand,
    })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);

  const r = rows[0];
  if (!r) {
    throw new AppError(
      ERROR_CODES.NOT_FOUND,
      `Restaurant "${restaurantId}" was not found.`,
      404
    );
  }

  const openStatus = isRestaurantAcceptingOrders(
    { isOpen: r.isOpen, openHours: r.openHours },
    { now, enforceOpenHours }
  );

  const dishRows = await db
    .select({
      id: dishes.id,
      restaurantId: dishes.restaurantId,
      name: dishes.name,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      spiceLevel: dishes.spiceLevel,
      allergens: dishes.allergens,
      price: dishes.price,
      prepMinutes: dishes.prepMinutes,
      rating: dishes.rating,
    })
    .from(dishes)
    .where(eq(dishes.restaurantId, r.id));

  const safeDishes: DishDTO[] = [];
  for (const d of dishRows) {
    // Safety rules 1 & 2 enforced in menu results
    if (!isDishAllowedForDiet(d, profile.diet)) continue;
    if (findBlockedAllergens(d.allergens, effectiveExclusions).length > 0) {
      continue;
    }
    if (options.maxPrice !== undefined && d.price > options.maxPrice) continue;
    if (options.spice !== undefined && d.spiceLevel < options.spice) continue;
    if (options.maxSpice !== undefined && d.spiceLevel > options.maxSpice) {
      continue;
    }
    const eta = calculateEtaMinutes(
      d.prepMinutes,
      profile.lat,
      profile.lng,
      r.lat,
      r.lng
    );
    if (options.maxEta !== undefined && eta > options.maxEta) continue;

    safeDishes.push({
      id: d.id,
      restaurant_id: d.restaurantId,
      name: d.name,
      veg_type: d.vegType as VegType,
      jain_friendly: d.jainFriendly,
      spice_level: d.spiceLevel,
      allergens: d.allergens,
      price: d.price,
      prep_minutes: d.prepMinutes,
      eta_minutes: eta,
      rating: d.rating,
    });
  }

  safeDishes.sort((a, b) => b.rating - a.rating || a.price - b.price);

  return {
    restaurant: {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      rating: r.rating,
      open_hours: r.openHours,
      is_open: r.isOpen,
      accepting_orders: openStatus.open,
      closed_reason: openStatus.reason ?? null,
      price_band: r.priceBand,
    },
    applied_diet: profile.diet,
    excluded_allergens: effectiveExclusions,
    dishes: safeDishes,
  };
}
