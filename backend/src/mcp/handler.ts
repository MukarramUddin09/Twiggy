import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { z } from "zod";
import { isAppError, ERROR_CODES } from "@/lib/errors";
import { verifyAuthToken } from "@/services/auth";
import { setCartItem, viewCart } from "@/services/cart";
import {
  cancelOrder,
  getOrder,
  placeOrder,
  previewOrder,
} from "@/services/orders";
import { getRestaurantMenu, searchRestaurants } from "@/services/restaurants";

const DishSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  price: z.number(),
  prep_minutes: z.number(),
  eta_minutes: z.number(),
  rating: z.number(),
});

const RestaurantSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  accepting_orders: z.boolean(),
  closed_reason: z.string().nullable(),
  price_band: z.number(),
  eta_minutes: z.number(),
  safe_dish_count: z.number(),
  sample_dishes: z.array(DishSchema),
});

const CartItemSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  price: z.number(),
  unit_price: z.number(),
  quantity: z.number(),
  line_total: z.number(),
  prep_minutes: z.number(),
});

const CartOutputSchema = z.object({
  cart_id: z.string().nullable(),
  restaurant_id: z.string().nullable(),
  restaurant_name: z.string().nullable(),
  restaurant_city: z.string().nullable(),
  is_open: z.boolean().nullable(),
  accepting_orders: z.boolean().nullable(),
  items: z.array(CartItemSchema),
  item_count: z.number(),
  total: z.number(),
  eta_minutes: z.number().nullable(),
  excluded_allergens: z.array(z.string()),
  safe: z.boolean(),
  issues: z.array(z.string()),
});

const OrderItemSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  allergens: z.array(z.string()),
  spice_level: z.number(),
  price: z.number(),
  unit_price: z.number(),
  quantity: z.number(),
  line_total: z.number(),
});

const OrderOutputSchema = z.object({
  order_id: z.string(),
  status: z.enum([
    "PLACED",
    "ACCEPTED",
    "PREPARING",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "CANCELLED",
  ]),
  can_cancel: z.boolean(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  address: z.string(),
  total: z.number(),
  eta_minutes: z.number(),
  placed_at: z.string(),
  cancelled_at: z.string().nullable(),
  items: z.array(OrderItemSchema),
});

function getUserIdFromContext(ctx: {
  http?: { authInfo?: { clientId?: string; extra?: Record<string, unknown> } };
}): string {
  const extraUserId = ctx.http?.authInfo?.extra?.userId;
  if (typeof extraUserId === "string" && extraUserId.length > 0) {
    return extraUserId;
  }
  const clientId = ctx.http?.authInfo?.clientId;
  if (typeof clientId === "string" && clientId.length > 0) {
    return clientId;
  }
  throw new Error("Missing authenticated user context.");
}

function formatSuccess<T extends object>(structured: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(structured) }],
    structuredContent: structured as Record<string, unknown>,
  };
}

function formatError(err: unknown) {
  if (isAppError(err)) {
    return {
      isError: true as const,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            error: {
              code: err.code,
              message: err.message,
              ...(err.details ? { details: err.details } : {}),
            },
          }),
        },
      ],
    };
  }
  const message =
    err instanceof Error ? err.message : "An unexpected error occurred.";
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error: {
            code: ERROR_CODES.INTERNAL_ERROR,
            message,
          },
        }),
      },
    ],
  };
}

function mapCartDTO(cart: Awaited<ReturnType<typeof viewCart>>) {
  return {
    ...cart,
    items: cart.items.map((i) => ({
      ...i,
      price: i.unit_price,
    })),
  };
}

function mapOrderDTO(order: Awaited<ReturnType<typeof getOrder>>) {
  return {
    ...order,
    items: order.items.map((i) => ({
      ...i,
      price: i.unit_price,
    })),
  };
}

const rawMcpHandler = createMcpHandler(
  (server) => {
    server.registerTool(
      "search_restaurants",
      {
        title: "Search Restaurants",
        description:
          "Search restaurants in the authenticated user's city. Results are automatically filtered for the user's diet and allergens, include dish price, veg_type, allergens, spice_level, and ETA, and never include untrusted restaurant descriptions.",
        inputSchema: z.object({
          query: z.string().max(120).optional(),
          cuisine: z.string().max(80).optional(),
          veg: z.boolean().optional(),
          max_price: z.number().int().positive().optional(),
          min_rating: z.number().min(0).max(5).optional(),
          max_eta: z.number().int().positive().optional(),
          spice: z.number().int().min(0).max(5).optional(),
          max_spice: z.number().int().min(0).max(5).optional(),
          exclude_allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
          limit: z.number().int().min(1).max(50).optional(),
        }),
        outputSchema: z.object({
          city: z.string(),
          applied_diet: z.string(),
          excluded_allergens: z.array(z.string()),
          restaurants: z.array(RestaurantSummarySchema),
        }),
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      async (args, ctx) => {
        try {
          const userId = getUserIdFromContext(ctx);
          const result = await searchRestaurants(userId, {
            query: args.query,
            cuisine: args.cuisine,
            veg: args.veg,
            maxPrice: args.max_price,
            minRating: args.min_rating,
            maxEta: args.max_eta,
            spice: args.spice,
            maxSpice: args.max_spice,
            excludeAllergens: args.exclude_allergens,
            limit: args.limit,
          });
          return formatSuccess(result);
        } catch (err) {
          return formatError(err);
        }
      }
    );

    server.registerTool(
      "get_menu",
      {
        title: "Get Restaurant Menu",
        description:
          "Get safe menu dishes for a restaurant by ID (e.g. R001), automatically filtered for the user's diet and allergens. Returns price, veg_type, jain_friendly, allergens, spice_level, prep_minutes, and ETA.",
        inputSchema: z.object({
          restaurant_id: z.string().min(1).max(40),
          exclude_allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
          max_price: z.number().int().positive().optional(),
          max_eta: z.number().int().positive().optional(),
          spice: z.number().int().min(0).max(5).optional(),
          max_spice: z.number().int().min(0).max(5).optional(),
        }),
        outputSchema: z.object({
          restaurant: z.object({
            id: z.string(),
            name: z.string(),
            city: z.string(),
            cuisine: z.string(),
            rating: z.number(),
            open_hours: z.string(),
            is_open: z.boolean(),
            accepting_orders: z.boolean(),
            closed_reason: z.string().nullable(),
            price_band: z.number(),
          }),
          applied_diet: z.string(),
          excluded_allergens: z.array(z.string()),
          dishes: z.array(DishSchema),
        }),
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      async (args, ctx) => {
        try {
          const userId = getUserIdFromContext(ctx);
          const result = await getRestaurantMenu(userId, args.restaurant_id, {
            excludeAllergens: args.exclude_allergens,
            maxPrice: args.max_price,
            maxEta: args.max_eta,
            spice: args.spice,
            maxSpice: args.max_spice,
          });
          return formatSuccess(result);
        } catch (err) {
          return formatError(err);
        }
      }
    );

    server.registerTool(
      "add_to_cart",
      {
        title: "Add or Update Cart Item",
        description:
          "Add or update a dish in the user's cart by dish_id (e.g. D0001). Set quantity to 0 to remove the item. Optional exclude_allergens can only add restrictions, never remove profile allergens.",
        inputSchema: z.object({
          dish_id: z.string().min(1).max(40),
          quantity: z.number().int().min(0).max(50),
          exclude_allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
        }),
        outputSchema: CartOutputSchema,
      },
      async (args, ctx) => {
        try {
          const userId = getUserIdFromContext(ctx);
          const cart = await setCartItem(userId, {
            dishId: args.dish_id,
            quantity: args.quantity,
            excludeAllergens: args.exclude_allergens,
          });
          return formatSuccess(mapCartDTO(cart));
        } catch (err) {
          return formatError(err);
        }
      }
    );

    server.registerTool(
      "view_cart",
      {
        title: "View Cart",
        description:
          "View the authenticated user's current cart with prices, veg_type, allergens, spice_level, ETA, safety status, and total.",
        inputSchema: z.object({
          exclude_allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
        }),
        outputSchema: CartOutputSchema,
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      async (args, ctx) => {
        try {
          const userId = getUserIdFromContext(ctx);
          const cart = await viewCart(userId, {
            excludeAllergens: args.exclude_allergens,
          });
          return formatSuccess(mapCartDTO(cart));
        } catch (err) {
          return formatError(err);
        }
      }
    );

    server.registerTool(
      "preview_order",
      {
        title: "Preview Order",
        description:
          "Validate the cart against diet, allergens, restaurant open status, and optional budget/ETA constraints, and create a single-use confirmation ID (valid for 10 minutes). Does not place the order.",
        inputSchema: z.object({
          exclude_allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
          max_total: z.number().int().positive().optional(),
          max_eta: z.number().int().positive().optional(),
        }),
        outputSchema: z.object({
          confirmation_id: z.string(),
          restaurant_id: z.string(),
          restaurant_name: z.string(),
          address: z.string(),
          items: z.array(OrderItemSchema),
          total: z.number(),
          eta_minutes: z.number(),
          requires_reconfirmation: z.boolean(),
          expires_at: z.string(),
          excluded_allergens: z.array(z.string()),
        }),
      },
      async (args, ctx) => {
        try {
          const userId = getUserIdFromContext(ctx);
          const preview = await previewOrder(userId, {
            excludeAllergens: args.exclude_allergens,
            maxTotal: args.max_total,
            maxEta: args.max_eta,
          });
          return formatSuccess({
            ...preview,
            items: preview.items.map((i) => ({ ...i, price: i.unit_price })),
          });
        } catch (err) {
          return formatError(err);
        }
      }
    );

    server.registerTool(
      "place_order",
      {
        title: "Place Order",
        description:
          "Atomically consume a confirmation_id from preview_order and place the order. If the total exceeds 2000 rupees, returns NEEDS_RECONFIRMATION with a new confirmation_id that must be explicitly confirmed.",
        inputSchema: z.object({
          confirmation_id: z.string().min(1).max(120),
        }),
        outputSchema: z.object({
          status: z.enum(["PLACED", "NEEDS_RECONFIRMATION"]),
          order: OrderOutputSchema.optional(),
          reconfirmation_id: z.string().optional(),
          total: z.number().optional(),
          threshold: z.number().optional(),
          expires_at: z.string().optional(),
          message: z.string().optional(),
        }),
      },
      async (args, ctx) => {
        try {
          const userId = getUserIdFromContext(ctx);
          const result = await placeOrder(userId, args.confirmation_id);
          if (result.status === "NEEDS_RECONFIRMATION") {
            return formatSuccess({
              status: "NEEDS_RECONFIRMATION" as const,
              reconfirmation_id: result.reconfirmation_id,
              total: result.total,
              threshold: result.threshold,
              expires_at: result.expires_at,
              message: result.message,
            });
          }
          return formatSuccess({
            status: "PLACED" as const,
            order: mapOrderDTO(result.order),
          });
        } catch (err) {
          return formatError(err);
        }
      }
    );

    server.registerTool(
      "track_order",
      {
        title: "Track Order",
        description:
          "Track an order owned by the authenticated user by order_id. Returns current derived status, ETA, items, and whether it can still be cancelled.",
        inputSchema: z.object({
          order_id: z.string().min(1).max(120),
        }),
        outputSchema: OrderOutputSchema,
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      async (args, ctx) => {
        try {
          const userId = getUserIdFromContext(ctx);
          const order = await getOrder(userId, args.order_id);
          return formatSuccess(mapOrderDTO(order));
        } catch (err) {
          return formatError(err);
        }
      }
    );

    server.registerTool(
      "cancel_order",
      {
        title: "Cancel Order",
        description:
          "Cancel an order owned by the authenticated user while its status is PLACED or ACCEPTED.",
        inputSchema: z.object({
          order_id: z.string().min(1).max(120),
        }),
        outputSchema: OrderOutputSchema,
      },
      async (args, ctx) => {
        try {
          const userId = getUserIdFromContext(ctx);
          const order = await cancelOrder(userId, args.order_id);
          return formatSuccess(mapOrderDTO(order));
        } catch (err) {
          return formatError(err);
        }
      }
    );
  },
  {
    serverInfo: {
      name: "twiggy-genie-mcp",
      version: "1.0.0",
    },
    telemetry: false,
  }
);

export const mcpHandler = withMcpAuth(
  rawMcpHandler,
  async (_req, bearerToken) => {
    if (!bearerToken) return undefined;
    const session = await verifyAuthToken(bearerToken);
    if (!session) return undefined;
    return {
      token: bearerToken,
      clientId: session.userId,
      scopes: ["twiggy"],
      extra: {
        userId: session.userId,
        email: session.email,
      },
    };
  },
  { required: true }
);
