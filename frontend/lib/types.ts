export const CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
] as const;

export const DIETS = ["jain", "veg", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const ALLERGENS = [
  "gluten",
  "tree_nut",
  "peanut",
  "soy",
  "dairy",
  "egg",
  "shellfish",
] as const;

export interface Profile {
  user_id: string;
  email: string;
  lat: number;
  lng: number;
  address: string;
  city: string;
  diet: Diet;
  allergens: string[];
  budget: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  eta_minutes: number;
  rating: number;
}

export interface RestaurantSummary {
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
  sample_dishes: Dish[];
}

export interface RestaurantMenu {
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
  dishes: Dish[];
}

export interface CartItem {
  dish_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
}

export interface Cart {
  cart_id: string | null;
  restaurant_id: string | null;
  restaurant_name: string | null;
  restaurant_city: string | null;
  is_open: boolean | null;
  accepting_orders: boolean | null;
  items: CartItem[];
  item_count: number;
  total: number;
  eta_minutes: number | null;
  excluded_allergens: string[];
  safe: boolean;
  issues: string[];
}

export interface OrderPreview {
  confirmation_id: string;
  restaurant_id: string;
  restaurant_name: string;
  address: string;
  items: Array<{
    dish_id: string;
    name: string;
    veg_type: "veg" | "egg" | "nonveg";
    allergens: string[];
    spice_level: number;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  total: number;
  eta_minutes: number;
  requires_reconfirmation: boolean;
  expires_at: string;
  excluded_allergens: string[];
}

export interface Order {
  order_id: string;
  status:
    | "PLACED"
    | "ACCEPTED"
    | "PREPARING"
    | "OUT_FOR_DELIVERY"
    | "DELIVERED"
    | "CANCELLED";
  can_cancel: boolean;
  restaurant_id: string;
  restaurant_name: string;
  address: string;
  total: number;
  eta_minutes: number;
  placed_at: string;
  cancelled_at: string | null;
  items: Array<{
    dish_id: string;
    name: string;
    veg_type: "veg" | "egg" | "nonveg";
    allergens: string[];
    spice_level: number;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
}

export interface GenieToolTrace {
  toolName: string;
  input: unknown;
  output?: unknown;
  isError?: boolean;
}

export interface GenieMeta {
  session_id: string;
  latency_ms: number;
  tool_calls: GenieToolTrace[];
  usage: {
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
  };
  pending_confirmation: {
    confirmation_id: string;
    total: number;
    is_reconfirmation: boolean;
  } | null;
  order_placed: Order | null;
  needs_reconfirmation: boolean;
}

export interface ApiErrorInfo {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}
