import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { normalizeAllergens } from "@/lib/domain";
import { dishes, restaurants } from "./schema";
import type { TwiggyDb } from "./client";

const RawRestaurantSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  open_hours: z.string().min(1),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

const RawDishSchema = z.object({
  id: z.string().min(1),
  restaurant_id: z.string().min(1),
  name: z.string().min(1),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number(),
});

export function resolveDataDir(explicitDir?: string): string {
  if (explicitDir && fs.existsSync(explicitDir)) {
    return explicitDir;
  }
  const candidates = [
    path.resolve(process.cwd(), "data"),
    path.resolve(process.cwd(), "../../data"),
    path.resolve(__dirname, "../../../../data"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "restaurants.json"))) {
      return dir;
    }
  }
  throw new Error(
    `Could not locate data directory containing restaurants.json (tried: ${candidates.join(", ")})`
  );
}

export async function seedDatabase(
  db: TwiggyDb,
  options?: { dataDir?: string }
): Promise<{ restaurantsCount: number; dishesCount: number }> {
  const dataDir = resolveDataDir(options?.dataDir);
  const rawRestaurants = JSON.parse(
    fs.readFileSync(path.join(dataDir, "restaurants.json"), "utf8")
  );
  const rawDishes = JSON.parse(
    fs.readFileSync(path.join(dataDir, "dishes.json"), "utf8")
  );

  const parsedRestaurants = z.array(RawRestaurantSchema).parse(rawRestaurants);
  const parsedDishes = z.array(RawDishSchema).parse(rawDishes);

  const restaurantRows = parsedRestaurants.map((r) => ({
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description: r.description,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    openHours: r.open_hours,
    isOpen: r.is_open,
    priceBand: r.price_band,
  }));

  const dishRows = parsedDishes.map((d) => ({
    id: d.id,
    restaurantId: d.restaurant_id,
    name: d.name,
    vegType: d.veg_type,
    jainFriendly: d.jain_friendly,
    spiceLevel: d.spice_level,
    allergens: normalizeAllergens(d.allergens),
    price: d.price,
    prepMinutes: d.prep_minutes,
    rating: d.rating,
  }));

  await db.transaction(async (tx) => {
    // Upsert restaurants in chunks
    const rChunkSize = 50;
    for (let i = 0; i < restaurantRows.length; i += rChunkSize) {
      const chunk = restaurantRows.slice(i, i + rChunkSize);
      await tx
        .insert(restaurants)
        .values(chunk)
        .onConflictDoUpdate({
          target: restaurants.id,
          set: {
            name: sql`excluded.name`,
            city: sql`excluded.city`,
            cuisine: sql`excluded.cuisine`,
            description: sql`excluded.description`,
            lat: sql`excluded.lat`,
            lng: sql`excluded.lng`,
            rating: sql`excluded.rating`,
            openHours: sql`excluded.open_hours`,
            isOpen: sql`excluded.is_open`,
            priceBand: sql`excluded.price_band`,
          },
        });
    }

    // Upsert dishes in chunks
    const dChunkSize = 200;
    for (let i = 0; i < dishRows.length; i += dChunkSize) {
      const chunk = dishRows.slice(i, i + dChunkSize);
      await tx
        .insert(dishes)
        .values(chunk)
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`,
            name: sql`excluded.name`,
            vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`,
            spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            price: sql`excluded.price`,
            prepMinutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
          },
        });
    }
  });

  return {
    restaurantsCount: restaurantRows.length,
    dishesCount: dishRows.length,
  };
}
