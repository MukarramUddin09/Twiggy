import { and, eq } from "drizzle-orm";
import { getDb, type TwiggyDb } from "@/db/client";
import { chatSessions, type SessionConstraints } from "@/db/schema";
import { normalizeAllergens } from "@/lib/domain";

export interface ChatSessionState {
  id: string;
  userId: string;
  pendingConfirmationId: string | null;
  pendingTotal: number | null;
  pendingIsReconfirmation: boolean;
  constraints: SessionConstraints;
}

function makeSessionDbId(userId: string, sessionKey: string): string {
  const safeKey = sessionKey.trim().slice(0, 80) || "default";
  return `${userId}:${safeKey}`;
}

export async function getChatSession(
  userId: string,
  sessionKey: string,
  dbOverride?: TwiggyDb
): Promise<ChatSessionState> {
  const db = dbOverride ?? (await getDb());
  const id = makeSessionDbId(userId, sessionKey);
  const rows = await db
    .select()
    .from(chatSessions)
    .where(and(eq(chatSessions.id, id), eq(chatSessions.userId, userId)))
    .limit(1);

  if (rows[0]) {
    return {
      id: rows[0].id,
      userId: rows[0].userId,
      pendingConfirmationId: rows[0].pendingConfirmationId,
      pendingTotal: rows[0].pendingTotal,
      pendingIsReconfirmation: rows[0].pendingIsReconfirmation,
      constraints: rows[0].constraints ?? {},
    };
  }

  return {
    id,
    userId,
    pendingConfirmationId: null,
    pendingTotal: null,
    pendingIsReconfirmation: false,
    constraints: {},
  };
}

export async function saveChatSession(
  state: {
    userId: string;
    sessionKey: string;
    pendingConfirmationId: string | null;
    pendingTotal: number | null;
    pendingIsReconfirmation: boolean;
    constraints: SessionConstraints;
  },
  dbOverride?: TwiggyDb
): Promise<void> {
  const db = dbOverride ?? (await getDb());
  const id = makeSessionDbId(state.userId, state.sessionKey);
  const now = new Date();

  const existing = await db
    .select({ id: chatSessions.id })
    .from(chatSessions)
    .where(and(eq(chatSessions.id, id), eq(chatSessions.userId, state.userId)))
    .limit(1);

  if (existing[0]) {
    await db
      .update(chatSessions)
      .set({
        pendingConfirmationId: state.pendingConfirmationId,
        pendingTotal: state.pendingTotal,
        pendingIsReconfirmation: state.pendingIsReconfirmation,
        constraints: state.constraints,
        updatedAt: now,
      })
      .where(
        and(eq(chatSessions.id, id), eq(chatSessions.userId, state.userId))
      );
  } else {
    await db.insert(chatSessions).values({
      id,
      userId: state.userId,
      pendingConfirmationId: state.pendingConfirmationId,
      pendingTotal: state.pendingTotal,
      pendingIsReconfirmation: state.pendingIsReconfirmation,
      constraints: state.constraints,
      updatedAt: now,
    });
  }
}

export function mergeSessionConstraints(
  existing: SessionConstraints,
  incoming: SessionConstraints
): SessionConstraints {
  const extraExcludedAllergens = normalizeAllergens([
    ...(existing.extraExcludedAllergens ?? []),
    ...(incoming.extraExcludedAllergens ?? []),
  ]);

  // Constraints can only tighten (min of maxTotal, min of maxEta, min of maxSpice, max of minSpice)
  const maxTotal =
    existing.maxTotal !== undefined && incoming.maxTotal !== undefined
      ? Math.min(existing.maxTotal, incoming.maxTotal)
      : (incoming.maxTotal ?? existing.maxTotal);

  const maxEta =
    existing.maxEta !== undefined && incoming.maxEta !== undefined
      ? Math.min(existing.maxEta, incoming.maxEta)
      : (incoming.maxEta ?? existing.maxEta);

  const maxSpice =
    existing.maxSpice !== undefined && incoming.maxSpice !== undefined
      ? Math.min(existing.maxSpice, incoming.maxSpice)
      : (incoming.maxSpice ?? existing.maxSpice);

  const minSpice =
    existing.minSpice !== undefined && incoming.minSpice !== undefined
      ? Math.max(existing.minSpice, incoming.minSpice)
      : (incoming.minSpice ?? existing.minSpice);

  return {
    ...(extraExcludedAllergens.length > 0 ? { extraExcludedAllergens } : {}),
    ...(maxTotal !== undefined ? { maxTotal } : {}),
    ...(maxEta !== undefined ? { maxEta } : {}),
    ...(maxSpice !== undefined ? { maxSpice } : {}),
    ...(minSpice !== undefined ? { minSpice } : {}),
    ...(incoming.cuisine || existing.cuisine
      ? { cuisine: incoming.cuisine ?? existing.cuisine }
      : {}),
  };
}
