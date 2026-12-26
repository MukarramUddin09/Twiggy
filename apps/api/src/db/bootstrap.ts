import { sql } from "drizzle-orm";
import type { TwiggyDb } from "./client";

/**
 * Ensures all Twiggy tables and indexes exist.
 * Matches src/db/schema.ts identically. Used for PGlite local dev/tests;
 * for Neon Postgres deployments, run `drizzle-kit migrate` with the generated SQL.
 */
export async function ensureSchema(db: TwiggyDb): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS users (
      id text PRIMARY KEY,
      email text NOT NULL UNIQUE,
      password_hash text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS profiles (
      user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      lat double precision NOT NULL,
      lng double precision NOT NULL,
      address text NOT NULL,
      city text NOT NULL,
      diet text NOT NULL,
      allergens text[] NOT NULL DEFAULT '{}'::text[],
      budget integer NOT NULL DEFAULT 500,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS profiles_city_idx ON profiles(city)`
  );

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS auth_tokens (
      id text PRIMARY KEY,
      user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash text NOT NULL UNIQUE,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS auth_tokens_user_id_idx ON auth_tokens(user_id)`
  );
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS auth_tokens_expires_at_idx ON auth_tokens(expires_at)`
  );

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS restaurants (
      id text PRIMARY KEY,
      name text NOT NULL,
      city text NOT NULL,
      cuisine text NOT NULL,
      description text NOT NULL,
      lat double precision NOT NULL,
      lng double precision NOT NULL,
      rating double precision NOT NULL,
      open_hours text NOT NULL,
      is_open boolean NOT NULL,
      price_band integer NOT NULL
    )
  `);
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS restaurants_city_idx ON restaurants(city)`
  );
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS restaurants_city_cuisine_idx ON restaurants(city, cuisine)`
  );
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS restaurants_city_rating_idx ON restaurants(city, rating)`
  );
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS restaurants_name_idx ON restaurants(name)`
  );

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS dishes (
      id text PRIMARY KEY,
      restaurant_id text NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      name text NOT NULL,
      veg_type text NOT NULL,
      jain_friendly boolean NOT NULL,
      spice_level integer NOT NULL,
      allergens text[] NOT NULL DEFAULT '{}'::text[],
      price integer NOT NULL,
      prep_minutes integer NOT NULL,
      rating double precision NOT NULL
    )
  `);
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS dishes_restaurant_id_idx ON dishes(restaurant_id)`
  );
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS dishes_veg_type_idx ON dishes(veg_type)`
  );
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS dishes_price_idx ON dishes(price)`
  );
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS dishes_spice_level_idx ON dishes(spice_level)`
  );

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS carts (
      id text PRIMARY KEY,
      user_id text NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id text REFERENCES restaurants(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS carts_user_id_idx ON carts(user_id)`
  );

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS cart_items (
      id text PRIMARY KEY,
      cart_id text NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
      dish_id text NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
      quantity integer NOT NULL,
      added_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(
    sql`CREATE UNIQUE INDEX IF NOT EXISTS cart_items_cart_dish_uidx ON cart_items(cart_id, dish_id)`
  );
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS cart_items_cart_id_idx ON cart_items(cart_id)`
  );

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS confirmations (
      id text PRIMARY KEY,
      user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id text NOT NULL REFERENCES restaurants(id),
      cart_snapshot_hash text NOT NULL,
      total integer NOT NULL,
      address text NOT NULL,
      items_snapshot jsonb NOT NULL,
      requires_reconfirmation boolean NOT NULL DEFAULT false,
      is_reconfirmation boolean NOT NULL DEFAULT false,
      parent_confirmation_id text,
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      cancelled_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS confirmations_user_id_idx ON confirmations(user_id)`
  );
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS confirmations_user_expires_idx ON confirmations(user_id, expires_at)`
  );
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS confirmations_expires_at_idx ON confirmations(expires_at)`
  );

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS orders (
      id text PRIMARY KEY,
      user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id text NOT NULL REFERENCES restaurants(id),
      restaurant_name text NOT NULL,
      confirmation_id text NOT NULL UNIQUE REFERENCES confirmations(id),
      total integer NOT NULL,
      eta_minutes integer NOT NULL,
      address text NOT NULL,
      status_override text,
      placed_at timestamptz NOT NULL DEFAULT now(),
      cancelled_at timestamptz
    )
  `);
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS orders_user_placed_idx ON orders(user_id, placed_at)`
  );
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS orders_restaurant_id_idx ON orders(restaurant_id)`
  );

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS order_items (
      id text PRIMARY KEY,
      order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      dish_id text NOT NULL REFERENCES dishes(id),
      dish_name text NOT NULL,
      unit_price integer NOT NULL,
      quantity integer NOT NULL,
      veg_type text NOT NULL,
      allergens text[] NOT NULL DEFAULT '{}'::text[],
      spice_level integer NOT NULL,
      prep_minutes integer NOT NULL
    )
  `);
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS order_items_order_id_idx ON order_items(order_id)`
  );

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS chat_sessions (
      id text PRIMARY KEY,
      user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pending_confirmation_id text,
      pending_total integer,
      pending_is_reconfirmation boolean NOT NULL DEFAULT false,
      constraints jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(
    sql`CREATE INDEX IF NOT EXISTS chat_sessions_user_id_idx ON chat_sessions(user_id)`
  );
}
