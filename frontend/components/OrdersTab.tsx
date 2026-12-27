"use client";

import { useEffect, useState } from "react";
import { apiRequest } from "@/lib/api";
import type { Order } from "@/lib/types";

interface OrdersTabProps {
  orders: Order[];
  token: string | null;
  authMode: "bearer" | "cookie";
  onRefresh: () => Promise<void>;
}

const STATUS_BADGE: Record<Order["status"], string> = {
  PLACED: "badge-blue",
  ACCEPTED: "badge-blue",
  PREPARING: "badge-amber",
  OUT_FOR_DELIVERY: "badge-orange",
  DELIVERED: "badge-green",
  CANCELLED: "badge-red",
};

export function OrdersTab({
  orders,
  token,
  authMode,
  onRefresh,
}: OrdersTabProps) {
  const [autoPoll, setAutoPoll] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!autoPoll) return;
    const timer = setInterval(() => {
      onRefresh();
    }, 5000);
    return () => clearInterval(timer);
  }, [autoPoll, onRefresh]);

  const handleCancel = async (orderId: string) => {
    setBusyId(orderId);
    setFeedback(null);
    const res = await apiRequest<Order>(`/api/orders/${orderId}/cancel`, {
      method: "POST",
      token,
      authMode,
    });
    setBusyId(null);
    if (!res.ok || !res.data) {
      setFeedback({
        kind: "error",
        text: `${res.error?.code}: ${res.error?.message}`,
      });
      return;
    }
    setFeedback({
      kind: "ok",
      text: `Order ${orderId} cancelled.`,
    });
    await onRefresh();
  };

  return (
    <div className="card">
      <div className="between" style={{ marginBottom: 12 }}>
        <div>
          <h2 className="card-title" style={{ margin: 0 }}>
            Orders ({orders.length})
          </h2>
          <div className="muted">
            Statuses advance automatically from <span className="mono">placed_at</span>{" "}
            based on backend env intervals.
          </div>
        </div>
        <div className="row">
          <label className="row muted" style={{ cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={autoPoll}
              onChange={(e) => setAutoPoll(e.target.checked)}
            />
            Auto-poll (5s)
          </label>
          <button className="btn btn-sm" onClick={onRefresh}>
            Refresh
          </button>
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

      {orders.length === 0 ? (
        <div className="empty-state">No orders placed yet.</div>
      ) : (
        <div className="grid">
          {orders.map((ord) => (
            <div key={ord.order_id} className="card" style={{ padding: 14 }}>
              <div className="between">
                <div>
                  <strong>{ord.restaurant_name}</strong>{" "}
                  <span className="muted mono">{ord.order_id}</span>
                </div>
                <div className="row">
                  <span className={`badge ${STATUS_BADGE[ord.status]}`}>
                    {ord.status}
                  </span>
                  <button
                    className="btn btn-danger btn-sm"
                    disabled={busyId === ord.order_id}
                    onClick={() => handleCancel(ord.order_id)}
                  >
                    {busyId === ord.order_id ? "Cancelling..." : "Cancel"}
                  </button>
                </div>
              </div>
              <div className="muted" style={{ marginTop: 4 }}>
                Total ₹{ord.total} · ETA {ord.eta_minutes} min · Placed{" "}
                {new Date(ord.placed_at).toLocaleTimeString()} · Address:{" "}
                {ord.address}
              </div>
              <div className="row" style={{ marginTop: 8 }}>
                {ord.items.map((item) => (
                  <span key={item.dish_id} className="badge">
                    {item.quantity}× {item.name} (₹{item.unit_price})
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
