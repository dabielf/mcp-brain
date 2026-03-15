import { useState, useCallback } from "react";
import { useParams, useNavigate } from "react-router-dom";
import ReactMarkdown from "react-markdown";
import { api, type ContextSummary, type ContextDetail } from "@/lib/api";
import { useQuery, invalidateQueries } from "@/lib/store";
import { relativeTime, truncate } from "@/lib/constants";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { CardGridSkeleton } from "@/components/skeleton";
import {
  Layers,
  Pencil,
  Trash2,
  ArrowLeft,
  Loader2,
  Save,
  Pin,
  PinOff,
  AlertCircle,
} from "lucide-react";

// ── Helpers ──────────────────────────────────────────────────────────────────

const TYPE_CONFIG: Record<string, { label: string; color: string; bg: string; border: string }> = {
  personal: { label: "Personal", color: "text-amber-400", bg: "bg-amber-400/10", border: "border-amber-400/30" },
  quick:    { label: "Quick",    color: "text-blue-400",  bg: "bg-blue-400/10",  border: "border-blue-400/30" },
  thematic: { label: "Thematic", color: "text-emerald-400", bg: "bg-emerald-400/10", border: "border-emerald-400/30" },
};

function TypeBadge({ type }: { type: string }) {
  const config = TYPE_CONFIG[type] ?? { label: type, color: "text-[#9d99a8]", bg: "bg-[#9d99a8]/10", border: "border-[#9d99a8]/30" };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider border ${config.color} ${config.bg} ${config.border}`}>
      {config.label}
    </span>
  );
}

// ── Card ─────────────────────────────────────────────────────────────────────

function ContextCard({
  ctx,
  onSelect,
}: {
  ctx: ContextSummary;
  onSelect: (name: string) => void;
}) {
  const pendingCount = (ctx.metadata as Record<string, unknown>)?.pendingUpdatesCount as number | undefined;
  return (
    <button
      onClick={() => onSelect(ctx.name)}
      className="w-full text-left bg-[#1a1822] border border-[#2e2a38] rounded-lg p-4 hover:border-[#d4a04a40] hover:-translate-y-px hover:shadow-lg hover:shadow-black/20 transition-all group"
    >
      <div className="flex items-center gap-2 mb-2">
        <Layers className="h-4 w-4 text-[#d4a04a] flex-shrink-0" />
        <span className="text-sm font-semibold text-[#ece9f1] truncate flex-1">
          {ctx.name}
        </span>
        {ctx.pinned && <Pin className="h-3 w-3 text-amber-400 flex-shrink-0" />}
      </div>
      <div className="flex items-center gap-2 mb-2">
        <TypeBadge type={ctx.contextType} />
        {pendingCount != null && pendingCount > 0 && (
          <span className="text-[10px] text-amber-400 font-medium">
            {pendingCount} pending
          </span>
        )}
      </div>
      <p className="text-xs text-[#9d99a8] leading-relaxed line-clamp-2">
        {truncate(ctx.content, 150)}
      </p>
      <p className="text-[10px] text-[#6e6a78] mt-2">
        {relativeTime(ctx.lastTouched)}
      </p>
    </button>
  );
}

// ── Detail view ──────────────────────────────────────────────────────────────

function ContextDetailView({
  name,
  onBack,
  onDeleted,
}: {
  name: string;
  onBack: () => void;
  onDeleted: () => void;
}) {
  const { data: ctx, loading } = useQuery<ContextDetail>(
    `context:${name}`,
    () => api.contexts.get(name)
  );
  const [editing, setEditing] = useState(false);
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [togglingPin, setTogglingPin] = useState(false);

  const startEdit = useCallback(() => {
    if (!ctx) return;
    setContent(ctx.content);
    setEditing(true);
  }, [ctx]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.contexts.update(name, { content });
      invalidateQueries(`context:${name}`);
      invalidateQueries("/contexts");
      setEditing(false);
    } catch {
      // api interceptor handles errors
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async () => {
    if (!ctx) return;
    setTogglingPin(true);
    try {
      await api.contexts.update(name, { pinned: !ctx.pinned });
      invalidateQueries(`context:${name}`);
      invalidateQueries("/contexts");
    } catch {
      // api interceptor
    } finally {
      setTogglingPin(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await api.contexts.delete(name);
      invalidateQueries("/contexts");
      onDeleted();
    } catch {
      // api interceptor
    } finally {
      setDeleting(false);
      setDeleteOpen(false);
    }
  };

  if (loading || !ctx) {
    return (
      <div className="p-6">
        <div className="skeleton h-6 w-48 mb-4" />
        <div className="skeleton h-4 w-full mb-2" />
        <div className="skeleton h-4 w-3/4 mb-2" />
        <div className="skeleton h-4 w-5/6" />
      </div>
    );
  }

  const metadata = ctx.metadata as Record<string, unknown>;
  const pendingUpdates = ctx.pendingUpdates;

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-3 px-6 py-4 border-b border-[#2e2a38]">
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-[#6e6a78] hover:text-[#ece9f1]"
          onClick={onBack}
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-[#ece9f1] truncate font-[family-name:var(--font-heading)]">
              {ctx.name}
            </h3>
            <TypeBadge type={ctx.contextType} />
          </div>
          <p className="text-xs text-[#6e6a78] truncate mt-0.5">
            Last touched {relativeTime(ctx.lastTouched)}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={handleTogglePin}
            disabled={togglingPin}
            className={`gap-1.5 ${ctx.pinned ? "text-amber-400 hover:text-amber-300" : "text-[#6e6a78] hover:text-[#ece9f1]"}`}
          >
            {togglingPin ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : ctx.pinned ? (
              <PinOff className="h-3 w-3" />
            ) : (
              <Pin className="h-3 w-3" />
            )}
            {ctx.pinned ? "Unpin" : "Pin"}
          </Button>
          {editing ? (
            <Button
              size="sm"
              onClick={handleSave}
              disabled={saving}
              className="gap-1.5 bg-[#d4a04a] hover:bg-[#e5b35a] text-[#100f14] font-semibold border-0"
            >
              {saving ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Save className="h-3 w-3" />
              )}
              Save
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              onClick={startEdit}
              className="gap-1.5 text-[#9d99a8] hover:text-[#ece9f1]"
            >
              <Pencil className="h-3 w-3" />
              Edit
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setDeleteOpen(true)}
            className="text-[#6e6a78] hover:text-red-400"
          >
            <Trash2 className="h-3 w-3" />
          </Button>
        </div>
      </div>

      {/* Content */}
      {editing ? (
        <div className="flex-1 flex flex-col p-4 gap-3 min-h-0">
          <div className="flex-1 flex flex-col min-h-0">
            <label className="text-[11px] uppercase tracking-wider text-[#6e6a78] font-medium mb-1 block">
              Content
            </label>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              className="flex-1 min-h-0 bg-[#100f14] border border-[#2e2a38] rounded-md p-3 text-sm text-[#ece9f1] font-[family-name:var(--font-mono)] resize-none focus:outline-none focus:border-[#d4a04a] leading-relaxed"
            />
          </div>
        </div>
      ) : (
        <ScrollArea className="flex-1">
          <div className="max-w-2xl mx-auto px-8 py-6 space-y-6">
            {/* Main content */}
            <div>
              <label className="text-[11px] uppercase tracking-wider text-[#6e6a78] font-medium mb-2 block">
                Content
              </label>
              <div className="markdown-content text-sm text-[#ece9f1] leading-relaxed">
                <ReactMarkdown
                  components={{
                    h1: ({ children }) => <h1 className="text-lg font-bold text-[#d4a04a] mt-4 mb-2 first:mt-0">{children}</h1>,
                    h2: ({ children }) => <h2 className="text-base font-semibold text-[#d4a04a] mt-3 mb-1.5 first:mt-0">{children}</h2>,
                    h3: ({ children }) => <h3 className="text-sm font-semibold text-[#c8bfd8] mt-2 mb-1 first:mt-0">{children}</h3>,
                    p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
                    ul: ({ children }) => <ul className="list-disc list-inside mb-2 space-y-0.5 pl-2">{children}</ul>,
                    ol: ({ children }) => <ol className="list-decimal list-inside mb-2 space-y-0.5 pl-2">{children}</ol>,
                    li: ({ children }) => <li className="text-[#ece9f1]">{children}</li>,
                    strong: ({ children }) => <strong className="font-semibold text-[#ece9f1]">{children}</strong>,
                    em: ({ children }) => <em className="italic text-[#c8bfd8]">{children}</em>,
                    code: ({ children, className }) =>
                      className ? (
                        <code className="block bg-[#100f14] border border-[#2e2a38] rounded-md p-3 text-xs font-[family-name:var(--font-mono)] text-[#ece9f1] overflow-x-auto my-2">{children}</code>
                      ) : (
                        <code className="bg-[#100f14] border border-[#2e2a38] rounded px-1 py-0.5 text-xs font-[family-name:var(--font-mono)] text-[#e5b35a]">{children}</code>
                      ),
                    pre: ({ children }) => <pre className="my-2">{children}</pre>,
                    a: ({ href, children }) => <a href={href} className="text-[#d4a04a] hover:text-[#e5b35a] underline underline-offset-2" target="_blank" rel="noreferrer">{children}</a>,
                    blockquote: ({ children }) => <blockquote className="border-l-2 border-[#d4a04a]/40 pl-3 italic text-[#9d99a8] my-2">{children}</blockquote>,
                    hr: () => <hr className="border-[#2e2a38] my-3" />,
                  }}
                >
                  {ctx.content}
                </ReactMarkdown>
              </div>
            </div>

            {/* Pending updates */}
            {pendingUpdates && pendingUpdates.length > 0 && (
              <div>
                <label className="text-[11px] uppercase tracking-wider text-amber-400 font-medium mb-2 flex items-center gap-1.5">
                  <AlertCircle className="h-3 w-3" />
                  Pending Updates ({pendingUpdates.length})
                </label>
                <div className="space-y-2">
                  {pendingUpdates.map((update, i) => {
                    const content = typeof update === "string"
                      ? update
                      : (update as Record<string, unknown>)?.content as string | undefined;
                    return (
                      <div
                        key={i}
                        className="bg-amber-400/5 border border-amber-400/20 rounded-md p-3 text-sm text-[#ece9f1]"
                      >
                        {content != null ? (
                          <div className="markdown-content leading-relaxed">
                            <ReactMarkdown
                              components={{
                                h1: ({ children }) => <h1 className="text-base font-bold text-[#d4a04a] mt-3 mb-1 first:mt-0">{children}</h1>,
                                h2: ({ children }) => <h2 className="text-sm font-semibold text-[#d4a04a] mt-2 mb-1 first:mt-0">{children}</h2>,
                                h3: ({ children }) => <h3 className="text-sm font-semibold text-[#c8bfd8] mt-2 mb-0.5 first:mt-0">{children}</h3>,
                                p: ({ children }) => <p className="mb-1.5 last:mb-0">{children}</p>,
                                ul: ({ children }) => <ul className="list-disc list-inside mb-1.5 space-y-0.5 pl-2">{children}</ul>,
                                ol: ({ children }) => <ol className="list-decimal list-inside mb-1.5 space-y-0.5 pl-2">{children}</ol>,
                                li: ({ children }) => <li className="text-[#ece9f1]">{children}</li>,
                                strong: ({ children }) => <strong className="font-semibold text-[#ece9f1]">{children}</strong>,
                                em: ({ children }) => <em className="italic text-[#c8bfd8]">{children}</em>,
                                code: ({ children }) => <code className="bg-[#100f14] rounded px-1 py-0.5 text-xs font-[family-name:var(--font-mono)] text-[#e5b35a]">{children}</code>,
                              }}
                            >
                              {content}
                            </ReactMarkdown>
                          </div>
                        ) : (
                          <pre className="text-xs whitespace-pre-wrap font-[family-name:var(--font-mono)]">{JSON.stringify(update, null, 2)}</pre>
                        )}
                      </div>
                    );
                  })}
                </div>
                <p className="text-[10px] text-[#6e6a78] mt-1.5">
                  These updates are applied by agents via MCP, not from the GUI.
                </p>
              </div>
            )}

            {/* Metadata */}
            {Object.keys(metadata).length > 0 && (
              <div>
                <label className="text-[11px] uppercase tracking-wider text-[#6e6a78] font-medium mb-2 block">
                  Metadata
                </label>
                <div className="bg-[#100f14] border border-[#2e2a38] rounded-md p-3 space-y-1.5">
                  {Object.entries(metadata).map(([key, value]) => (
                    <div key={key} className="flex items-start gap-2 text-xs">
                      <span className="text-[#6e6a78] font-medium min-w-[80px] flex-shrink-0">{key}</span>
                      <span className="text-[#9d99a8] break-all">
                        {typeof value === "object" ? JSON.stringify(value) : String(value)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Timestamps */}
            <div className="flex items-center gap-4 text-[10px] text-[#6e6a78] pt-2 border-t border-[#2e2a38]">
              <span>Created {relativeTime(ctx.createdAt)}</span>
              <span>Updated {relativeTime(ctx.updatedAt)}</span>
            </div>
          </div>
        </ScrollArea>
      )}

      {/* Delete dialog */}
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent className="bg-[#1a1822] border-[#2e2a38] text-[#ece9f1]">
          <DialogHeader>
            <DialogTitle>Delete context</DialogTitle>
            <DialogDescription className="text-[#6e6a78]">
              Delete "{name}"? This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setDeleteOpen(false)}
              className="text-[#9d99a8]"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleDelete}
              disabled={deleting}
            >
              {deleting && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Main page ────────────────────────────────────────────────────────────────

type TabKey = "all" | "personal" | "quick" | "thematic";

export function Contexts() {
  const { data, loading } = useQuery<ContextSummary[]>(
    "/contexts",
    () => api.contexts.list()
  );
  const allContexts = data ?? [];
  const { name: selected } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<TabKey>("all");

  if (selected) {
    return (
      <ContextDetailView
        key={selected}
        name={selected}
        onBack={() => navigate("/contexts")}
        onDeleted={() => navigate("/contexts")}
      />
    );
  }

  const tabs: { key: TabKey; label: string }[] = [
    { key: "all", label: "All" },
    { key: "personal", label: "Personal" },
    { key: "quick", label: "Quick" },
    { key: "thematic", label: "Thematic" },
  ];

  const filtered = activeTab === "all"
    ? allContexts
    : allContexts.filter((c) => c.contextType === activeTab);

  // Sort: pinned first, then by lastTouched descending
  const sorted = [...filtered].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return new Date(b.lastTouched).getTime() - new Date(a.lastTouched).getTime();
  });

  return (
    <div className="p-6 flex flex-col h-full overflow-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="text-xl font-bold text-[#ece9f1] font-[family-name:var(--font-heading)] tracking-tight">
            Contexts
          </h2>
          <p className="text-xs text-[#6e6a78] mt-0.5">
            Persistent memory contexts managed by your AI agents
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 mb-4 border-b border-[#2e2a38] pb-px">
        {tabs.map((tab) => {
          const count = tab.key === "all"
            ? allContexts.length
            : allContexts.filter((c) => c.contextType === tab.key).length;
          return (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`px-3 py-2 text-xs font-medium rounded-t-md transition-colors relative ${
                activeTab === tab.key
                  ? "text-[#ece9f1] bg-[#1a1822]"
                  : "text-[#6e6a78] hover:text-[#9d99a8]"
              }`}
            >
              {tab.label}
              {count > 0 && (
                <span className={`ml-1.5 text-[10px] ${activeTab === tab.key ? "text-[#d4a04a]" : "text-[#6e6a78]"}`}>
                  {count}
                </span>
              )}
              {activeTab === tab.key && (
                <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#d4a04a]" />
              )}
            </button>
          );
        })}
      </div>

      {loading ? (
        <CardGridSkeleton count={3} cols="grid-cols-1 sm:grid-cols-2 lg:grid-cols-3" />
      ) : sorted.length === 0 ? (
        <div className="flex flex-col items-center py-16 text-center">
          <div className="w-10 h-10 rounded-full bg-[#d4a04a]/10 flex items-center justify-center mb-3">
            <Layers className="h-5 w-5 text-[#d4a04a]/70" />
          </div>
          <p className="text-[#9d99a8] text-sm font-medium">
            {activeTab === "all" ? "No contexts yet" : `No ${activeTab} contexts`}
          </p>
          <p className="text-[#6e6a78] text-xs mt-1">
            Contexts are created and managed by your AI agents
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {sorted.map((ctx) => (
            <ContextCard key={ctx.name} ctx={ctx} onSelect={(name) => navigate(`/contexts/${encodeURIComponent(name)}`)} />
          ))}
        </div>
      )}
    </div>
  );
}
