import type { OrderStatusIntervals } from "./domain";

export function isOpenHoursEnforced(): boolean {
  const raw = process.env.ENFORCE_OPEN_HOURS;
  if (raw === undefined || raw === "") return true;
  return !["false", "0", "no", "off"].includes(raw.trim().toLowerCase());
}

export function getOrderStatusIntervals(): OrderStatusIntervals {
  const readNum = (name: string, fallback: number): number => {
    const raw = process.env[name];
    if (!raw) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return {
    acceptedAfterSec: readNum("ORDER_ACCEPTED_AFTER_SEC", 15),
    preparingAfterSec: readNum("ORDER_PREPARING_AFTER_SEC", 30),
    outForDeliveryAfterSec: readNum("ORDER_OUT_FOR_DELIVERY_AFTER_SEC", 45),
    deliveredAfterSec: readNum("ORDER_DELIVERED_AFTER_SEC", 60),
  };
}

export function isCookieSecure(): boolean {
  const raw = process.env.COOKIE_SECURE;
  if (raw === undefined || raw === "") {
    return process.env.NODE_ENV === "production";
  }
  return ["true", "1", "yes", "on"].includes(raw.trim().toLowerCase());
}

export function getAllowedOrigins(): string[] {
  const raw = process.env.ALLOWED_ORIGINS;
  if (!raw || raw.trim() === "") {
    return [
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "http://localhost:3001",
      "http://127.0.0.1:3001",
    ];
  }
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function getEvalRateLimitPerMin(): number {
  const raw = Number(process.env.EVAL_RATE_LIMIT_PER_MIN ?? "10");
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 10;
}

export function getMaxChatToolSteps(): number {
  const raw = Number(process.env.CHAT_MAX_TOOL_STEPS ?? "8");
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 8;
}
