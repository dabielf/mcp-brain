import { useState, useRef, useCallback } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { api, type Node } from "@/lib/api";
import { useQuery, setQueryData } from "@/lib/store";
import { relativeTime } from "@/lib/constants";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { NodeDetail } from "@/components/node-detail";
import { CardGridSkeleton } from "@/components/skeleton";
import { Check, X, Loader2, ChevronDown, Sparkles } from "lucide-react";

type InsightStatus = "pending" | "validated" | "dismissed";

function getStatus(node: Node): InsightStatus {
  if (node.metadata.validated) return "validated";
  if (node.metadata.dismissed) return "dismissed";
  return "pending";
}

interface InsightCardProps {
  node: Node;
  onValidate: (node: Node) => void;
  onDismiss: (node: Node) => void;
  onSelect: (id: string) => void;
  busy: boolean;
  exiting?: "validated" | "dismissed";
}

function InsightCard({ node, onValidate, onDismiss, onSelect, busy, exiting }: InsightCardProps) {
  const content = (node.metadata.content as string) || "";
  const sourceCount = Array.isArray(node.metadata.source_ids) ? node.metadata.source_ids.length : 0;
  const tags = node.tags.filter((t) => t !== "insight" && t !== "consolidation");

  return (
    <div
      className={[
        "bg-[#1a1822] border border-[#2e2a38] border-l-2 rounded-lg p-4 cursor-pointer transition-all duration-300 group",
        exiting
          ? "opacity-40 scale-[0.98] pointer-events-none"
          : "border-l-[#d4a04a]/25 hover:border-[#d4a04a40] hover:-translate-y-px hover:shadow-lg hover:shadow-black/20 active:translate-y-0",
        exiting === "validated" ? "border-l-[#4ade80]" : "",
        exiting === "dismissed" ? "border-l-red-400/50" : "",
      ].join(" ")}
      onClick={() => !exiting && onSelect(node.id)}
    >
      <p className={`text-sm leading-relaxed transition-colors duration-300 ${exiting ? "text-[#6e6a78]" : "text-[#ece9f1]"}`}>
        {content}
      </p>

      <div className="flex items-center gap-2 mt-3 flex-wrap">
        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {tags.slice(0, 3).map((tag) => (
              <span key={tag} className="text-[10px] px-1.5 py-0.5 rounded bg-[#2e2a38]/50 text-[#6e6a78]">
                {tag}
              </span>
            ))}
            {tags.length > 3 && (
              <span className="text-[10px] text-[#6e6a78]">+{tags.length - 3}</span>
            )}
          </div>
        )}
        {sourceCount > 0 && (
          <span className="text-[10px] text-[#6e6a78]">
            from {sourceCount} node{sourceCount !== 1 ? "s" : ""}
          </span>
        )}
        <span className="text-[10px] text-[#6e6a78] ml-auto">{relativeTime(node.created_at)}</span>
      </div>

      {/* Action buttons — visible on hover, hidden during exit */}
      {!exiting && (
        <div className="flex items-center gap-2 mt-3 pt-3 border-t border-[#2e2a38] opacity-0 group-hover:opacity-100 transition-opacity">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-[#4ade80] hover:text-[#4ade80] hover:bg-[#4ade80]/10 gap-1.5"
            disabled={busy}
            onClick={(e) => { e.stopPropagation(); onValidate(node); }}
          >
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
            Useful
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-[#6e6a78] hover:text-red-400 hover:bg-red-400/10 gap-1.5"
            disabled={busy}
            onClick={(e) => { e.stopPropagation(); onDismiss(node); }}
          >
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3" />}
            Dismiss
          </Button>
        </div>
      )}

      {/* Exit confirmation */}
      {exiting && (
        <div className="flex items-center gap-1.5 mt-3 pt-3 border-t border-[#2e2a38]">
          {exiting === "validated" ? (
            <><Check className="h-3.5 w-3.5 text-[#4ade80]" /><span className="text-xs text-[#4ade80]">Marked useful</span></>
          ) : (
            <><X className="h-3.5 w-3.5 text-red-400/70" /><span className="text-xs text-red-400/70">Dismissed</span></>
          )}
        </div>
      )}
    </div>
  );
}

function ReviewedRow({ node, onSelect }: { node: Node; onSelect: (id: string) => void }) {
  const content = (node.metadata.content as string) || "";
  const validated = Boolean(node.metadata.validated);

  return (
    <div
      className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-[#1a1822] cursor-pointer group transition-colors"
      onClick={() => onSelect(node.id)}
    >
      {validated ? (
        <Check className="h-3.5 w-3.5 text-[#4ade80]/60 flex-shrink-0" />
      ) : (
        <X className="h-3.5 w-3.5 text-red-400/60 flex-shrink-0" />
      )}
      <span className={`text-sm truncate flex-1 ${validated ? "text-[#9d99a8]" : "text-[#6e6a78] line-through"}`}>
        {content.length > 80 ? content.slice(0, 80) + "..." : content}
      </span>
      <span className="text-[10px] text-[#6e6a78]/60 flex-shrink-0">
        {relativeTime(node.created_at)}
      </span>
    </div>
  );
}

export function Insights() {
  const { data, loading } = useQuery<Node[]>("nodes:insight", () =>
    api.nodes.search({ tags: "insight", sort: "newest", limit: "50" }).then((r) => r.results)
  );
  const nodes = data ?? [];
  const { id: selectedId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showReviewed, setShowReviewed] = useState(false);
  // Track exiting items: id → action type, stays visible briefly before moving to reviewed
  const [exiting, setExiting] = useState<Record<string, "validated" | "dismissed">>({});
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const handleAction = useCallback(async (node: Node, action: "validate" | "dismiss") => {
    const field = action === "validate" ? "validated" : "dismissed";
    setBusyId(node.id);

    try {
      await api.nodes.update(node.id, {
        metadata: { ...node.metadata, [field]: true },
      });
      // Show exit state briefly, then commit to store
      setExiting((prev) => ({ ...prev, [node.id]: action === "validate" ? "validated" : "dismissed" }));
      timers.current[node.id] = setTimeout(() => {
        setQueryData("nodes:insight", (nodes ?? []).map((n: Node) =>
          n.id === node.id ? { ...n, metadata: { ...n.metadata, [field]: true } } : n
        ));
        setExiting((prev) => {
          const next = { ...prev };
          delete next[node.id];
          return next;
        });
      }, 600);
    } catch {
      // no-op, api interceptor handles
    } finally {
      setBusyId(null);
    }
  }, [nodes]);

  const pending = nodes.filter((n) => getStatus(n) === "pending");
  const reviewed = nodes.filter((n) => getStatus(n) !== "pending");

  return (
    <div className="flex h-full overflow-hidden">
      <div className="flex flex-col flex-1 min-w-0 p-6 overflow-hidden">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h2 className="text-xl font-bold text-[#ece9f1] font-[family-name:var(--font-heading)] tracking-tight">Insights</h2>
            <p className="text-xs text-[#6e6a78] mt-0.5">Patterns discovered across your notes</p>
          </div>
          <span className="text-xs text-[#6e6a78]">
            <span className="text-[#d4a04a] font-medium font-[family-name:var(--font-mono)]">{pending.length}</span> to review
          </span>
        </div>

        {loading ? (
          <CardGridSkeleton count={4} cols="grid-cols-1" />
        ) : (
          <ScrollArea className="flex-1">
            <div className="space-y-6 pr-2">
              {/* Pending insights */}
              <div className="space-y-3">
                {pending.length === 0 && Object.keys(exiting).length === 0 ? (
                  <div className="flex flex-col items-center py-12 text-center animate-fadeIn">
                    <div className="w-10 h-10 rounded-full bg-[#d4a04a]/10 flex items-center justify-center mb-3">
                      <Sparkles className="h-5 w-5 text-[#d4a04a]/70" />
                    </div>
                    <p className="text-[#9d99a8] text-sm font-medium">All insights reviewed</p>
                  </div>
                ) : (
                  pending.map((node) => (
                    <InsightCard
                      key={node.id}
                      node={node}
                      onValidate={(n) => handleAction(n, "validate")}
                      onDismiss={(n) => handleAction(n, "dismiss")}
                      onSelect={(id) => navigate(selectedId === id ? "/insights" : `/insights/${id}`)}
                      busy={busyId === node.id}
                      exiting={exiting[node.id]}
                    />
                  ))
                )}
              </div>

              {/* Reviewed — collapsible */}
              {reviewed.length > 0 && (
                <div>
                  <button
                    onClick={() => setShowReviewed((v) => !v)}
                    className="flex items-center gap-2 text-xs text-[#6e6a78] hover:text-[#9d99a8] transition-colors mb-1 w-full"
                  >
                    <div className="h-px flex-1 bg-[#2e2a38]" />
                    <span className="flex items-center gap-1 flex-shrink-0">
                      <ChevronDown
                        className={`h-3 w-3 transition-transform ${showReviewed ? "rotate-180" : ""}`}
                      />
                      {reviewed.length} reviewed
                    </span>
                    <div className="h-px flex-1 bg-[#2e2a38]" />
                  </button>

                  {showReviewed && (
                    <div className="mt-1 space-y-0.5">
                      {reviewed.map((node) => (
                        <ReviewedRow
                          key={node.id}
                          node={node}
                          onSelect={(id) => navigate(selectedId === id ? "/insights" : `/insights/${id}`)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </ScrollArea>
        )}
      </div>

      {/* Detail panel */}
      {selectedId && (
        <div className="w-[28rem] border-l border-[#2e2a38] flex flex-col overflow-hidden flex-shrink-0 animate-[slideInRight_0.2s_ease-out]">
          <NodeDetail
            key={selectedId}
            nodeId={selectedId}
            onClose={() => navigate("/insights")}
            onDeleted={() => navigate("/insights")}
          />
        </div>
      )}
    </div>
  );
}
