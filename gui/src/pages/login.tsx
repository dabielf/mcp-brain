import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function Login() {
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      await api.auth.login(key);
      navigate("/explorer");
    } catch {
      setError("Invalid API key");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="flex items-center justify-center min-h-screen bg-[#100f14]"
      style={{
        backgroundImage:
          "radial-gradient(ellipse 60% 50% at 50% 50%, rgba(212,160,74,0.08) 0%, transparent 70%)",
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="w-80 space-y-5 animate-fadeInUp"
      >
        {/* Brand */}
        <div className="text-center space-y-1 mb-6">
          <h1 className="font-[family-name:var(--font-heading)] text-3xl font-semibold text-[#ece9f1] tracking-tight">
            Open<span className="text-[#d4a04a]">Brain</span>
          </h1>
          <p className="text-sm text-[#9d99a8]">Your second brain</p>
        </div>

        {/* Input */}
        <Input
          type="password"
          placeholder="API Key"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          className="bg-[#1a1822] border-[#2e2a38] text-[#ece9f1] placeholder:text-[#6e6a78] focus-visible:ring-[#d4a04a] focus-visible:border-[#d4a04a]"
        />

        {/* Error */}
        {error && (
          <p className="text-sm text-[#ef4444]">{error}</p>
        )}

        {/* Submit */}
        <Button
          type="submit"
          className="w-full bg-[#d4a04a] text-[#100f14] font-semibold hover:bg-[#e5b35a] transition-colors disabled:opacity-50 border-0"
          disabled={loading || !key}
        >
          {loading ? "..." : "Login"}
        </Button>
      </form>
    </div>
  );
}
