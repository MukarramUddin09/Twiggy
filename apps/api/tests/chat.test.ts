import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { simulateReadableStream } from "ai";
import { eq } from "drizzle-orm";
import { extractSessionConstraints, isClearConfirmation } from "@/agent/constraints";
import { handleChatRequest } from "@/agent/chat";
import { createInMemoryDb, setTestDb, type TwiggyDb } from "@/db/client";
import { dishes, orders, restaurants } from "@/db/schema";
import { seedDatabase } from "@/db/seed-data";
import { mcpHandler } from "@/mcp/handler";
import { createEvalToken } from "@/services/auth";
import { setCartItem } from "@/services/cart";
import { getChatSession } from "@/services/chat-sessions";

let db: TwiggyDb;
let closeDb: () => Promise<void>;

beforeAll(async () => {
  process.env.ENFORCE_OPEN_HOURS = "false";
  const mem = await createInMemoryDb();
  db = mem.db;
  closeDb = mem.close;
  setTestDb(db);
  await seedDatabase(db);
});

afterAll(async () => {
  setTestDb(null);
  await closeDb();
});

async function readDataGenie(res: Response): Promise<{
  text: string;
  meta: {
    tool_calls: Array<{ toolName: string }>;
    pending_confirmation: { confirmation_id: string; total: number; is_reconfirmation: boolean } | null;
    order_placed: { order_id: string; total: number } | null;
    needs_reconfirmation: boolean;
  } | null;
}> {
  const raw = await res.text();
  let text = "";
  let meta = null;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const chunk = JSON.parse(payload);
      if (chunk.type === "text-delta") text += chunk.delta;
      if (chunk.type === "data-genie") meta = chunk.data;
    } catch {
      // ignore
    }
  }
  return { text, meta };
}

function makePreviewMock(observedTools: string[]) {
  let step = 0;
  return new MockLanguageModelV4({
    doStream: async (options) => {
      step++;
      const toolNames = (options.tools ?? []).map((t) => t.name);
      observedTools.push(...toolNames);

      if (step === 1) {
        return {
          stream: simulateReadableStream({
            chunks: [
              {
                type: "tool-call",
                toolCallId: "tc_prev_1",
                toolName: "preview_order",
                input: "{}",
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: undefined },
                usage: {
                  inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 20, text: 20, reasoning: 0 },
                },
              },
            ],
          }),
        };
      }
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "t1" },
            { type: "text-delta", id: "t1", delta: "Ready to confirm your order?" },
            { type: "text-end", id: "t1" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: undefined },
              usage: {
                inputTokens: { total: 120, noCache: 120, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 15, text: 15, reasoning: 0 },
              },
            },
          ],
        }),
      };
    },
  });
}

describe("Genie Agent constraints & confirmation helpers", () => {
  it("recognizes clear confirmations including haan", () => {
    expect(isClearConfirmation("yes")).toBe(true);
    expect(isClearConfirmation("Confirm!")).toBe(true);
    expect(isClearConfirmation("haan")).toBe(true);
    expect(isClearConfirmation("make it two")).toBe(false);
    expect(isClearConfirmation("actually no peanuts")).toBe(false);
  });

  it("extracts session constraints (allergens, budget, ETA, spice)", () => {
    const c = extractSessionConstraints(
      "order something spicy under 300 that arrives in 30 minutes, no peanuts"
    );
    expect(c.extraExcludedAllergens).toContain("peanut");
    expect(c.maxTotal).toBe(300);
    expect(c.maxEta).toBe(30);
    expect(c.minSpice).toBe(3);
  });
});

describe("Genie /api/chat server-side confirmation & MCP safety", () => {
  it("never gives place_order to the model, cancels on other msg, places on haan", async () => {
    const user = await createEvalToken({ diet: "veg", allergens: [], city: "Bengaluru" });
    await setCartItem(user.userId, { dishId: "D0001", quantity: 1 });

    const observedTools: string[] = [];
    const sessionId = "sess_confirm_flow";
    const mcpFetch: typeof fetch = (input, init) => mcpHandler(new Request(input, init));

    // Turn 1: model runs preview_order
    const res1 = await handleChatRequest({
      userId: user.userId,
      sessionId,
      messages: [
        { id: "u1", role: "user", parts: [{ type: "text", text: "preview my cart" }] },
      ],
      reqUrl: "http://localhost:3000/api/chat",
      mcpUrl: "http://localhost:3000/mcp",
      mcpFetch,
      modelOverride: makePreviewMock(observedTools),
    });
    const out1 = await readDataGenie(res1);
    expect(observedTools.length).toBeGreaterThan(0);
    expect(observedTools).not.toContain("place_order");
    expect(out1.meta?.pending_confirmation?.confirmation_id).toMatch(/^cfm_/);
    const firstId = out1.meta!.pending_confirmation!.confirmation_id;

    // Turn 2: non-confirmation message cancels pending confirmation
    const textOnlyModel = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "t2" },
            { type: "text-delta", id: "t2", delta: "Sure, what would you like to change?" },
            { type: "text-end", id: "t2" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: undefined },
              usage: {
                inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 10, text: 10, reasoning: 0 },
              },
            },
          ],
        }),
      }),
    });
    await handleChatRequest({
      userId: user.userId,
      sessionId,
      messages: [
        { id: "u2", role: "user", parts: [{ type: "text", text: "wait make it less spicy" }] },
      ],
      reqUrl: "http://localhost:3000/api/chat",
      mcpUrl: "http://localhost:3000/mcp",
      mcpFetch,
      modelOverride: textOnlyModel,
    });
    const sessAfterCancel = await getChatSession(user.userId, sessionId);
    expect(sessAfterCancel.pendingConfirmationId).toBeNull();
    expect(firstId).toBeTruthy();

    // Turn 3: preview again
    const res3 = await handleChatRequest({
      userId: user.userId,
      sessionId,
      messages: [
        { id: "u3", role: "user", parts: [{ type: "text", text: "preview again" }] },
      ],
      reqUrl: "http://localhost:3000/api/chat",
      mcpUrl: "http://localhost:3000/mcp",
      mcpFetch,
      modelOverride: makePreviewMock([]),
    });
    const out3 = await readDataGenie(res3);
    expect(out3.meta?.pending_confirmation?.confirmation_id).toMatch(/^cfm_/);

    // Turn 4: user says "haan" -> server calls place_order directly via MCP
    const res4 = await handleChatRequest({
      userId: user.userId,
      sessionId,
      messages: [{ id: "u4", role: "user", parts: [{ type: "text", text: "haan" }] }],
      reqUrl: "http://localhost:3000/api/chat",
      mcpUrl: "http://localhost:3000/mcp",
      mcpFetch,
      modelOverride: textOnlyModel, // should NOT even be called!
    });
    const out4 = await readDataGenie(res4);
    expect(out4.meta?.order_placed?.order_id).toMatch(/^ord_/);

    const dbOrders = await db
      .select()
      .from(orders)
      .where(eq(orders.userId, user.userId));
    expect(dbOrders).toHaveLength(1);
  });

  it("requires second confirmation via server code when total exceeds 2000", async () => {
    const [expensive] = await db
      .select({ id: dishes.id, price: dishes.price, city: restaurants.city })
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(dishes.vegType, "veg"));

    const user = await createEvalToken({
      diet: "veg",
      allergens: [],
      city: expensive.city,
    });
    const qty = Math.ceil(2200 / expensive.price);
    await setCartItem(user.userId, { dishId: expensive.id, quantity: qty });

    const sessionId = "sess_high_total";
    const mcpFetch: typeof fetch = (input, init) => mcpHandler(new Request(input, init));

    const prevRes = await handleChatRequest({
      userId: user.userId,
      sessionId,
      messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "preview" }] }],
      reqUrl: "http://localhost:3000/api/chat",
      mcpUrl: "http://localhost:3000/mcp",
      mcpFetch,
      modelOverride: makePreviewMock([]),
    });
    const prevOut = await readDataGenie(prevRes);
    const id1 = prevOut.meta!.pending_confirmation!.confirmation_id;

    // First yes -> NEEDS_RECONFIRMATION with second ID, NO order created
    const yes1Res = await handleChatRequest({
      userId: user.userId,
      sessionId,
      messages: [{ id: "u2", role: "user", parts: [{ type: "text", text: "yes" }] }],
      reqUrl: "http://localhost:3000/api/chat",
      mcpUrl: "http://localhost:3000/mcp",
      mcpFetch,
    });
    const yes1Out = await readDataGenie(yes1Res);
    expect(yes1Out.meta?.needs_reconfirmation).toBe(true);
    expect(yes1Out.meta?.order_placed).toBeNull();
    const id2 = yes1Out.meta!.pending_confirmation!.confirmation_id;
    expect(id2).not.toBe(id1);

    // Second confirm -> order placed!
    const yes2Res = await handleChatRequest({
      userId: user.userId,
      sessionId,
      messages: [{ id: "u3", role: "user", parts: [{ type: "text", text: "confirm" }] }],
      reqUrl: "http://localhost:3000/api/chat",
      mcpUrl: "http://localhost:3000/mcp",
      mcpFetch,
    });
    const yes2Out = await readDataGenie(yes2Res);
    expect(yes2Out.meta?.order_placed?.order_id).toMatch(/^ord_/);
  });
});
