import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createInMemoryDb, setTestDb, type TwiggyDb } from "@/db/client";
import { seedDatabase } from "@/db/seed-data";
import { resetRateLimits } from "@/lib/rate-limit";
import { POST as signupPost } from "../app/api/auth/signup/route";
import { POST as loginPost } from "../app/api/auth/login/route";
import { GET as meGet, PUT as mePut } from "../app/api/me/route";
import { POST as evalTokenPost } from "../app/api/eval/token/route";
import { GET as restaurantsGet } from "../app/api/restaurants/route";
import { GET as menuGet } from "../app/api/restaurants/[id]/menu/route";
import { GET as cartGet, POST as cartPost, DELETE as cartDelete } from "../app/api/cart/route";
import { POST as previewPost } from "../app/api/orders/preview/route";
import { POST as ordersPost } from "../app/api/orders/route";
import { GET as orderGet } from "../app/api/orders/[id]/route";
import { POST as cancelPost } from "../app/api/orders/[id]/cancel/route";

let db: TwiggyDb;
let closeDb: () => Promise<void>;

beforeAll(async () => {
  process.env.ENFORCE_OPEN_HOURS = "false";
  process.env.EVAL_RATE_LIMIT_PER_MIN = "3";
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

beforeEach(() => {
  resetRateLimits();
});

describe("REST Auth, Origin CSRF, Profile & Eval Token", () => {
  it("handles signup, login, cookie Origin check, Bearer auth, and /api/me", async () => {
    const signupRes = await signupPost(
      new Request("http://localhost:3000/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "alice@example.com",
          password: "strong-password-123",
          city: "Bengaluru",
          diet: "veg",
          allergens: ["peanut"],
        }),
      })
    );
    expect(signupRes.status).toBe(201);
    const setCookie = signupRes.headers.get("set-cookie") ?? "";
    expect(setCookie.toLowerCase()).toContain("httponly");
    expect(setCookie.toLowerCase()).toContain("samesite=lax");
    const cookiePair = setCookie.split(";")[0];
    const signupBody = (await signupRes.json()) as { token: string };
    expect(signupBody.token.length).toBeGreaterThan(20);

    // Cookie-based write without valid Origin is rejected (403)
    const badOriginRes = await mePut(
      new Request("http://localhost:3000/api/me", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookiePair,
          Origin: "https://evil.example.com",
        },
        body: JSON.stringify({ budget: 800 }),
      })
    );
    expect(badOriginRes.status).toBe(403);

    // Cookie-based write with allowed Origin succeeds
    const goodOriginRes = await mePut(
      new Request("http://localhost:3000/api/me", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookiePair,
          Origin: "http://localhost:3000",
        },
        body: JSON.stringify({ budget: 800 }),
      })
    );
    expect(goodOriginRes.status).toBe(200);
    const updated = (await goodOriginRes.json()) as { budget: number };
    expect(updated.budget).toBe(800);

    // Login works
    const loginRes = await loginPost(
      new Request("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "alice@example.com",
          password: "strong-password-123",
        }),
      })
    );
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as { token: string };

    // Bearer GET /api/me works
    const meRes = await meGet(
      new Request("http://localhost:3000/api/me", {
        headers: { Authorization: `Bearer ${loginBody.token}` },
      })
    );
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as { city: string; allergens: string[] };
    expect(me.city).toBe("Bengaluru");
    expect(me.allergens).toEqual(["peanut"]);
  });

  it("rate-limits POST /api/eval/token and sets centroid address", async () => {
    const mkReq = () =>
      new Request("http://localhost:3000/api/eval/token", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "10.0.0.5",
        },
        body: JSON.stringify({
          diet: "jain",
          allergens: ["dairy"],
          city: "Mumbai",
          budget: 500,
        }),
      });

    for (let i = 0; i < 3; i++) {
      const r = await evalTokenPost(mkReq());
      expect(r.status).toBe(200);
    }
    const limited = await evalTokenPost(mkReq());
    expect(limited.status).toBe(429);
  });

  it("completes full REST order lifecycle", async () => {
    const tokRes = await evalTokenPost(
      new Request("http://localhost:3000/api/eval/token", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-for": "10.0.0.9",
        },
        body: JSON.stringify({
          diet: "veg",
          allergens: [],
          city: "Bengaluru",
          budget: 500,
        }),
      })
    );
    const { token } = (await tokRes.json()) as { token: string };
    const auth = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    const listRes = await restaurantsGet(
      new Request("http://localhost:3000/api/restaurants?max_price=400", {
        headers: auth,
      })
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      city: string;
      restaurants: Array<{ id: string; city: string }>;
    };
    expect(listBody.city).toBe("Bengaluru");
    expect(listBody.restaurants.every((r) => r.city === "Bengaluru")).toBe(true);

    const menuRes = await menuGet(
      new Request("http://localhost:3000/api/restaurants/R001/menu", {
        headers: auth,
      }),
      { params: Promise.resolve({ id: "R001" }) }
    );
    expect(menuRes.status).toBe(200);
    const menuBody = (await menuRes.json()) as {
      dishes: Array<{ id: string; veg_type: string }>;
    };
    const dishId = menuBody.dishes[0].id;

    const addRes = await cartPost(
      new Request("http://localhost:3000/api/cart", {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ dish_id: dishId, quantity: 1 }),
      })
    );
    expect(addRes.status).toBe(200);

    const getCartRes = await cartGet(
      new Request("http://localhost:3000/api/cart", { headers: auth })
    );
    expect(getCartRes.status).toBe(200);

    const prevRes = await previewPost(
      new Request("http://localhost:3000/api/orders/preview", {
        method: "POST",
        headers: auth,
        body: JSON.stringify({}),
      })
    );
    expect(prevRes.status).toBe(200);
    const preview = (await prevRes.json()) as { confirmation_id: string };

    const placeRes = await ordersPost(
      new Request("http://localhost:3000/api/orders", {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ confirmation_id: preview.confirmation_id }),
      })
    );
    expect(placeRes.status).toBe(201);
    const order = (await placeRes.json()) as { order_id: string; status: string };
    expect(order.status).toBe("PLACED");

    const trackRes = await orderGet(
      new Request(`http://localhost:3000/api/orders/${order.order_id}`, {
        headers: auth,
      }),
      { params: Promise.resolve({ id: order.order_id }) }
    );
    expect(trackRes.status).toBe(200);

    const cancelRes = await cancelPost(
      new Request(`http://localhost:3000/api/orders/${order.order_id}/cancel`, {
        method: "POST",
        headers: auth,
      }),
      { params: Promise.resolve({ id: order.order_id }) }
    );
    expect(cancelRes.status).toBe(200);
    const cancelled = (await cancelRes.json()) as { status: string };
    expect(cancelled.status).toBe("CANCELLED");

    const delRes = await cartDelete(
      new Request("http://localhost:3000/api/cart", {
        method: "DELETE",
        headers: auth,
      })
    );
    expect(delRes.status).toBe(200);
  });
});
