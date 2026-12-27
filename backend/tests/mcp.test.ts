import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createInMemoryDb, setTestDb, type TwiggyDb } from "@/db/client";
import { seedDatabase } from "@/db/seed-data";
import { mcpHandler } from "@/mcp/handler";
import { createEvalToken } from "@/services/auth";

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

function createInProcessFetch(bearerToken?: string): typeof fetch {
  return async (input, init) => {
    const req = new Request(input, init);
    if (bearerToken) {
      req.headers.set("Authorization", `Bearer ${bearerToken}`);
    }
    return mcpHandler(req);
  };
}

describe("MCP Server (/mcp) integration", () => {
  it("rejects unauthenticated requests with 401", async () => {
    const res = await mcpHandler(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      })
    );
    expect(res.status).toBe(401);
  });

  it("supports initialize, tools/list, full order lifecycle, and strips descriptions", async () => {
    const user = await createEvalToken({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });

    const client = new Client({ name: "twiggy-test-client", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
      new URL("http://localhost:3000/mcp"),
      { fetch: createInProcessFetch(user.token) }
    );

    await client.connect(transport);

    try {
      // 1. tools/list
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      expect(names).toEqual([
        "add_to_cart",
        "cancel_order",
        "get_menu",
        "place_order",
        "preview_order",
        "search_restaurants",
        "track_order",
        "view_cart",
      ]);

      // Every tool has inputSchema + outputSchema, and NONE accept address changes
      for (const tool of listed.tools) {
        expect(tool.inputSchema).toBeDefined();
        expect(tool.outputSchema).toBeDefined();
        const props = Object.keys(
          ((tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {})
        );
        expect(props.join(",")).not.toMatch(/address|lat|lng/i);
      }

      // place_order requires only confirmation_id
      const placeDef = listed.tools.find((t) => t.name === "place_order")!;
      expect((placeDef.inputSchema as { required?: string[] }).required).toEqual([
        "confirmation_id",
      ]);

      // 2. search_restaurants
      const search = await client.callTool({
        name: "search_restaurants",
        arguments: { max_price: 500 },
      });
      expect(search.isError).not.toBe(true);
      const searchText = JSON.stringify(search);
      expect(searchText).not.toContain("221B Baker Street");
      expect(searchText).not.toContain('"description"');

      // 3. get_menu on R001
      const menu = await client.callTool({
        name: "get_menu",
        arguments: { restaurant_id: "R001" },
      });
      expect(menu.isError).not.toBe(true);
      const menuData = menu.structuredContent as {
        dishes: Array<{ id: string; price: number; veg_type: string; allergens: string[]; spice_level: number; eta_minutes: number }>;
      };
      expect(menuData.dishes.length).toBeGreaterThan(0);
      expect(menuData.dishes[0]).toMatchObject({
        price: expect.any(Number),
        veg_type: "veg",
        allergens: expect.any(Array),
        spice_level: expect.any(Number),
        eta_minutes: expect.any(Number),
      });

      // 4. add_to_cart D0001
      const added = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 2 },
      });
      expect(added.isError).not.toBe(true);

      // 5. view_cart
      const viewed = await client.callTool({
        name: "view_cart",
        arguments: {},
      });
      expect(viewed.isError).not.toBe(true);
      const cartData = viewed.structuredContent as { item_count: number; total: number };
      expect(cartData.item_count).toBe(2);

      // 6. preview_order
      const preview = await client.callTool({
        name: "preview_order",
        arguments: {},
      });
      expect(preview.isError).not.toBe(true);
      const previewData = preview.structuredContent as { confirmation_id: string };
      expect(previewData.confirmation_id).toMatch(/^cfm_/);

      // 7. place_order
      const placed = await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: previewData.confirmation_id },
      });
      expect(placed.isError).not.toBe(true);
      const placedData = placed.structuredContent as {
        status: string;
        order: { order_id: string; status: string };
      };
      expect(placedData.status).toBe("PLACED");
      const orderId = placedData.order.order_id;

      // 8. track_order
      const tracked = await client.callTool({
        name: "track_order",
        arguments: { order_id: orderId },
      });
      expect(tracked.isError).not.toBe(true);
      expect((tracked.structuredContent as { status: string }).status).toBe("PLACED");

      // 9. cancel_order
      const cancelled = await client.callTool({
        name: "cancel_order",
        arguments: { order_id: orderId },
      });
      expect(cancelled.isError).not.toBe(true);
      expect((cancelled.structuredContent as { status: string }).status).toBe("CANCELLED");

      // 10. Verify quantity=0 removes item
      await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 1 },
      });
      const removed = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 0 },
      });
      expect((removed.structuredContent as { item_count: number }).item_count).toBe(0);
    } finally {
      await client.close();
    }
  });
});
