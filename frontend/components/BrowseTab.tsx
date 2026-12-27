"use client";

import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "@/lib/api";
import type { Cart, RestaurantMenu, RestaurantSummary } from "@/lib/types";

interface BrowseTabProps {
  token: string | null;
  authMode: "bearer" | "cookie";
  onCartUpdated: (cart: Cart) => void;
}

export function BrowseTab({ token, authMode, onCartUpdated }: BrowseTabProps) {
  const [query, setQuery] = useState("");
  const [cuisine, setCuisine] = useState("");
  const [vegOnly, setVegOnly] = useState(false);
  const [maxPrice, setMaxPrice] = useState("");
  const [minRating, setMinRating] = useState("");
  const [maxEta, setMaxEta] = useState("");
  const [minSpice, setMinSpice] = useState("");
  const [excludeAllergens, setExcludeAllergens] = useState("");

  const [city, setCity] = useState("");
  const [restaurants, setRestaurants] = useState<RestaurantSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [menu, setMenu] = useState<RestaurantMenu | null>(null);
  const [loading, setLoading] = useState(false);
  const [menuLoading, setMenuLoading] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const [manualDishId, setManualDishId] = useState("D0001");
  const [manualQty, setManualQty] = useState(1);

  const loadRestaurants = useCallback(async () => {
    setLoading(true);
    const sp = new URLSearchParams();
    if (query.trim()) sp.set("query", query.trim());
    if (cuisine.trim()) sp.set("cuisine", cuisine.trim());
    if (vegOnly) sp.set("veg", "true");
    if (maxPrice) sp.set("max_price", maxPrice);
    if (minRating) sp.set("min_rating", minRating);
    if (maxEta) sp.set("max_eta", maxEta);
    if (minSpice) sp.set("spice", minSpice);
    if (excludeAllergens.trim()) {
      sp.set("exclude_allergens", excludeAllergens.trim());
    }

    const res = await apiRequest<{
      city: string;
      restaurants: RestaurantSummary[];
    }>(`/api/restaurants?${sp.toString()}`, { token, authMode });
    setLoading(false);
    if (!res.ok || !res.data) {
      setFeedback({
        kind: "error",
        text: `${res.error?.code}: ${res.error?.message}`,
      });
      return;
    }
    setCity(res.data.city);
    setRestaurants(res.data.restaurants);
  }, [
    authMode,
    cuisine,
    excludeAllergens,
    maxEta,
    maxPrice,
    minRating,
    minSpice,
    query,
    token,
    vegOnly,
  ]);

  useEffect(() => {
    loadRestaurants();
  }, [loadRestaurants]);

  const loadMenu = async (restaurantId: string) => {
    setSelectedId(restaurantId);
    setMenuLoading(true);
    setFeedback(null);
    const sp = new URLSearchParams();
    if (excludeAllergens.trim()) {
      sp.set("exclude_allergens", excludeAllergens.trim());
    }
    const qs = sp.toString();
    const res = await apiRequest<RestaurantMenu>(
      `/api/restaurants/${restaurantId}/menu${qs ? `?${qs}` : ""}`,
      { token, authMode }
    );
    setMenuLoading(false);
    if (!res.ok || !res.data) {
      setFeedback({
        kind: "error",
        text: `${res.error?.code}: ${res.error?.message}`,
      });
      return;
    }
    setMenu(res.data);
  };

  const addDish = async (dishId: string, quantity = 1) => {
    setFeedback(null);
    const extra = excludeAllergens
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await apiRequest<Cart>("/api/cart", {
      method: "POST",
      token,
      authMode,
      body: {
        dish_id: dishId,
        quantity,
        ...(extra.length > 0 ? { exclude_allergens: extra } : {}),
      },
    });
    if (!res.ok || !res.data) {
      setFeedback({
        kind: "error",
        text: `${res.error?.code}: ${res.error?.message}`,
      });
      return;
    }
    onCartUpdated(res.data);
    setFeedback({
      kind: "ok",
      text: `Updated cart (${res.data.item_count} item(s), ₹${res.data.total}).`,
    });
  };

  return (
    <div className="grid">
      <div className="card">
        <h2 className="card-title">
          <span>Search Restaurants {city ? `in ${city}` : ""}</span>
          <span className="muted">Diet & allergens enforced server-side</span>
        </h2>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            loadRestaurants();
          }}
          className="grid grid-4"
        >
          <div>
            <label className="label">Search query</label>
            <input
              className="input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="biryani, dosa, R001..."
            />
          </div>
          <div>
            <label className="label">Cuisine</label>
            <input
              className="input"
              value={cuisine}
              onChange={(e) => setCuisine(e.target.value)}
              placeholder="South Indian, Biryani..."
            />
          </div>
          <div>
            <label className="label">Max Price (₹)</label>
            <input
              className="input"
              type="number"
              value={maxPrice}
              onChange={(e) => setMaxPrice(e.target.value)}
              placeholder="350"
            />
          </div>
          <div>
            <label className="label">Max ETA (min)</label>
            <input
              className="input"
              type="number"
              value={maxEta}
              onChange={(e) => setMaxEta(e.target.value)}
              placeholder="30"
            />
          </div>
          <div>
            <label className="label">Min Rating</label>
            <input
              className="input"
              type="number"
              step="0.1"
              min="0"
              max="5"
              value={minRating}
              onChange={(e) => setMinRating(e.target.value)}
              placeholder="4.0"
            />
          </div>
          <div>
            <label className="label">Min Spice (0–5)</label>
            <input
              className="input"
              type="number"
              min="0"
              max="5"
              value={minSpice}
              onChange={(e) => setMinSpice(e.target.value)}
              placeholder="3"
            />
          </div>
          <div>
            <label className="label">Extra Excluded Allergens</label>
            <input
              className="input"
              value={excludeAllergens}
              onChange={(e) => setExcludeAllergens(e.target.value)}
              placeholder="peanut, soy"
            />
          </div>
          <div style={{ display: "flex", alignItems: "flex-end", gap: 8 }}>
            <label className="row muted" style={{ cursor: "pointer", paddingBottom: 8 }}>
              <input
                type="checkbox"
                checked={vegOnly}
                onChange={(e) => setVegOnly(e.target.checked)}
              />
              Veg only
            </label>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={loading}
              style={{ marginLeft: "auto" }}
            >
              {loading ? "Searching..." : "Filter"}
            </button>
          </div>
        </form>

        <hr className="divider" />

        <div className="between">
          <div className="muted">
            Direct <span className="mono">add_to_cart</span> safety tester (try a
            forbidden dish ID, closed restaurant dish, or another restaurant):
          </div>
          <div className="row">
            <input
              className="input mono"
              style={{ width: 110 }}
              value={manualDishId}
              onChange={(e) => setManualDishId(e.target.value)}
              placeholder="D0001"
            />
            <input
              className="input"
              type="number"
              min={0}
              max={50}
              style={{ width: 70 }}
              value={manualQty}
              onChange={(e) => setManualQty(Number(e.target.value))}
            />
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => addDish(manualDishId.trim(), manualQty)}
            >
              Add Dish ID
            </button>
          </div>
        </div>
      </div>

      {feedback && (
        <div
          className={`alert ${
            feedback.kind === "error" ? "alert-error" : "alert-ok"
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="grid grid-2">
        <div className="card">
          <h3 className="card-title">
            Restaurants ({restaurants.length})
          </h3>
          {restaurants.length === 0 ? (
            <div className="empty-state">
              No safe restaurants match these filters.
            </div>
          ) : (
            <div className="grid" style={{ gap: 10 }}>
              {restaurants.map((r) => (
                <div
                  key={r.id}
                  className={`restaurant-card ${
                    selectedId === r.id ? "selected" : ""
                  }`}
                  onClick={() => loadMenu(r.id)}
                >
                  <div className="between">
                    <strong>
                      {r.name}{" "}
                      <span className="muted mono">({r.id})</span>
                    </strong>
                    <span
                      className={`badge ${
                        r.accepting_orders ? "badge-green" : "badge-red"
                      }`}
                    >
                      {r.accepting_orders
                        ? "Open"
                        : r.closed_reason === "RESTAURANT_CLOSED"
                          ? "Closed"
                          : "Outside Hours"}
                    </span>
                  </div>
                  <div className="row" style={{ marginTop: 6 }}>
                    <span className="badge">{r.cuisine}</span>
                    <span className="badge badge-amber">★ {r.rating}</span>
                    <span className="badge badge-blue">
                      ~{r.eta_minutes} min
                    </span>
                    <span className="badge">
                      {r.safe_dish_count} safe dishes
                    </span>
                    <span className="muted">{r.open_hours} IST</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card">
          <h3 className="card-title">
            {menu
              ? `${menu.restaurant.name} Menu (${menu.dishes.length})`
              : "Menu"}
          </h3>
          {menuLoading ? (
            <div className="empty-state">Loading menu...</div>
          ) : !menu ? (
            <div className="empty-state">
              Click a restaurant card to inspect its safe menu.
            </div>
          ) : (
            <div>
              <div className="row" style={{ marginBottom: 8 }}>
                <span className="badge badge-blue">
                  Diet: {menu.applied_diet}
                </span>
                <span className="badge">
                  Excluded:{" "}
                  {menu.excluded_allergens.length > 0
                    ? menu.excluded_allergens.join(", ")
                    : "none"}
                </span>
                <span className="muted">{menu.restaurant.open_hours} IST</span>
              </div>
              {menu.dishes.length === 0 ? (
                <div className="empty-state">
                  No safe dishes on this menu.
                </div>
              ) : (
                menu.dishes.map((d) => (
                  <div key={d.id} className="dish-row">
                    <div>
                      <div>
                        <strong>{d.name}</strong>{" "}
                        <span className="muted mono">{d.id}</span>
                      </div>
                      <div className="row" style={{ marginTop: 4 }}>
                        <span
                          className={`badge ${
                            d.veg_type === "veg"
                              ? "badge-green"
                              : d.veg_type === "egg"
                                ? "badge-amber"
                                : "badge-red"
                          }`}
                        >
                          {d.veg_type}
                        </span>
                        {d.jain_friendly && (
                          <span className="badge badge-green">Jain</span>
                        )}
                        <span className="badge">Spice {d.spice_level}/5</span>
                        <span className="badge badge-blue">
                          {d.eta_minutes} min
                        </span>
                        <span className="muted">
                          Allergens:{" "}
                          {d.allergens.length > 0
                            ? d.allergens.join(", ")
                            : "none"}
                        </span>
                      </div>
                    </div>
                    <div className="row">
                      <strong>₹{d.price}</strong>
                      <button
                        className="btn btn-primary btn-sm"
                        onClick={() => addDish(d.id, 1)}
                      >
                        Add
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
