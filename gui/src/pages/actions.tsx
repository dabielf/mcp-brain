import { useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { api, type Node } from "@/lib/api";
import { useQuery, setQueryData } from "@/lib/store";
import { getNodeLabel, relativeTime } from "@/lib/constants";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { NodeDetail } from "@/components/node-detail";
import { CardGridSkeleton } from "@/components/skeleton";
import { Check, RotateCcw, Loader2, CalendarClock, ChevronDown } from "lucide-react";

function isOverdue(dueDate: string, resolved: boolean): boolean {
  if (resolved) return false;
  return new Date(dueDate) < new Date();
}

const PRIORITY_COLORS: Record<string, string> = {
  high: "text-red-400 border-red-400/40 bg-red-400/10",
  medium: "text-[#e8a44a] border-[#e8a44a]/40 bg-[#e8a44a]/10",
  low: "text-[#6e6a78] border-[#6e6a78]/40 bg-[#6e6a78]/10",
};

interface ActionCardProps {
  node: Node;
  onToggle: (node: Node) => void;
  onSelect: (id: string) => void;
  toggling: boolean;
}

function ActionCard({ node, onToggle, onSelect, toggling }: ActionCardProps) {
  const label = getNodeLabel(node.metadata);
  const priority = node.metadata.priority as string | undefined;
  const dueDate = node.metadata.due_date as string | undefined;
  const resolved = Boolean(node.metadata.resolved);
  const overdue = dueDate ? isOverdue(dueDate, resolved) : false;

  return (
    <div
      className={[
        "bg-[#1a1822] border rounded-lg p-3 cursor-pointer transition-all duration-150 hover:border-[#d4a04a40] hover:-translate-y-px hover:shadow-lg hover:shadow-black/20 active:translate-y-0 group",
        overdue ? "border-l-2 border-l-red-500 border-[#2e2a38]" : "border-l-2 border-l-[#e8a44a]/25 border-[#2e2a38]",
      ].join(" ")}
      onClick={() => onSelect(node.id)}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm leading-snug flex-1 min-w-0 text-[#ece9f1]">
          {label}
        </p>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity text-[#4ade80] hover:text-[#4ade80]"
          disabled={toggling}
          onClick={(e) => {
            e.stopPropagation();
            onToggle(node);
          }}
          title="Mark as resolved"
        >
          {toggling ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Check className="h-3.5 w-3.5" />
          )}
        </Button>
      </div>

      <div className="flex items-center gap-2 mt-2 flex-wrap">
        {priority && (
          <span
            className={[
              "text-[10px] px-1.5 py-0.5 rounded border font-medium",
              PRIORITY_COLORS[priority] ?? PRIORITY_COLORS.low,
            ].join(" ")}
          >
            {priority}
          </span>
        )}
        {dueDate && (
          <span
            className={[
              "text-[10px] flex items-center gap-0.5",
              overdue ? "text-red-400" : "text-[#6e6a78]",
            ].join(" ")}
          >
            <CalendarClock className="h-3 w-3" />
            {dueDate}
          </span>
        )}
        <span className="text-[10px] text-[#6e6a78] ml-auto">
          {relativeTime(node.created_at)}
        </span>
      </div>
    </div>
  );
}

// Compact row for resolved items
function ResolvedRow({ node, onToggle, onSelect, toggling }: ActionCardProps) {
  const label = getNodeLabel(node.metadata);

  return (
    <div
      className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-[#1a1822] cursor-pointer group transition-colors"
      onClick={() => onSelect(node.id)}
    >
      <Button
        variant="ghost"
        size="icon"
        className="h-5 w-5 flex-shrink-0 text-[#4ade80]/60 hover:text-[#ece9f1] opacity-0 group-hover:opacity-100 transition-opacity"
        disabled={toggling}
        onClick={(e) => {
          e.stopPropagation();
          onToggle(node);
        }}
        title="Mark as pending"
      >
        {toggling ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <RotateCcw className="h-3 w-3" />
        )}
      </Button>
      <span className="text-sm text-[#6e6a78] line-through truncate flex-1">
        {label}
      </span>
      <span className="text-[10px] text-[#6e6a78]/60 flex-shrink-0">
        {relativeTime(node.created_at)}
      </span>
    </div>
  );
}

export function Actions() {
  const { data, loading } = useQuery<Node[]>("nodes:action", () =>
    api.nodes.search({ type: "action", sort: "newest", limit: "50" }).then((r) => r.results)
  );
  const nodes = data ?? [];
  const { id: selectedId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);

  const handleToggle = async (node: Node) => {
    const wasResolved = Boolean(node.metadata.resolved);
    setTogglingId(node.id);
    // Optimistic update
    setQueryData("nodes:action", nodes.map((n) =>
      n.id === node.id ? { ...n, metadata: { ...n.metadata, resolved: !wasResolved } } : n
    ));
    try {
      await api.nodes.update(node.id, {
        metadata: { ...node.metadata, resolved: !wasResolved },
      });
    } catch {
      // Revert on failure
      setQueryData("nodes:action", nodes.map((n) =>
        n.id === node.id ? { ...n, metadata: { ...n.metadata, resolved: wasResolved } } : n
      ));
    } finally {
      setTogglingId(null);
    }
  };

  const handleSelect = (id: string) => {
    navigate(selectedId === id ? "/actions" : `/actions/${id}`);
  };

  const pending = nodes.filter((n) => !n.metadata.resolved);
  const resolved = nodes.filter((n) => Boolean(n.metadata.resolved));

  return (
    <div className="flex h-full overflow-hidden">
      {/* Main content */}
      <div className="flex flex-col flex-1 min-w-0 p-6 overflow-hidden">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-xl font-bold text-[#ece9f1] font-[family-name:var(--font-heading)] tracking-tight">Actions</h2>
          <span className="text-xs text-[#6e6a78]">
            <span className="text-[#e8a44a] font-medium font-[family-name:var(--font-mono)]">{pending.length}</span> pending
          </span>
        </div>

        {loading ? (
          <CardGridSkeleton count={4} cols="grid-cols-1" />
        ) : (
          <ScrollArea className="flex-1">
            <div className="space-y-6 pr-2">
              {/* Pending actions — full cards */}
              <div className="space-y-2 stagger-children">
                {pending.length === 0 ? (
                  <div className="flex flex-col items-center py-12 text-center animate-fadeIn">
                    <div className="w-10 h-10 rounded-full bg-[#4ade80]/10 flex items-center justify-center mb-3">
                      <Check className="h-5 w-5 text-[#4ade80]/70" />
                    </div>
                    <p className="text-[#9d99a8] text-sm font-medium">All caught up</p>
                  </div>
                ) : (
                  pending.map((node) => (
                    <ActionCard
                      key={node.id}
                      node={node}
                      onToggle={handleToggle}
                      onSelect={handleSelect}
                      toggling={togglingId === node.id}
                    />
                  ))
                )}
              </div>

              {/* Resolved — collapsible compact list */}
              {resolved.length > 0 && (
                <div>
                  <button
                    onClick={() => setShowResolved((v) => !v)}
                    className="flex items-center gap-2 text-xs text-[#6e6a78] hover:text-[#9d99a8] transition-colors mb-1 w-full"
                  >
                    <div className="h-px flex-1 bg-[#2e2a38]" />
                    <span className="flex items-center gap-1 flex-shrink-0">
                      <ChevronDown
                        className={[
                          "h-3 w-3 transition-transform",
                          showResolved ? "rotate-180" : "",
                        ].join(" ")}
                      />
                      {resolved.length} resolved
                    </span>
                    <div className="h-px flex-1 bg-[#2e2a38]" />
                  </button>

                  {showResolved && (
                    <div className="mt-1 space-y-0.5 stagger-children">
                      {resolved.map((node) => (
                        <ResolvedRow
                          key={node.id}
                          node={node}
                          onToggle={handleToggle}
                          onSelect={handleSelect}
                          toggling={togglingId === node.id}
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

      {/* Node detail panel */}
      {selectedId && (
        <div className="w-[28rem] border-l border-[#2e2a38] flex flex-col overflow-hidden flex-shrink-0 animate-[slideInRight_0.2s_ease-out]">
          <NodeDetail
            key={selectedId}
            nodeId={selectedId}
            onClose={() => navigate("/actions")}
            onDeleted={() => navigate("/actions")}
          />
        </div>
      )}
    </div>
  );
}
