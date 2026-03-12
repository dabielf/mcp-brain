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
        <div className="text-[#6b6b8a] text-sm">Loading settings…</div>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-lg">
      <h2 className="text-lg font-semibold text-white mb-6">Settings</h2>

      {/* Timezone */}
      <section className="mb-8">
        <h3 className="text-sm font-medium text-[#e0e0e0] mb-1">Timezone</h3>
        <p className="text-xs text-[#6b6b8a] mb-3">
          Used for date display and scheduling. E.g. <code className="text-[#9b9bbb]">America/New_York</code>
        </p>
        <div className="flex gap-2">
          <input
            type="text"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            placeholder="UTC"
            className="flex-1 bg-[#1a1a2e] border border-[#2a2a4a] rounded-md px-3 py-2 text-sm text-[#e0e0e0] placeholder:text-[#6b6b8a] focus:outline-none focus:border-[#4a4a8a]"
          />
          <button
            onClick={saveTimezone}
            disabled={savingTimezone}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-sm rounded-md transition-colors"
          >
            {savingTimezone ? "Saving…" : "Save"}
          </button>
        </div>
      </section>

      {/* AI Provider */}
      <section className="mb-8">
        <h3 className="text-sm font-medium text-[#e0e0e0] mb-1">AI Provider</h3>
        <p className="text-xs text-[#6b6b8a] mb-3">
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
                  ? "bg-indigo-600 border-indigo-600 text-white"
                  : "bg-[#1a1a2e] border-[#2a2a4a] text-[#9b9bbb] hover:text-white hover:border-[#4a4a8a]",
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
      <div className="border-t border-[#2a2a4a] my-8" />

      {/* Logout */}
      <section>
        <h3 className="text-sm font-medium text-[#e0e0e0] mb-1">Session</h3>
        <p className="text-xs text-[#6b6b8a] mb-3">
          Sign out of the current session.
        </p>
        <button
          onClick={logout}
          disabled={loggingOut}
          className="px-4 py-2 bg-red-900/40 hover:bg-red-900/60 border border-red-800/50 disabled:opacity-50 text-red-400 text-sm rounded-md transition-colors"
        >
          {loggingOut ? "Signing out…" : "Sign out"}
        </button>
      </section>
    </div>
  );
}
