"use client";

import { useState } from "react";
import { apiRequest } from "@/lib/api";
import { ALLERGENS, CITIES, DIETS, type Diet, type Profile } from "@/lib/types";

interface AuthPanelProps {
  onAuthenticated: (token: string, profile?: Profile) => void;
}

export function AuthPanel({ onAuthenticated }: AuthPanelProps) {
  const [mode, setMode] = useState<"eval" | "login" | "signup">("eval");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Shared fields
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [city, setCity] = useState<string>("Bengaluru");
  const [diet, setDiet] = useState<Diet>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState(500);
  const [address, setAddress] = useState("");

  const toggleAllergen = (a: string) => {
    setAllergens((prev) =>
      prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]
    );
  };

  const handleEvalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const res = await apiRequest<{ token: string }>("/api/eval/token", {
      method: "POST",
      body: { diet, allergens, city, budget: Number(budget) || 500 },
    });
    setLoading(false);
    if (!res.ok || !res.data?.token) {
      setError(`${res.error?.code ?? "ERROR"}: ${res.error?.message ?? "Failed"}`);
      return;
    }
    onAuthenticated(res.data.token);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const res = await apiRequest<{ token: string; user: Profile }>(
      "/api/auth/login",
      {
        method: "POST",
        body: { email, password },
      }
    );
    setLoading(false);
    if (!res.ok || !res.data?.token) {
      setError(`${res.error?.code ?? "ERROR"}: ${res.error?.message ?? "Failed"}`);
      return;
    }
    onAuthenticated(res.data.token, res.data.user);
  };

  const handleSignupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const res = await apiRequest<{ token: string; user: Profile }>(
      "/api/auth/signup",
      {
        method: "POST",
        body: {
          email,
          password,
          city,
          diet,
          allergens,
          budget: Number(budget) || 500,
          ...(address.trim() ? { address: address.trim() } : {}),
        },
      }
    );
    setLoading(false);
    if (!res.ok || !res.data?.token) {
      setError(`${res.error?.code ?? "ERROR"}: ${res.error?.message ?? "Failed"}`);
      return;
    }
    onAuthenticated(res.data.token, res.data.user);
  };

  return (
    <div className="auth-wrap">
      <div className="card">
        <h2 className="card-title" style={{ marginBottom: 4 }}>
          Sign in to Test Workbench
        </h2>
        <p className="muted" style={{ marginTop: 0, marginBottom: 14 }}>
          Spin up a fresh eval user in one click, or test standard signup/login.
        </p>

        <div className="chip-group" style={{ marginBottom: 14 }}>
          <button
            type="button"
            className={`chip ${mode === "eval" ? "selected" : ""}`}
            onClick={() => {
              setMode("eval");
              setError(null);
            }}
          >
            Quick Eval Token
          </button>
          <button
            type="button"
            className={`chip ${mode === "login" ? "selected" : ""}`}
            onClick={() => {
              setMode("login");
              setError(null);
            }}
          >
            Login
          </button>
          <button
            type="button"
            className={`chip ${mode === "signup" ? "selected" : ""}`}
            onClick={() => {
              setMode("signup");
              setError(null);
            }}
          >
            Sign Up
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        {mode === "eval" && (
          <form onSubmit={handleEvalSubmit} className="grid">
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
            <button
              className="btn btn-primary"
              type="submit"
              disabled={loading}
            >
              {loading ? "Creating..." : "Create Fresh Test User"}
            </button>
          </form>
        )}

        {mode === "login" && (
          <form onSubmit={handleLoginSubmit} className="grid">
            <div>
              <label className="label">Email</label>
              <input
                className="input"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
            </div>
            <div>
              <label className="label">Password</label>
              <input
                className="input"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
              />
            </div>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={loading}
            >
              {loading ? "Signing in..." : "Login"}
            </button>
          </form>
        )}

        {mode === "signup" && (
          <form onSubmit={handleSignupSubmit} className="grid">
            <div>
              <label className="label">Email</label>
              <input
                className="input"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="alice@example.com"
              />
            </div>
            <div>
              <label className="label">Password (min 8 chars)</label>
              <input
                className="input"
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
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
            <div className="grid grid-2">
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
                <label className="label">Address (optional)</label>
                <input
                  className="input"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="City center default"
                />
              </div>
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
            <button
              className="btn btn-primary"
              type="submit"
              disabled={loading}
            >
              {loading ? "Creating account..." : "Create Account"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
