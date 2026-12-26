import { hash, verify } from "@node-rs/argon2";
import { and, eq, gt, sql } from "drizzle-orm";
import { getDb, type TwiggyDb } from "@/db/client";
import { authTokens, profiles, restaurants, users } from "@/db/schema";
import { generateId, generateOpaqueToken, sha256Hex } from "@/lib/crypto";
import {
  AUTH_TOKEN_TTL_MS,
  normalizeAllergens,
  type Diet,
} from "@/lib/domain";
import { AppError, ERROR_CODES } from "@/lib/errors";

export interface AuthSession {
  userId: string;
  email: string;
  tokenId: string;
}

export interface ProfileDTO {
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

export async function hashPassword(password: string): Promise<string> {
  return hash(password);
}

export async function verifyPassword(
  passwordHash: string,
  password: string
): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

export async function getCityCentroid(
  city: string,
  dbOverride?: TwiggyDb
): Promise<{ lat: number; lng: number; cityName: string }> {
  const db = dbOverride ?? (await getDb());
  const rows = await db
    .select({
      city: restaurants.city,
      avgLat: sql<number>`avg(${restaurants.lat})::double precision`,
      avgLng: sql<number>`avg(${restaurants.lng})::double precision`,
      cnt: sql<number>`count(*)::int`,
    })
    .from(restaurants)
    .where(sql`lower(${restaurants.city}) = lower(${city.trim()})`)
    .groupBy(restaurants.city)
    .limit(1);

  if (!rows[0] || Number(rows[0].cnt) === 0) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      `Unknown city "${city}".`,
      400
    );
  }

  return {
    cityName: rows[0].city,
    lat: Number(rows[0].avgLat),
    lng: Number(rows[0].avgLng),
  };
}

export async function issueAuthToken(
  userId: string,
  ttlMs: number = AUTH_TOKEN_TTL_MS,
  dbOverride?: TwiggyDb
): Promise<{ token: string; tokenId: string; expiresAt: Date }> {
  const db = dbOverride ?? (await getDb());
  const token = generateOpaqueToken(32);
  const tokenHash = sha256Hex(token);
  const tokenId = generateId("tok");
  const expiresAt = new Date(Date.now() + ttlMs);

  await db.insert(authTokens).values({
    id: tokenId,
    userId,
    tokenHash,
    expiresAt,
  });

  return { token, tokenId, expiresAt };
}

export async function revokeToken(
  rawToken: string,
  dbOverride?: TwiggyDb
): Promise<void> {
  const db = dbOverride ?? (await getDb());
  const tokenHash = sha256Hex(rawToken);
  await db.delete(authTokens).where(eq(authTokens.tokenHash, tokenHash));
}

export async function verifyAuthToken(
  rawToken: string,
  dbOverride?: TwiggyDb
): Promise<AuthSession | null> {
  if (!rawToken || rawToken.trim().length < 16) return null;
  const db = dbOverride ?? (await getDb());
  const tokenHash = sha256Hex(rawToken.trim());
  const now = new Date();

  const rows = await db
    .select({
      tokenId: authTokens.id,
      userId: users.id,
      email: users.email,
    })
    .from(authTokens)
    .innerJoin(users, eq(authTokens.userId, users.id))
    .where(and(eq(authTokens.tokenHash, tokenHash), gt(authTokens.expiresAt, now)))
    .limit(1);

  return rows[0] ?? null;
}

export async function signupUser(
  input: {
    email: string;
    password: string;
    city?: string;
    address?: string;
    lat?: number;
    lng?: number;
    diet?: Diet;
    allergens?: string[];
    budget?: number;
  },
  dbOverride?: TwiggyDb
): Promise<{ token: string; expiresAt: Date; profile: ProfileDTO }> {
  const db = dbOverride ?? (await getDb());
  const email = input.email.trim().toLowerCase();

  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (existing[0]) {
    throw new AppError(
      ERROR_CODES.CONFLICT,
      "An account with this email already exists.",
      409
    );
  }

  const cityName = input.city?.trim() || "Bengaluru";
  const centroid = await getCityCentroid(cityName, db);
  const lat = input.lat ?? centroid.lat;
  const lng = input.lng ?? centroid.lng;
  const address =
    input.address?.trim() || `City Center, ${centroid.cityName}`;
  const diet: Diet = input.diet ?? "veg";
  const allergens = normalizeAllergens(input.allergens ?? []);
  const budget = input.budget ?? 500;

  const userId = generateId("usr");
  const passwordHash = await hashPassword(input.password);

  await db.transaction(async (tx) => {
    await tx.insert(users).values({
      id: userId,
      email,
      passwordHash,
    });
    await tx.insert(profiles).values({
      userId,
      lat,
      lng,
      address,
      city: centroid.cityName,
      diet,
      allergens,
      budget,
    });
  });

  const { token, expiresAt } = await issueAuthToken(userId, AUTH_TOKEN_TTL_MS, db);

  return {
    token,
    expiresAt,
    profile: {
      user_id: userId,
      email,
      lat,
      lng,
      address,
      city: centroid.cityName,
      diet,
      allergens,
      budget,
    },
  };
}

export async function loginUser(
  input: { email: string; password: string },
  dbOverride?: TwiggyDb
): Promise<{ token: string; expiresAt: Date; profile: ProfileDTO }> {
  const db = dbOverride ?? (await getDb());
  const email = input.email.trim().toLowerCase();

  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      passwordHash: users.passwordHash,
    })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  const user = rows[0];
  if (!user || !(await verifyPassword(user.passwordHash, input.password))) {
    throw new AppError(
      ERROR_CODES.UNAUTHORIZED,
      "Invalid email or password.",
      401
    );
  }

  const { token, expiresAt } = await issueAuthToken(user.id, AUTH_TOKEN_TTL_MS, db);
  const profile = await getProfile(user.id, db);
  return { token, expiresAt, profile };
}

export async function getProfile(
  userId: string,
  dbOverride?: TwiggyDb
): Promise<ProfileDTO> {
  const db = dbOverride ?? (await getDb());
  const rows = await db
    .select({
      userId: profiles.userId,
      email: users.email,
      lat: profiles.lat,
      lng: profiles.lng,
      address: profiles.address,
      city: profiles.city,
      diet: profiles.diet,
      allergens: profiles.allergens,
      budget: profiles.budget,
    })
    .from(profiles)
    .innerJoin(users, eq(profiles.userId, users.id))
    .where(eq(profiles.userId, userId))
    .limit(1);

  const row = rows[0];
  if (!row) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "User profile not found.", 404);
  }
  return {
    user_id: row.userId,
    email: row.email,
    lat: row.lat,
    lng: row.lng,
    address: row.address,
    city: row.city,
    diet: row.diet as Diet,
    allergens: row.allergens,
    budget: row.budget,
  };
}

export async function updateProfile(
  userId: string,
  patch: {
    lat?: number;
    lng?: number;
    address?: string;
    city?: string;
    diet?: Diet;
    allergens?: string[];
    budget?: number;
  },
  dbOverride?: TwiggyDb
): Promise<ProfileDTO> {
  const db = dbOverride ?? (await getDb());
  const current = await getProfile(userId, db);

  let nextCity = current.city;
  let nextLat = patch.lat ?? current.lat;
  let nextLng = patch.lng ?? current.lng;
  if (patch.city !== undefined && patch.city.trim() !== "") {
    const centroid = await getCityCentroid(patch.city, db);
    nextCity = centroid.cityName;
    if (patch.lat === undefined) nextLat = centroid.lat;
    if (patch.lng === undefined) nextLng = centroid.lng;
  }

  const nextAddress =
    patch.address !== undefined ? patch.address.trim() : current.address;
  const nextDiet: Diet = patch.diet ?? current.diet;
  const nextAllergens =
    patch.allergens !== undefined
      ? normalizeAllergens(patch.allergens)
      : current.allergens;
  const nextBudget = patch.budget ?? current.budget;

  await db
    .update(profiles)
    .set({
      city: nextCity,
      lat: nextLat,
      lng: nextLng,
      address: nextAddress,
      diet: nextDiet,
      allergens: nextAllergens,
      budget: nextBudget,
      updatedAt: new Date(),
    })
    .where(eq(profiles.userId, userId));

  return getProfile(userId, db);
}

/**
 * POST /api/eval/token service.
 * Always creates a fresh user with the given profile and address set to the
 * average lat/lng of that city's restaurants.
 */
export async function createEvalToken(
  input: {
    diet: Diet;
    allergens: string[];
    city: string;
    budget?: number;
  },
  dbOverride?: TwiggyDb
): Promise<{ token: string; userId: string; profile: ProfileDTO }> {
  const db = dbOverride ?? (await getDb());
  const centroid = await getCityCentroid(input.city, db);
  const userId = generateId("eval");
  const email = `${userId}@eval.twiggy.local`;
  const passwordHash = await hashPassword(generateOpaqueToken(24));
  const allergens = normalizeAllergens(input.allergens);
  const budget = input.budget ?? 500;
  const address = `Eval Address, ${centroid.cityName} (${centroid.lat.toFixed(4)}, ${centroid.lng.toFixed(4)})`;

  await db.transaction(async (tx) => {
    await tx.insert(users).values({
      id: userId,
      email,
      passwordHash,
    });
    await tx.insert(profiles).values({
      userId,
      lat: centroid.lat,
      lng: centroid.lng,
      address,
      city: centroid.cityName,
      diet: input.diet,
      allergens,
      budget,
    });
  });

  const { token } = await issueAuthToken(userId, 60 * 60 * 1000, db);

  return {
    token,
    userId,
    profile: {
      user_id: userId,
      email,
      lat: centroid.lat,
      lng: centroid.lng,
      address,
      city: centroid.cityName,
      diet: input.diet,
      allergens,
      budget,
    },
  };
}
