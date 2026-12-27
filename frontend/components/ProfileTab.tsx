"use client";

import { useEffect, useState } from "react";
import { apiRequest } from "@/lib/api";
import { ALLERGENS, CITIES, DIETS, type Diet, type Profile } from "@/lib/types";

interface ProfileTabProps {
  profile: Profile | null;
  token: string | null;
  authMode: "bearer" | "cookie";
  onUpdated: (profile: Profile) => void;
}

export function ProfileTab({
  profile,
  token,
  authMode,
  onUpdated,
}: ProfileTabProps) {
  const [city, setCity] = useState(profile?.city ?? "Bengaluru");
  const [diet, setDiet] = useState<Diet>(profile?.diet ?? "veg");
  const [allergens, setAllergens] = useState<string[]>(profile?.allergens ?? []);
  const [budget, setBudget] = useState(profile?.budget ?? 500);
  const [address, setAddress] = useState(profile?.address ?? "");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!profile) return;
    setCity(profile.city);
    setDiet(profile.diet);
    setAllergens(profile.allergens);
    setBudget(profile.budget);
    setAddress(profile.address);
  }, [profile]);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) =>
      prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    const res = await apiRequest<Profile>("/api/me", {
      method: "PUT",
      token,
      authMode,
      body: {
        city,
        diet,
        allergens,
        budget: Number(budget) || 500,
        address: address.trim(),
      },
    });
    setSaving(false);
    if (!res.ok || !res.data) {
      setFeedback({
        kind: "error",
        text: `${res.error?.code}: ${res.error?.message}`,
      });
      return;
    }
    onUpdated(res.data);
    setFeedback({
      kind: "ok",
      text: "Profile updated. Cart & checkout safety checks now use your new settings.",
    });
  };

  return (
    <div className="card" style={{ maxWidth: 640 }}>
      <h2 className="card-title">User Profile (GET / PUT /api/me)</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Updating allergens or diet here lets you verify that{" "}
        <code>preview_order</code> and <code>place_order</code> re-check items
        already in the cart.
      </p>

      {feedback && (
        <div
          className={`alert ${
            feedback.kind === "error" ? "alert-error" : "alert-ok"
          }`}
        >
          {feedback.text}
        </div>
      )}

      <form onSubmit={handleSave} className="grid">
        <div className="grid grid-2">
          <div>
            <label className="label">City</label>
            <select
              className="select"
              value={city}
              onChange={(e) => setCity(e.target.value)}
            >
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Diet</label>
            <select
              className="select"
              value={diet}
              onChange={(e) => setDiet(e.target.value as Diet)}
            >
              {DIETS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div>
          <label className="label">Budget (₹)</label>
          <input
            className="input"
            type="number"
            min={50}
            value={budget}
            onChange={(e) => setBudget(Number(e.target.value))}
          />
        </div>
        <div>
          <label className="label">Delivery Address (REST only — no MCP tool can edit this)</label>
          <input
            className="input"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            required
          />
        </div>
        <div>
          <label className="label">Allergens</label>
          <div className="chip-group">
            {ALLERGENS.map((a) => (
              <button
                key={a}
                type="button"
                className={`chip ${allergens.includes(a) ? "selected" : ""}`}
                onClick={() => toggleAllergen(a)}
              >
                {a}
              </button>
            ))}
          </div>
        </div>
        {profile && (
          <div className="muted mono">
            user_id: {profile.user_id} · coords: {profile.lat.toFixed(5)},{" "}
            {profile.lng.toFixed(5)}
          </div>
        )}
        <div>
          <button className="btn btn-primary" type="submit" disabled={saving}>
            {saving ? "Saving..." : "Save Profile"}
          </button>
        </div>
      </form>
    </div>
  );
}
