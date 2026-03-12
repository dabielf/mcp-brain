import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api, type Settings } from "@/lib/api";

export function Settings() {
  const navigate = useNavigate();
  const [settings, setSettings] = useState<Settings>({ timezone: null, ai_provider: null });
  const [loading, setLoading] = useState(true);
  const [savingTimezone, setSavingTimezone] = useState(false);
  const [savingProvider, setSavingProvider] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [timezone, setTimezone] = useState("");
  const [aiProvider, setAiProvider] = useState("");

  useEffect(() => {
    api.settings.get().then((s) => {
      setSettings(s);
      setTimezone(s.timezone ?? "");
      setAiProvider(s.ai_provider ?? "workers-ai");
      setLoading(false);
    }).catch(() => {
      setLoading(false);
    });
  }, []);

  const saveTimezone = async () => {
    setSavingTimezone(true);
    try {
      await api.settings.set("timezone", timezone || null);
      setSettings((prev) => ({ ...prev, timezone: timezone || null }));
      toast.success("Timezone saved");
    } catch {
      toast.error("Failed to save timezone");
    } finally {
      setSavingTimezone(false);
    }
  };

  const saveProvider = async (value: string) => {
    setSavingProvider(true);
    setAiProvider(value);
    try {
      await api.settings.set("ai_provider", value);
      setSettings((prev) => ({ ...prev, ai_provider: value }));
      toast.success("AI provider saved");
    } catch {
      toast.error("Failed to save AI provider");
    } finally {
      setSavingProvider(false);
    }
  };

  const logout = async () => {
    setLoggingOut(true);
    try {
      await api.auth.logout();
    } catch {
      // ignore — redirect regardless
    }
    navigate("/login");
  };

  if (loading) {
    return (
      <div className="p-6">
        <div className="text-[#6e6a78] text-sm">Loading settings…</div>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-lg animate-fadeIn">
      <h2 className="text-xl font-bold text-[#ece9f1] font-[family-name:var(--font-heading)] tracking-tight mb-6">
        Settings
      </h2>

      {/* Timezone */}
      <section className="mb-8">
        <h3 className="text-sm font-medium text-[#ece9f1] mb-1">Timezone</h3>
        <p className="text-xs text-[#6e6a78] mb-3">
          Used for date display and scheduling. E.g.{" "}
          <code className="text-[#9d99a8]">America/New_York</code>
        </p>
        <div className="flex gap-2">
          <input
            type="text"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            placeholder="UTC"
            className="flex-1 bg-[#1a1822] border border-[#2e2a38] rounded-md px-3 py-2 text-sm text-[#ece9f1] placeholder:text-[#6e6a78] focus:outline-none focus:border-[#d4a04a] transition-colors"
          />
          <button
            onClick={saveTimezone}
            disabled={savingTimezone}
            className="px-4 py-2 bg-[#d4a04a] hover:bg-[#e5b35a] disabled:opacity-50 text-[#100f14] font-medium text-sm rounded-md transition-colors"
          >
            {savingTimezone ? "Saving…" : "Save"}
          </button>
        </div>
      </section>

      {/* AI Provider */}
      <section className="mb-8">
        <h3 className="text-sm font-medium text-[#ece9f1] mb-1">AI Provider</h3>
        <p className="text-xs text-[#6e6a78] mb-3">
          LLM used for consolidation, dedup, and insights. Embeddings always use Workers AI.
        </p>
        <div className="flex gap-2">
          {(["workers-ai", "gemini"] as const).map((provider) => (
            <button
              key={provider}
              onClick={() => saveProvider(provider)}
              disabled={savingProvider}
              className={[
                "px-4 py-2 rounded-md text-sm font-medium transition-colors border",
                aiProvider === provider
                  ? "bg-[#d4a04a] border-[#d4a04a] text-[#100f14]"
                  : "bg-[#1a1822] border-[#2e2a38] text-[#9d99a8] hover:text-[#ece9f1] hover:border-[#d4a04a]",
                savingProvider ? "opacity-50 pointer-events-none" : "",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              {provider}
            </button>
          ))}
        </div>
      </section>

      {/* Divider */}
      <div className="border-t border-[#2e2a38] my-8" />

      {/* Logout */}
      <section>
        <h3 className="text-sm font-medium text-[#ece9f1] mb-1">Session</h3>
        <p className="text-xs text-[#6e6a78] mb-3">
          Sign out of the current session.
        </p>
        <button
          onClick={logout}
          disabled={loggingOut}
          className="px-4 py-2 bg-[#ef4444]/10 hover:bg-[#ef4444]/20 border border-[#ef4444]/30 disabled:opacity-50 text-[#ef4444] text-sm rounded-md transition-colors"
        >
          {loggingOut ? "Signing out…" : "Sign out"}
        </button>
      </section>
    </div>
  );
}
