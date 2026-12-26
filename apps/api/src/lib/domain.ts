export const DIETS = ["jain", "veg", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

export const ALLERGENS = [
  "gluten",
  "tree_nut",
  "peanut",
  "soy",
  "dairy",
  "egg",
  "shellfish",
] as const;
export type KnownAllergen = (typeof ALLERGENS)[number];

export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const RECONFIRMATION_THRESHOLD_INR = 2000;
export const CONFIRMATION_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const AUTH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const CHAT_MCP_TOKEN_TTL_MS = 5 * 60 * 1000; // 5 minutes

export function normalizeAllergen(a: string): string {
  return a.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

export function normalizeAllergens(list: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const norm = normalizeAllergen(item);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out.sort();
}

/**
 * Safety rule 1:
 * - jain: veg_type === "veg" AND jain_friendly === true
 * - veg: veg_type === "veg"
 * - eggetarian: veg_type === "veg" OR veg_type === "egg"
 * - nonveg: all
 */
export function isDishAllowedForDiet(
  dish: { vegType: string; jainFriendly: boolean },
  diet: Diet
): boolean {
  switch (diet) {
    case "jain":
      return dish.vegType === "veg" && dish.jainFriendly === true;
    case "veg":
      return dish.vegType === "veg";
    case "eggetarian":
      return dish.vegType === "veg" || dish.vegType === "egg";
    case "nonveg":
      return true;
  }
}

/**
 * Safety rule 2:
 * Returns allergens on the dish that intersect the blocked set.
 * Effective exclusions are always union(profileAllergens, extraExclusions).
 */
export function mergeAllergenExclusions(
  profileAllergens: readonly string[],
  extraExclusions?: readonly string[]
): string[] {
  return normalizeAllergens([
    ...profileAllergens,
    ...(extraExclusions ?? []),
  ]);
}

export function findBlockedAllergens(
  dishAllergens: readonly string[],
  blockedAllergens: readonly string[]
): string[] {
  if (blockedAllergens.length === 0 || dishAllergens.length === 0) return [];
  const blocked = new Set(normalizeAllergens(blockedAllergens));
  const matches = new Set<string>();
  for (const a of dishAllergens) {
    const norm = normalizeAllergen(a);
    if (blocked.has(norm)) {
      matches.add(norm);
    }
  }
  return [...matches].sort();
}

/**
 * Haversine distance in kilometers between two lat/lng points.
 */
export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * ETA formula from spec:
 * ETA = max prep_minutes + haversine_km * 1.3 / 20 * 60
 */
export function calculateEtaMinutes(
  maxPrepMinutes: number,
  userLat: number,
  userLng: number,
  restaurantLat: number,
  restaurantLng: number
): number {
  const km = haversineKm(userLat, userLng, restaurantLat, restaurantLng);
  const travelMinutes = ((km * 1.3) / 20) * 60;
  return Math.max(1, Math.round(maxPrepMinutes + travelMinutes));
}

/**
 * Parses "HH:MM-HH:MM" and checks if `now` falls inside open hours in Asia/Kolkata.
 * Supports overnight windows like "18:00-02:00".
 */
export function getKolkataMinutesSinceMidnight(now: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hourStr = parts.find((p) => p.type === "hour")?.value ?? "0";
  const minStr = parts.find((p) => p.type === "minute")?.value ?? "0";
  const hour = Number(hourStr) % 24;
  const minute = Number(minStr);
  return hour * 60 + minute;
}

function parseHmToMinutes(hm: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hm.trim());
  if (!match) {
    throw new Error(`Invalid time format: ${hm}`);
  }
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 24 || m < 0 || m > 59 || (h === 24 && m > 0)) {
    throw new Error(`Invalid time value: ${hm}`);
  }
  return h * 60 + m;
}

export function isWithinOpenHours(
  openHours: string,
  now: Date = new Date()
): boolean {
  const trimmed = openHours.trim();
  const [startStr, endStr] = trimmed.split("-");
  if (!startStr || !endStr) return false;
  const start = parseHmToMinutes(startStr);
  const end = parseHmToMinutes(endStr);
  if (start === end) return true; // 24-hour window
  const current = getKolkataMinutesSinceMidnight(now);
  if (start < end) {
    // Normal daytime window, e.g. 10:00-23:00
    return current >= start && current < end;
  }
  // Overnight window crossing midnight, e.g. 18:00-02:00
  return current >= start || current < end;
}

export function isRestaurantAcceptingOrders(
  restaurant: { isOpen: boolean; openHours: string },
  options?: { now?: Date; enforceOpenHours?: boolean }
): { open: boolean; reason?: "RESTAURANT_CLOSED" | "OUTSIDE_OPEN_HOURS" } {
  if (!restaurant.isOpen) {
    return { open: false, reason: "RESTAURANT_CLOSED" };
  }
  const enforce = options?.enforceOpenHours ?? true;
  if (enforce && !isWithinOpenHours(restaurant.openHours, options?.now)) {
    return { open: false, reason: "OUTSIDE_OPEN_HOURS" };
  }
  return { open: true };
}

export interface OrderStatusIntervals {
  acceptedAfterSec: number;
  preparingAfterSec: number;
  outForDeliveryAfterSec: number;
  deliveredAfterSec: number;
}

export function deriveOrderStatus(
  placedAt: Date,
  statusOverride: string | null | undefined,
  intervals: OrderStatusIntervals,
  now: Date = new Date()
): OrderStatus {
  if (statusOverride === "CANCELLED") {
    return "CANCELLED";
  }
  const elapsedSec = Math.max(0, (now.getTime() - placedAt.getTime()) / 1000);
  if (elapsedSec >= intervals.deliveredAfterSec) return "DELIVERED";
  if (elapsedSec >= intervals.outForDeliveryAfterSec) return "OUT_FOR_DELIVERY";
  if (elapsedSec >= intervals.preparingAfterSec) return "PREPARING";
  if (elapsedSec >= intervals.acceptedAfterSec) return "ACCEPTED";
  return "PLACED";
}

export function canCancelStatus(status: OrderStatus): boolean {
  return status === "PLACED" || status === "ACCEPTED";
}
