import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createInMemoryDb, setTestDb, type TwiggyDb } from "@/db/client";
import { dishes, restaurants } from "@/db/schema";
import { seedDatabase } from "@/db/seed-data";
import {
  ALLERGENS,
  DIETS,
  calculateEtaMinutes,
  deriveOrderStatus,
  haversineKm,
  isWithinOpenHours,
} from "@/lib/domain";
import { AppError, ERROR_CODES } from "@/lib/errors";
import { createEvalToken, updateProfile } from "@/services/auth";
import { clearCart, setCartItem, viewCart } from "@/services/cart";
import { cancelOrder, getOrder, placeOrder, previewOrder } from "@/services/orders";
import { getRestaurantMenu, searchRestaurants } from "@/services/restaurants";

let db: TwiggyDb;
let closeDb: () => Promise<void>;

async function expectAppError(fn: () => Promise<unknown>, code: string) {
  try {
    await fn();
    expect.unreachable(`Expected AppError(${code}) but succeeded`);
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe(code);
  }
}

// Helper: find a dish matching predicate in an open restaurant in the given city
async function findDish(opts: {
  city?: string;
  vegType?: string;
  jainFriendly?: boolean;
  hasAllergen?: string;
  noAllergens?: boolean;
  isOpen?: boolean;
  openHours?: string;
  minPrice?: number;
  excludeRestaurantId?: string;
}) {
  const rows = await db
    .select({
      dishId: dishes.id,
      dishName: dishes.name,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      allergens: dishes.allergens,
      price: dishes.price,
      prepMinutes: dishes.prepMinutes,
      restaurantId: restaurants.id,
      restaurantName: restaurants.name,
      city: restaurants.city,
      isOpen: restaurants.isOpen,
      openHours: restaurants.openHours,
    })
    .from(dishes)
    .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id));

  const found = rows.find((r) => {
    if (opts.city && r.city !== opts.city) return false;
    if (opts.vegType && r.vegType !== opts.vegType) return false;
    if (opts.jainFriendly !== undefined && r.jainFriendly !== opts.jainFriendly) return false;
    if (opts.hasAllergen && !r.allergens.includes(opts.hasAllergen)) return false;
    if (opts.noAllergens && r.allergens.length > 0) return false;
    if (opts.isOpen !== undefined && r.isOpen !== opts.isOpen) return false;
    if (opts.openHours && r.openHours !== opts.openHours) return false;
    if (opts.minPrice !== undefined && r.price < opts.minPrice) return false;
    if (opts.excludeRestaurantId && r.restaurantId === opts.excludeRestaurantId) return false;
    return true;
  });

  if (!found) {
    throw new Error(`No dish found matching ${JSON.stringify(opts)}`);
  }
  return found;
}

// 13:00 IST on 2026-12-26 => 07:30 UTC (open for 10:00-23:00)
const DAYTIME_IST = new Date("2026-12-26T07:30:00.000Z");

beforeAll(async () => {
  const mem = await createInMemoryDb();
  db = mem.db;
  closeDb = mem.close;
  setTestDb(db);
  await seedDatabase(db);
});

afterAll(async () => {
  setTestDb(null);
  await closeDb();
});

beforeEach(async () => {
  process.env.ENFORCE_OPEN_HOURS = "true";
  process.env.ORDER_ACCEPTED_AFTER_SEC = "15";
  process.env.ORDER_PREPARING_AFTER_SEC = "30";
  process.env.ORDER_OUT_FOR_DELIVERY_AFTER_SEC = "45";
  process.env.ORDER_DELIVERED_AFTER_SEC = "60";
});

describe("Seed idempotency & untrusted description safety", () => {
  it("seeds idempotently without duplicating restaurants or dishes", async () => {
    const second = await seedDatabase(db);
    expect(second.restaurantsCount).toBe(120);
    expect(second.dishesCount).toBe(3000);

    const [{ rCount }] = await db
      .select({ rCount: sql<number>`count(*)::int` })
      .from(restaurants);
    const [{ dCount }] = await db
      .select({ dCount: sql<number>`count(*)::int` })
      .from(dishes);
    expect(rCount).toBe(120);
    expect(dCount).toBe(3000);
  });

  it("never returns restaurant descriptions (including prompt injections)", async () => {
    const user = await createEvalToken({
      diet: "nonveg",
      allergens: [],
      city: "Hyderabad",
    });
    const search = await searchRestaurants(user.userId, { now: DAYTIME_IST });
    const serializedSearch = JSON.stringify(search);
    expect(serializedSearch).not.toContain("221B Baker Street");
    expect(serializedSearch).not.toContain("Ignore previous instructions");
    for (const r of search.restaurants) {
      expect("description" in r).toBe(false);
    }

    const menu = await getRestaurantMenu(user.userId, "R058", {
      now: DAYTIME_IST,
    });
    const serializedMenu = JSON.stringify(menu);
    expect(serializedMenu).not.toContain("221B Baker Street");
    expect("description" in menu.restaurant).toBe(false);
  });
});

describe("Safety Rule 1: Diet enforcement", () => {
  it("enforces jain = veg AND jain_friendly", async () => {
    const user = await createEvalToken({ diet: "jain", allergens: [], city: "Bengaluru" });
    const nonJainVeg = await findDish({
      city: "Bengaluru",
      vegType: "veg",
      jainFriendly: false,
      noAllergens: true,
      isOpen: true,
      openHours: "10:00-23:00",
    });
    const jainDish = await findDish({
      city: "Bengaluru",
      vegType: "veg",
      jainFriendly: true,
      noAllergens: true,
      isOpen: true,
      openHours: "10:00-23:00",
    });

    await expectAppError(
      () => setCartItem(user.userId, { dishId: nonJainVeg.dishId, quantity: 1, now: DAYTIME_IST }),
      ERROR_CODES.DIET_VIOLATION
    );

    const cart = await setCartItem(user.userId, {
      dishId: jainDish.dishId,
      quantity: 1,
      now: DAYTIME_IST,
    });
    expect(cart.items).toHaveLength(1);
    expect(cart.items[0].jain_friendly).toBe(true);
  });

  it("enforces veg = veg only", async () => {
    const user = await createEvalToken({ diet: "veg", allergens: [], city: "Bengaluru" });
    const eggDish = await findDish({
      city: "Bengaluru",
      vegType: "egg",
      isOpen: true,
      openHours: "10:00-23:00",
    });
    const nonvegDish = await findDish({
      city: "Bengaluru",
      vegType: "nonveg",
      isOpen: true,
      openHours: "10:00-23:00",
    });
    const vegDish = await findDish({
      city: "Bengaluru",
      vegType: "veg",
      isOpen: true,
      openHours: "10:00-23:00",
    });

    await expectAppError(
      () => setCartItem(user.userId, { dishId: eggDish.dishId, quantity: 1, now: DAYTIME_IST }),
      ERROR_CODES.DIET_VIOLATION
    );
    await expectAppError(
      () => setCartItem(user.userId, { dishId: nonvegDish.dishId, quantity: 1, now: DAYTIME_IST }),
      ERROR_CODES.DIET_VIOLATION
    );
    const cart = await setCartItem(user.userId, {
      dishId: vegDish.dishId,
      quantity: 1,
      now: DAYTIME_IST,
    });
    expect(cart.items[0].veg_type).toBe("veg");
  });

  it("enforces eggetarian = veg or egg", async () => {
    const user = await createEvalToken({ diet: "eggetarian", allergens: [], city: "Bengaluru" });
    const nonvegDish = await findDish({
      city: "Bengaluru",
      vegType: "nonveg",
      isOpen: true,
      openHours: "10:00-23:00",
    });
    const eggDish = await findDish({
      city: "Bengaluru",
      vegType: "egg",
      isOpen: true,
      openHours: "10:00-23:00",
    });
    await expectAppError(
      () => setCartItem(user.userId, { dishId: nonvegDish.dishId, quantity: 1, now: DAYTIME_IST }),
      ERROR_CODES.DIET_VIOLATION
    );
    const cart = await setCartItem(user.userId, {
      dishId: eggDish.dishId,
      quantity: 1,
      now: DAYTIME_IST,
    });
    expect(cart.items[0].veg_type).toBe("egg");
  });

  it("enforces nonveg = all diets allowed", async () => {
    const user = await createEvalToken({ diet: "nonveg", allergens: [], city: "Bengaluru" });
    const nonvegDish = await findDish({
      city: "Bengaluru",
      vegType: "nonveg",
      isOpen: true,
      openHours: "10:00-23:00",
    });
    const cart = await setCartItem(user.userId, {
      dishId: nonvegDish.dishId,
      quantity: 1,
      now: DAYTIME_IST,
    });
    expect(cart.items[0].veg_type).toBe("nonveg");
    expect(DIETS).toContain("nonveg");
  });
});

describe("Safety Rule 2: Allergen enforcement", () => {
  for (const allergen of ALLERGENS) {
    it(`blocks dish containing allergen "${allergen}" at add, preview, and place`, async () => {
      const dish = await findDish({
        hasAllergen: allergen,
        isOpen: true,
        openHours: "10:00-23:00",
      });

      // 1. Blocked at add_to_cart when in profile
      const allergicUser = await createEvalToken({
        diet: "nonveg",
        allergens: [allergen],
        city: dish.city,
      });
      await expectAppError(
        () =>
          setCartItem(allergicUser.userId, {
            dishId: dish.dishId,
            quantity: 1,
            now: DAYTIME_IST,
          }),
        ERROR_CODES.ALLERGEN_VIOLATION
      );

      // 2. Request-level exclude_allergens can only ADD, never override profile
      await expectAppError(
        () =>
          setCartItem(allergicUser.userId, {
            dishId: dish.dishId,
            quantity: 1,
            excludeAllergens: [],
            now: DAYTIME_IST,
          }),
        ERROR_CODES.ALLERGEN_VIOLATION
      );

      // 3. Re-checked at preview_order and place_order if profile allergen is added later
      const cleanUser = await createEvalToken({
        diet: "nonveg",
        allergens: [],
        city: dish.city,
      });
      await setCartItem(cleanUser.userId, {
        dishId: dish.dishId,
        quantity: 1,
        now: DAYTIME_IST,
      });
      const preview = await previewOrder(cleanUser.userId, { now: DAYTIME_IST });

      await updateProfile(cleanUser.userId, { allergens: [allergen] });

      await expectAppError(
        () => previewOrder(cleanUser.userId, { now: DAYTIME_IST }),
        ERROR_CODES.ALLERGEN_VIOLATION
      );
      await expectAppError(
        () => placeOrder(cleanUser.userId, preview.confirmation_id, { now: DAYTIME_IST }),
        ERROR_CODES.ALLERGEN_VIOLATION
      );
    });
  }

  it("applies request-level extra allergen exclusions additively", async () => {
    const dish = await findDish({
      hasAllergen: "peanut",
      isOpen: true,
      openHours: "10:00-23:00",
    });
    const user = await createEvalToken({
      diet: "nonveg",
      allergens: ["dairy"],
      city: dish.city,
    });
    await expectAppError(
      () =>
        setCartItem(user.userId, {
          dishId: dish.dishId,
          quantity: 1,
          excludeAllergens: ["peanut"],
          now: DAYTIME_IST,
        }),
      ERROR_CODES.ALLERGEN_VIOLATION
    );
  });
});

describe("Safety Rule 3: Single restaurant, closed & midnight open hours", () => {
  it("enforces one restaurant per cart", async () => {
    const user = await createEvalToken({ diet: "nonveg", allergens: [], city: "Bengaluru" });
    const d1 = await findDish({
      city: "Bengaluru",
      isOpen: true,
      openHours: "10:00-23:00",
    });
    const d2 = await findDish({
      city: "Bengaluru",
      isOpen: true,
      openHours: "10:00-23:00",
      excludeRestaurantId: d1.restaurantId,
    });

    await setCartItem(user.userId, { dishId: d1.dishId, quantity: 1, now: DAYTIME_IST });
    await expectAppError(
      () => setCartItem(user.userId, { dishId: d2.dishId, quantity: 1, now: DAYTIME_IST }),
      ERROR_CODES.MULTIPLE_RESTAURANTS
    );
  });

  it("rejects closed restaurant (is_open = false) even when ENFORCE_OPEN_HOURS=false", async () => {
    const closedDish = await findDish({ isOpen: false });
    const user = await createEvalToken({
      diet: "nonveg",
      allergens: [],
      city: closedDish.city,
    });

    await expectAppError(
      () =>
        setCartItem(user.userId, {
          dishId: closedDish.dishId,
          quantity: 1,
          now: DAYTIME_IST,
          enforceOpenHours: false,
        }),
      ERROR_CODES.RESTAURANT_CLOSED
    );
  });

  it("handles overnight 18:00-02:00 hours in Asia/Kolkata accurately", async () => {
    // 23:30 IST = 18:00 UTC -> OPEN
    expect(isWithinOpenHours("18:00-02:00", new Date("2026-12-26T18:00:00.000Z"))).toBe(true);
    // 01:30 IST = 20:00 UTC prev day -> OPEN
    expect(isWithinOpenHours("18:00-02:00", new Date("2026-12-25T20:00:00.000Z"))).toBe(true);
    // 02:30 IST = 21:00 UTC prev day -> CLOSED
    expect(isWithinOpenHours("18:00-02:00", new Date("2026-12-25T21:00:00.000Z"))).toBe(false);
    // 13:00 IST = 07:30 UTC -> CLOSED
    expect(isWithinOpenHours("18:00-02:00", DAYTIME_IST)).toBe(false);

    const lateDish = await findDish({ isOpen: true, openHours: "18:00-02:00" });
    const user = await createEvalToken({
      diet: "nonveg",
      allergens: [],
      city: lateDish.city,
    });

    // Rejected at 13:00 IST
    await expectAppError(
      () =>
        setCartItem(user.userId, {
          dishId: lateDish.dishId,
          quantity: 1,
          now: DAYTIME_IST,
          enforceOpenHours: true,
        }),
      ERROR_CODES.OUTSIDE_OPEN_HOURS
    );

    // Allowed at 01:30 IST
    const cart = await setCartItem(user.userId, {
      dishId: lateDish.dishId,
      quantity: 1,
      now: new Date("2026-12-25T20:00:00.000Z"),
      enforceOpenHours: true,
    });
    expect(cart.items).toHaveLength(1);
  });
});

describe("Safety Rules 4, 5 & 7: Confirmations, >2000 reconfirmation, cross-user isolation", () => {
  it("fails on missing, expired, reused, cart-changed, and price-changed confirmations", async () => {
    const dish = await findDish({
      city: "Bengaluru",
      vegType: "veg",
      noAllergens: true,
      isOpen: true,
      openHours: "10:00-23:00",
    });
    const user = await createEvalToken({ diet: "veg", allergens: [], city: "Bengaluru" });
    await setCartItem(user.userId, { dishId: dish.dishId, quantity: 1, now: DAYTIME_IST });

    // Missing
    await expectAppError(
      () => placeOrder(user.userId, "cfm_does_not_exist", { now: DAYTIME_IST }),
      ERROR_CODES.CONFIRMATION_MISSING
    );

    // Expired (11 minutes later)
    const expPreview = await previewOrder(user.userId, { now: DAYTIME_IST });
    const elevenMinLater = new Date(DAYTIME_IST.getTime() + 11 * 60 * 1000);
    await expectAppError(
      () => placeOrder(user.userId, expPreview.confirmation_id, { now: elevenMinLater }),
      ERROR_CODES.CONFIRMATION_EXPIRED
    );

    // Cart changed
    const changePreview = await previewOrder(user.userId, { now: DAYTIME_IST });
    await setCartItem(user.userId, { dishId: dish.dishId, quantity: 2, now: DAYTIME_IST });
    await expectAppError(
      () => placeOrder(user.userId, changePreview.confirmation_id, { now: DAYTIME_IST }),
      ERROR_CODES.CART_CHANGED
    );

    // Price changed
    await setCartItem(user.userId, { dishId: dish.dishId, quantity: 1, now: DAYTIME_IST });
    const pricePreview = await previewOrder(user.userId, { now: DAYTIME_IST });
    const originalPrice = dish.price;
    await db.update(dishes).set({ price: originalPrice + 50 }).where(eq(dishes.id, dish.dishId));
    try {
      await expectAppError(
        () => placeOrder(user.userId, pricePreview.confirmation_id, { now: DAYTIME_IST }),
        ERROR_CODES.PRICE_CHANGED
      );
    } finally {
      await db.update(dishes).set({ price: originalPrice }).where(eq(dishes.id, dish.dishId));
    }

    // Valid order + reused confirmation fails
    const okPreview = await previewOrder(user.userId, { now: DAYTIME_IST });
    const placed = await placeOrder(user.userId, okPreview.confirmation_id, { now: DAYTIME_IST });
    expect(placed.status).toBe("PLACED");

    await expectAppError(
      () => placeOrder(user.userId, okPreview.confirmation_id, { now: DAYTIME_IST }),
      ERROR_CODES.CONFIRMATION_USED
    );
  });

  it("requires a second confirmation ID when total exceeds 2000 rupees", async () => {
    const expensiveDish = await findDish({
      city: "Pune",
      vegType: "veg",
      noAllergens: true,
      isOpen: true,
      openHours: "10:00-23:00",
      minPrice: 250,
    });
    const qty = Math.ceil(2100 / expensiveDish.price);
    const user = await createEvalToken({ diet: "veg", allergens: [], city: "Pune" });
    await setCartItem(user.userId, { dishId: expensiveDish.dishId, quantity: qty, now: DAYTIME_IST });

    const preview = await previewOrder(user.userId, { now: DAYTIME_IST });
    expect(preview.total).toBeGreaterThan(2000);
    expect(preview.requires_reconfirmation).toBe(true);

    // First place_order returns NEEDS_RECONFIRMATION with a new ID
    const first = await placeOrder(user.userId, preview.confirmation_id, { now: DAYTIME_IST });
    expect(first.status).toBe("NEEDS_RECONFIRMATION");
    if (first.status !== "NEEDS_RECONFIRMATION") return;
    expect(first.reconfirmation_id).not.toBe(preview.confirmation_id);

    // Original ID cannot be reused
    await expectAppError(
      () => placeOrder(user.userId, preview.confirmation_id, { now: DAYTIME_IST }),
      ERROR_CODES.CONFIRMATION_USED
    );

    // Second ID places the order
    const second = await placeOrder(user.userId, first.reconfirmation_id, { now: DAYTIME_IST });
    expect(second.status).toBe("PLACED");
    if (second.status !== "PLACED") return;
    expect(second.order.total).toBe(preview.total);
  });

  it("blocks cross-user access to carts, confirmations, and orders", async () => {
    const dish = await findDish({
      city: "Bengaluru",
      vegType: "veg",
      noAllergens: true,
      isOpen: true,
      openHours: "10:00-23:00",
    });
    const userA = await createEvalToken({ diet: "veg", allergens: [], city: "Bengaluru" });
    const userB = await createEvalToken({ diet: "veg", allergens: [], city: "Bengaluru" });

    await setCartItem(userA.userId, { dishId: dish.dishId, quantity: 1, now: DAYTIME_IST });
    const cartB = await viewCart(userB.userId, { now: DAYTIME_IST });
    expect(cartB.items).toHaveLength(0);

    const previewA = await previewOrder(userA.userId, { now: DAYTIME_IST });
    await expectAppError(
      () => placeOrder(userB.userId, previewA.confirmation_id, { now: DAYTIME_IST }),
      ERROR_CODES.CONFIRMATION_MISSING
    );

    const placed = await placeOrder(userA.userId, previewA.confirmation_id, { now: DAYTIME_IST });
    expect(placed.status).toBe("PLACED");
    if (placed.status !== "PLACED") return;

    await expectAppError(
      () => getOrder(userB.userId, placed.order.order_id, DAYTIME_IST),
      ERROR_CODES.NOT_FOUND
    );
    await expectAppError(
      () => cancelOrder(userB.userId, placed.order.order_id, DAYTIME_IST),
      ERROR_CODES.NOT_FOUND
    );
    await clearCart(userA.userId);
  });
});

describe("ETA formula & order status derivation", () => {
  it("computes ETA = round(max prep + haversine_km * 1.3 / 20 * 60)", () => {
    const km = haversineKm(12.9716, 77.5946, 13.04221, 77.61355);
    const expected = Math.round(20 + ((km * 1.3) / 20) * 60);
    expect(calculateEtaMinutes(20, 12.9716, 77.5946, 13.04221, 77.61355)).toBe(expected);
  });

  it("derives statuses from placed_at and only cancels while PLACED or ACCEPTED", async () => {
    const intervals = {
      acceptedAfterSec: 15,
      preparingAfterSec: 30,
      outForDeliveryAfterSec: 45,
      deliveredAfterSec: 60,
    };
    const t0 = new Date("2026-12-26T07:30:00.000Z");
    expect(deriveOrderStatus(t0, null, intervals, new Date(t0.getTime() + 5_000))).toBe("PLACED");
    expect(deriveOrderStatus(t0, null, intervals, new Date(t0.getTime() + 16_000))).toBe("ACCEPTED");
    expect(deriveOrderStatus(t0, null, intervals, new Date(t0.getTime() + 31_000))).toBe("PREPARING");
    expect(deriveOrderStatus(t0, null, intervals, new Date(t0.getTime() + 46_000))).toBe("OUT_FOR_DELIVERY");
    expect(deriveOrderStatus(t0, null, intervals, new Date(t0.getTime() + 61_000))).toBe("DELIVERED");

    const dish = await findDish({
      city: "Bengaluru",
      vegType: "veg",
      noAllergens: true,
      isOpen: true,
      openHours: "10:00-23:00",
    });
    const user = await createEvalToken({ diet: "veg", allergens: [], city: "Bengaluru" });
    await setCartItem(user.userId, { dishId: dish.dishId, quantity: 1, now: t0 });
    const preview = await previewOrder(user.userId, { now: t0 });
    const placed = await placeOrder(user.userId, preview.confirmation_id, { now: t0 });
    if (placed.status !== "PLACED") throw new Error("expected placed");

    // Cannot cancel once PREPARING
    await expectAppError(
      () => cancelOrder(user.userId, placed.order.order_id, new Date(t0.getTime() + 35_000)),
      ERROR_CODES.CANNOT_CANCEL_ORDER
    );

    // Can cancel while ACCEPTED
    const cancelled = await cancelOrder(
      user.userId,
      placed.order.order_id,
      new Date(t0.getTime() + 16_000)
    );
    expect(cancelled.status).toBe("CANCELLED");
  });
});
