import crypto from "node:crypto";

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function generateId(prefix?: string): string {
  const id = crypto.randomUUID();
  return prefix ? `${prefix}_${id}` : id;
}

export function generateConfirmationId(): string {
  return `cfm_${crypto.randomBytes(18).toString("base64url")}`;
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface CartSnapshotItem {
  dishId: string;
  quantity: number;
  unitPrice: number;
}

export function computeCartSnapshotHash(input: {
  userId: string;
  restaurantId: string;
  address: string;
  items: CartSnapshotItem[];
  total: number;
}): string {
  const normalizedItems = [...input.items]
    .sort((a, b) => a.dishId.localeCompare(b.dishId))
    .map((i) => ({
      dishId: i.dishId,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
    }));
  const canonical = JSON.stringify({
    userId: input.userId,
    restaurantId: input.restaurantId,
    address: input.address,
    total: input.total,
    items: normalizedItems,
  });
  return sha256Hex(canonical);
}
