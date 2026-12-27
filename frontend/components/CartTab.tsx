"use client";

import { useState } from "react";
import { apiRequest } from "@/lib/api";
import type { Cart, Order, OrderPreview } from "@/lib/types";

interface CartTabProps {
  cart: Cart | null;
  token: string | null;
  authMode: "bearer" | "cookie";
  onCartUpdated: (cart: Cart) => void;
  onOrderPlaced: (order: Order) => void;
  onRefreshCart: () => Promise<void>;
}

export function CartTab({
  cart,
  token,
  authMode,
  onCartUpdated,
  onOrderPlaced,
  onRefreshCart,
}: CartTabProps) {
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [reconfirmId, setReconfirmId] = useState<string | null>(null);
  const [manualConfirmId, setManualConfirmId] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: "ok" | "error" | "warn";
    text: string;
  } | null>(null);

  const updateQty = async (dishId: string, qty: number) => {
    setBusy(true);
    setFeedback(null);
    const res = await apiRequest<Cart>("/api/cart", {
      method: "PATCH",
      token,
      authMode,
      body: { dish_id: dishId, quantity: Math.max(0, qty) },
    });
    setBusy(false);
    if (!res.ok || !res.data) {
      setFeedback({
        kind: "error",
        text: `${res.error?.code}: ${res.error?.message}`,
      });
      return;
    }
    onCartUpdated(res.data);
  };

  const clearCart = async () => {
    setBusy(true);
    setFeedback(null);
    const res = await apiRequest<Cart>("/api/cart", {
      method: "DELETE",
      token,
      authMode,
    });
    setBusy(false);
    if (res.ok && res.data) {
      onCartUpdated(res.data);
      setPreview(null);
      setReconfirmId(null);
    }
  };

  const handlePreview = async () => {
    setBusy(true);
    setFeedback(null);
    setReconfirmId(null);
    const res = await apiRequest<OrderPreview>("/api/orders/preview", {
      method: "POST",
      token,
      authMode,
      body: {},
    });
    setBusy(false);
    if (!res.ok || !res.data) {
      setFeedback({
        kind: "error",
        text: `${res.error?.code}: ${res.error?.message}`,
      });
      return;
    }
    setPreview(res.data);
    setManualConfirmId(res.data.confirmation_id);
    if (res.data.requires_reconfirmation) {
      setFeedback({
        kind: "warn",
        text: `Preview created! Total ₹${res.data.total} > ₹2000 — placing will require a second re-confirmation ID.`,
      });
    } else {
      setFeedback({
        kind: "ok",
        text: `Preview ready (${res.data.confirmation_id}). Expires at ${new Date(res.data.expires_at).toLocaleTimeString()}.`,
      });
    }
  };

  const handlePlaceOrder = async (confirmationId: string) => {
    if (!confirmationId.trim()) return;
    setBusy(true);
    setFeedback(null);
    const res = await apiRequest<
      Order & {
        code?: string;
        status?: string;
        reconfirmation_id?: string;
        confirmation_id?: string;
        message?: string;
        total?: number;
      }
    >("/api/orders", {
      method: "POST",
      token,
      authMode,
      body: { confirmation_id: confirmationId.trim() },
    });
    setBusy(false);

    if (
      res.status === 409 &&
      (res.data?.code === "NEEDS_RECONFIRMATION" ||
        res.error?.code === "NEEDS_RECONFIRMATION")
    ) {
      const nextId =
        res.data?.reconfirmation_id ?? res.data?.confirmation_id ?? "";
      setReconfirmId(nextId || null);
      if (nextId) setManualConfirmId(nextId);
      setFeedback({
        kind: "warn",
        text:
          res.data?.message ??
          `NEEDS_RECONFIRMATION: Total exceeds ₹2000. Confirm again with ${nextId}.`,
      });
      return;
    }

    if (!res.ok || !res.data) {
      setFeedback({
        kind: "error",
        text: `${res.error?.code}: ${res.error?.message}`,
      });
      return;
    }

    setPreview(null);
    setReconfirmId(null);
    setManualConfirmId("");
    setFeedback({
      kind: "ok",
      text: `Order placed! ID: ${res.data.order_id} (₹${res.data.total}, ETA ${res.data.eta_minutes} min).`,
    });
    onOrderPlaced(res.data);
    await onRefreshCart();
  };

  return (
    <div className="grid">
      <div className="card">
        <div className="between" style={{ marginBottom: 10 }}>
          <h2 className="card-title" style={{ margin: 0 }}>
            Cart {cart?.restaurant_name ? `— ${cart.restaurant_name}` : ""}
          </h2>
          <div className="row">
            <button className="btn btn-sm" onClick={onRefreshCart}>
              Refresh
            </button>
            {cart && cart.items.length > 0 && (
              <button
                className="btn btn-danger btn-sm"
                disabled={busy}
                onClick={clearCart}
              >
                Clear Cart
              </button>
            )}
          </div>
        </div>

        {feedback && (
          <div
            className={`alert ${
              feedback.kind === "error"
                ? "alert-error"
                : feedback.kind === "warn"
                  ? "alert-warn"
                  : "alert-ok"
            }`}
          >
            {feedback.text}
          </div>
        )}

        {cart && !cart.safe && cart.issues.length > 0 && (
          <div className="alert alert-error">
            <strong>Safety issues detected:</strong>
            <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
              {cart.issues.map((issue, idx) => (
                <li key={idx}>{issue}</li>
              ))}
            </ul>
          </div>
        )}

        {!cart || cart.items.length === 0 ? (
          <div className="empty-state">
            Your cart is empty. Add a dish from Browse & Menu or Genie Chat.
          </div>
        ) : (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th>Dish</th>
                  <th>Tags</th>
                  <th>Price</th>
                  <th>Qty</th>
                  <th>Line Total</th>
                </tr>
              </thead>
              <tbody>
                {cart.items.map((item) => (
                  <tr key={item.dish_id}>
                    <td>
                      <strong>{item.name}</strong>{" "}
                      <span className="muted mono">{item.dish_id}</span>
                    </td>
                    <td>
                      <div className="row">
                        <span className="badge">{item.veg_type}</span>
                        {item.jain_friendly && (
                          <span className="badge badge-green">Jain</span>
                        )}
                        <span className="badge">Spice {item.spice_level}</span>
                        {item.allergens.length > 0 && (
                          <span className="badge badge-amber">
                            {item.allergens.join(", ")}
                          </span>
                        )}
                      </div>
                    </td>
                    <td>₹{item.unit_price}</td>
                    <td>
                      <div className="row">
                        <button
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() =>
                            updateQty(item.dish_id, item.quantity - 1)
                          }
                        >
                          −
                        </button>
                        <span className="mono">{item.quantity}</span>
                        <button
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() =>
                            updateQty(item.dish_id, item.quantity + 1)
                          }
                        >
                          +
                        </button>
                        <button
                          className="btn btn-danger btn-sm"
                          disabled={busy}
                          onClick={() => updateQty(item.dish_id, 0)}
                        >
                          Remove
                        </button>
                      </div>
                    </td>
                    <td>
                      <strong>₹{item.line_total}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="between" style={{ marginTop: 14 }}>
              <div className="row">
                <strong>Total: ₹{cart.total}</strong>
                {cart.eta_minutes !== null && (
                  <span className="badge badge-blue">
                    ETA ~{cart.eta_minutes} min
                  </span>
                )}
                {cart.total > 2000 && (
                  <span className="badge badge-amber">
                    &gt; ₹2000 (requires double confirmation)
                  </span>
                )}
              </div>
              <button
                className="btn btn-primary"
                disabled={busy}
                onClick={handlePreview}
              >
                Preview Order
              </button>
            </div>
          </>
        )}
      </div>

      <div className="card">
        <h3 className="card-title">Order Confirmation Tester</h3>
        {preview && (
          <div className="alert alert-info">
            <div className="between">
              <div>
                <strong>Preview:</strong> {preview.restaurant_name} · ₹
                {preview.total} · ETA {preview.eta_minutes} min
                <div className="muted">
                  Deliver to: {preview.address} · ID:{" "}
                  <span className="mono">{preview.confirmation_id}</span>
                </div>
              </div>
              <button
                className="btn btn-success btn-sm"
                disabled={busy}
                onClick={() => handlePlaceOrder(preview.confirmation_id)}
              >
                Place Order (ID #1)
              </button>
            </div>
          </div>
        )}

        {reconfirmId && (
          <div className="alert alert-warn">
            <div className="between">
              <div>
                <strong>NEEDS_RECONFIRMATION (&gt; ₹2000)</strong>
                <div className="muted">
                  Second Confirmation ID:{" "}
                  <span className="mono">{reconfirmId}</span>
                </div>
              </div>
              <button
                className="btn btn-success btn-sm"
                disabled={busy}
                onClick={() => handlePlaceOrder(reconfirmId)}
              >
                Confirm & Place Order (ID #2)
              </button>
            </div>
          </div>
        )}

        <div className="row">
          <input
            className="input mono"
            style={{ flex: 1 }}
            value={manualConfirmId}
            onChange={(e) => setManualConfirmId(e.target.value)}
            placeholder="Paste confirmation_id (try reusing, expired, or wrong user's ID)"
          />
          <button
            className="btn"
            disabled={busy || !manualConfirmId.trim()}
            onClick={() => handlePlaceOrder(manualConfirmId)}
          >
            Submit confirmation_id
          </button>
        </div>
      </div>
    </div>
  );
}
