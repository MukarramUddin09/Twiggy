"use client";

import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "@/lib/api";
import type { Cart, Order, Profile } from "@/lib/types";
import { AuthPanel } from "./AuthPanel";
import { BrowseTab } from "./BrowseTab";
import { CartTab } from "./CartTab";
import { ChatTab } from "./ChatTab";
import { McpTab } from "./McpTab";
import { OrdersTab } from "./OrdersTab";
import { ProfileTab } from "./ProfileTab";

type TabId = "chat" | "browse" | "cart" | "orders" | "profile" | "mcp";

const TOKEN_STORAGE_KEY = "twiggy_test_token";

export function Workbench() {
  const [token, setToken] = useState<string | null>(null);
  const [authMode, setAuthMode] = useState<"bearer" | "cookie">("bearer");
  const [profile, setProfile] = useState<Profile | null>(null);
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [health, setHealth] = useState<"checking" | "ok" | "down">("checking");
  const [tab, setTab] = useState<TabId>("chat");
  const [booted, setBooted] = useState(false);

  const checkHealth = useCallback(async () => {
    const res = await apiRequest<{ ok: boolean }>("/api/health", {
      authMode: "cookie",
    });
    setHealth(res.ok ? "ok" : "down");
  }, []);

  const refreshProfile = useCallback(
    async (tok: string | null, mode: "bearer" | "cookie") => {
      const res = await apiRequest<Profile>("/api/me", {
        token: tok,
        authMode: mode,
      });
      if (res.ok && res.data) {
        setProfile(res.data);
        return true;
      }
      return false;
    },
    []
  );

  const refreshCart = useCallback(async () => {
    if (!token && authMode === "bearer") return;
    const res = await apiRequest<Cart>("/api/cart", { token, authMode });
    if (res.ok && res.data) setCart(res.data);
  }, [authMode, token]);

  const refreshOrders = useCallback(async () => {
    if (!token && authMode === "bearer") return;
    const res = await apiRequest<{ orders: Order[] }>("/api/orders", {
      token,
      authMode,
    });
    if (res.ok && res.data) setOrders(res.data.orders);
  }, [authMode, token]);

  useEffect(() => {
    checkHealth();
    const saved =
      typeof window !== "undefined"
        ? window.sessionStorage.getItem(TOKEN_STORAGE_KEY)
        : null;
    if (saved) {
      setToken(saved);
      refreshProfile(saved, "bearer").then((ok) => {
        if (!ok) {
          window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
          setToken(null);
        }
        setBooted(true);
      });
    } else {
      refreshProfile(null, "cookie").then((ok) => {
        if (ok) setAuthMode("cookie");
        setBooted(true);
      });
    }
  }, [checkHealth, refreshProfile]);

  useEffect(() => {
    if (profile) {
      refreshCart();
      refreshOrders();
    }
  }, [profile, refreshCart, refreshOrders]);

  const handleAuthenticated = async (newToken: string, initial?: Profile) => {
    setToken(newToken);
    setAuthMode("bearer");
    if (typeof window !== "undefined") {
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, newToken);
    }
    if (initial) {
      setProfile(initial);
    } else {
      await refreshProfile(newToken, "bearer");
    }
    setTab("chat");
  };

  const handleLogout = async () => {
    await apiRequest("/api/auth/logout", {
      method: "POST",
      token,
      authMode,
    });
    if (typeof window !== "undefined") {
      window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
    setToken(null);
    setProfile(null);
    setCart(null);
    setOrders([]);
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">T</div>
          <div>
            <h1>Twiggy Genie</h1>
            <span>API · MCP · Agent Test Workbench</span>
          </div>
        </div>

        <div className="topbar-right">
          <span
            className={`badge ${
              health === "ok"
                ? "badge-green"
                : health === "down"
                  ? "badge-red"
                  : "badge-amber"
            }`}
          >
            API {health === "ok" ? "online" : health === "down" ? "offline" : "..."}
          </span>

          {profile && (
            <>
              <span className="badge badge-blue">
                {profile.city} · {profile.diet}
                {profile.allergens.length > 0
                  ? ` · no ${profile.allergens.join("/")}`
                  : ""}
              </span>
              <select
                className="select"
                style={{ width: "auto", padding: "4px 8px", fontSize: 12 }}
                value={authMode}
                onChange={(e) =>
                  setAuthMode(e.target.value as "bearer" | "cookie")
                }
                title="Switch auth transport to test Bearer vs Cookie + Origin CSRF"
              >
                <option value="bearer">Auth: Bearer</option>
                <option value="cookie">Auth: Cookie</option>
              </select>
              <button className="btn btn-sm" onClick={handleLogout}>
                Sign out
              </button>
            </>
          )}
        </div>
      </header>

      <main className="container">
        {!booted ? (
          <div className="empty-state">Loading workbench...</div>
        ) : !profile ? (
          <AuthPanel onAuthenticated={handleAuthenticated} />
        ) : (
          <>
            <nav className="tabs">
              <button
                className={`tab ${tab === "chat" ? "active" : ""}`}
                onClick={() => setTab("chat")}
              >
                Genie Chat
              </button>
              <button
                className={`tab ${tab === "browse" ? "active" : ""}`}
                onClick={() => setTab("browse")}
              >
                Browse & Menu
              </button>
              <button
                className={`tab ${tab === "cart" ? "active" : ""}`}
                onClick={() => setTab("cart")}
              >
                Cart{" "}
                {cart && cart.item_count > 0 && (
                  <span className="badge badge-orange">{cart.item_count}</span>
                )}
              </button>
              <button
                className={`tab ${tab === "orders" ? "active" : ""}`}
                onClick={() => setTab("orders")}
              >
                Orders{" "}
                {orders.length > 0 && (
                  <span className="badge">{orders.length}</span>
                )}
              </button>
              <button
                className={`tab ${tab === "profile" ? "active" : ""}`}
                onClick={() => setTab("profile")}
              >
                Profile
              </button>
              <button
                className={`tab ${tab === "mcp" ? "active" : ""}`}
                onClick={() => setTab("mcp")}
              >
                MCP Tester
              </button>
            </nav>

            {tab === "chat" && (
              <ChatTab
                token={token}
                authMode={authMode}
                onCartOrOrderChanged={() => {
                  refreshCart();
                  refreshOrders();
                }}
              />
            )}
            {tab === "browse" && (
              <BrowseTab
                token={token}
                authMode={authMode}
                onCartUpdated={setCart}
              />
            )}
            {tab === "cart" && (
              <CartTab
                cart={cart}
                token={token}
                authMode={authMode}
                onCartUpdated={setCart}
                onRefreshCart={refreshCart}
                onOrderPlaced={() => {
                  refreshOrders();
                  setTab("orders");
                }}
              />
            )}
            {tab === "orders" && (
              <OrdersTab
                orders={orders}
                token={token}
                authMode={authMode}
                onRefresh={refreshOrders}
              />
            )}
            {tab === "profile" && (
              <ProfileTab
                profile={profile}
                token={token}
                authMode={authMode}
                onUpdated={(next) => {
                  setProfile(next);
                  refreshCart();
                }}
              />
            )}
            {tab === "mcp" && <McpTab token={token} />}
          </>
        )}
      </main>
    </div>
  );
}
