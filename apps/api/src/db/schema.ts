import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export interface ConfirmationItemSnapshot {
  dishId: string;
  dishName: string;
  unitPrice: number;
  quantity: number;
  vegType: string;
  jainFriendly: boolean;
  allergens: string[];
  spiceLevel: number;
  prepMinutes: number;
}

export interface SessionConstraints {
  extraExcludedAllergens?: string[];
  maxTotal?: number;
  maxEta?: number;
  maxSpice?: number;
  minSpice?: number;
  cuisine?: string;
}

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const profiles = pgTable(
  "profiles",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    address: text("address").notNull(),
    city: text("city").notNull(),
    diet: text("diet").notNull(),
    allergens: text("allergens")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    budget: integer("budget").notNull().default(500),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("profiles_city_idx").on(table.city)]
);

export const authTokens = pgTable(
  "auth_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("auth_tokens_user_id_idx").on(table.userId),
    index("auth_tokens_expires_at_idx").on(table.expiresAt),
  ]
);

export const restaurants = pgTable(
  "restaurants",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    city: text("city").notNull(),
    cuisine: text("cuisine").notNull(),
    description: text("description").notNull(),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    rating: doublePrecision("rating").notNull(),
    openHours: text("open_hours").notNull(),
    isOpen: boolean("is_open").notNull(),
    priceBand: integer("price_band").notNull(),
  },
  (table) => [
    index("restaurants_city_idx").on(table.city),
    index("restaurants_city_cuisine_idx").on(table.city, table.cuisine),
    index("restaurants_city_rating_idx").on(table.city, table.rating),
    index("restaurants_name_idx").on(table.name),
  ]
);

export const dishes = pgTable(
  "dishes",
  {
    id: text("id").primaryKey(),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    vegType: text("veg_type").notNull(),
    jainFriendly: boolean("jain_friendly").notNull(),
    spiceLevel: integer("spice_level").notNull(),
    allergens: text("allergens")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    price: integer("price").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
    rating: doublePrecision("rating").notNull(),
  },
  (table) => [
    index("dishes_restaurant_id_idx").on(table.restaurantId),
    index("dishes_veg_type_idx").on(table.vegType),
    index("dishes_price_idx").on(table.price),
    index("dishes_spice_level_idx").on(table.spiceLevel),
  ]
);

export const carts = pgTable(
  "carts",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id").references(() => restaurants.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("carts_user_id_idx").on(table.userId)]
);

export const cartItems = pgTable(
  "cart_items",
  {
    id: text("id").primaryKey(),
    cartId: text("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("cart_items_cart_dish_uidx").on(table.cartId, table.dishId),
    index("cart_items_cart_id_idx").on(table.cartId),
  ]
);

export const confirmations = pgTable(
  "confirmations",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    cartSnapshotHash: text("cart_snapshot_hash").notNull(),
    total: integer("total").notNull(),
    address: text("address").notNull(),
    itemsSnapshot: jsonb("items_snapshot")
      .$type<ConfirmationItemSnapshot[]>()
      .notNull(),
    requiresReconfirmation: boolean("requires_reconfirmation")
      .notNull()
      .default(false),
    isReconfirmation: boolean("is_reconfirmation").notNull().default(false),
    parentConfirmationId: text("parent_confirmation_id"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("confirmations_user_id_idx").on(table.userId),
    index("confirmations_user_expires_idx").on(table.userId, table.expiresAt),
    index("confirmations_expires_at_idx").on(table.expiresAt),
  ]
);

export const orders = pgTable(
  "orders",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    restaurantId: text("restaurant_id")
      .notNull()
      .references(() => restaurants.id),
    restaurantName: text("restaurant_name").notNull(),
    confirmationId: text("confirmation_id")
      .notNull()
      .unique()
      .references(() => confirmations.id),
    total: integer("total").notNull(),
    etaMinutes: integer("eta_minutes").notNull(),
    address: text("address").notNull(),
    statusOverride: text("status_override"),
    placedAt: timestamp("placed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  },
  (table) => [
    index("orders_user_placed_idx").on(table.userId, table.placedAt),
    index("orders_restaurant_id_idx").on(table.restaurantId),
  ]
);

export const orderItems = pgTable(
  "order_items",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    dishId: text("dish_id")
      .notNull()
      .references(() => dishes.id),
    dishName: text("dish_name").notNull(),
    unitPrice: integer("unit_price").notNull(),
    quantity: integer("quantity").notNull(),
    vegType: text("veg_type").notNull(),
    allergens: text("allergens")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    spiceLevel: integer("spice_level").notNull(),
    prepMinutes: integer("prep_minutes").notNull(),
  },
  (table) => [index("order_items_order_id_idx").on(table.orderId)]
);

export const chatSessions = pgTable(
  "chat_sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    pendingConfirmationId: text("pending_confirmation_id"),
    pendingTotal: integer("pending_total"),
    pendingIsReconfirmation: boolean("pending_is_reconfirmation")
      .notNull()
      .default(false),
    constraints: jsonb("constraints")
      .$type<SessionConstraints>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("chat_sessions_user_id_idx").on(table.userId)]
);
