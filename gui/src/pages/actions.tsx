import { useState, useEffect, useCallback } from "react";
import { api, type Node } from "@/lib/api";
import { getNodeLabel, relativeTime } from "@/lib/constants";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { NodeDetail } from "@/components/node-detail";
import { CardGridSkeleton } from "@/components/skeleton";
import { Check, RotateCcw, Loader2, CalendarClock } from "lucide-react";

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
        "bg-[#1a1822] border rounded-lg p-3 cursor-pointer transition-colors hover:border-[#d4a04a40] group",
        overdue ? "border-l-2 border-l-red-500 border-[#2e2a38]" : "border-[#2e2a38]",
      ].join(" ")}
      onClick={() => onSelect(node.id)}
    >
      <div className="flex items-start justify-between gap-2">
        <p
          className={[
            "text-sm leading-snug flex-1 min-w-0",
            resolved ? "line-through text-[#6e6a78]" : "text-[#ece9f1]",
          ].join(" ")}
        >
          {label}
        </p>
        <Button
          variant="ghost"
          size="icon"
          className={[
            "h-6 w-6 flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity",
            resolved
              ? "text-[#6e6a78] hover:text-[#ece9f1]"
              : "text-[#4ade80] hover:text-[#4ade80]",
          ].join(" ")}
          disabled={toggling}
          onClick={(e) => {
            e.stopPropagation();
            onToggle(node);
          }}
          title={resolved ? "Mark as pending" : "Mark as resolved"}
        >
          {toggling ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : resolved ? (
            <RotateCcw className="h-3.5 w-3.5" />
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

interface KanbanColumnProps {
  title: string;
  count: number;
  nodes: Node[];
  togglingId: string | null;
  onToggle: (node: Node) => void;
  onSelect: (id: string) => void;
  accent: string;
}

function KanbanColumn({
  title,
  count,
  nodes,
  togglingId,
  onToggle,
  onSelect,
  accent,
}: KanbanColumnProps) {
  return (
    <div className="flex flex-col flex-1 min-w-0 min-h-0">
      <div className="flex items-center gap-2 mb-3 px-1">
        <h3 className="text-sm font-semibold text-[#ece9f1] font-[family-name:var(--font-heading)]">{title}</h3>
        <span
          className="text-[11px] px-1.5 py-0.5 rounded-full font-medium"
          style={{ background: `${accent}22`, color: accent }}
        >
          {count}
        </span>
      </div>
      <ScrollArea className="flex-1">
        <div className="space-y-2 pr-2 stagger-children">
          {nodes.length === 0 ? (
            <p className="text-[#6e6a78] text-sm italic px-1">None</p>
          ) : (
            nodes.map((node) => (
              <ActionCard
                key={node.id}
                node={node}
                onToggle={onToggle}
                onSelect={onSelect}
                toggling={togglingId === node.id}
              />
            ))
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

export function Actions() {
  const [nodes, setNodes] = useState<Node[]>([]);
  const [loading, setLoading] = useState(true);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const fetchActions = useCallback(async () => {
    setLoading(true);
    try {
      const { results } = await api.nodes.search({
        type: "action",
        sort: "newest",
        limit: "50",
      });
      setNodes(results);
    } catch {
      // handled by api interceptor
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchActions();
  }, [fetchActions]);

  const handleToggle = async (node: Node) => {
    const currentResolved = Boolean(node.metadata.resolved);
    setTogglingId(node.id);
    try {
      await api.nodes.update(node.id, {
        metadata: { ...node.metadata, resolved: !currentResolved },
      });
      setNodes((prev) =>
        prev.map((n) =>
          n.id === node.id
            ? { ...n, metadata: { ...n.metadata, resolved: !currentResolved } }
            : n
        )
      );
    } catch {
      // handled by api interceptor
    } finally {
      setTogglingId(null);
    }
  };

  const handleSelect = (id: string) => {
    setSelectedId((prev) => (prev === id ? null : id));
  };

  const pending = nodes.filter((n) => !n.metadata.resolved);
  const resolved = nodes.filter((n) => Boolean(n.metadata.resolved));

  return (
    <div className="flex h-full overflow-hidden">
      {/* Kanban board */}
      <div className="flex flex-col flex-1 min-w-0 p-6 overflow-hidden">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-lg font-semibold text-[#ece9f1] font-[family-name:var(--font-heading)]">Actions</h2>
        </div>

        {loading ? (
          <CardGridSkeleton count={4} cols="grid-cols-1 sm:grid-cols-2" />
        ) : (
          <div className="flex gap-6 flex-1 min-h-0 overflow-hidden">
            <KanbanColumn
              title="Pending"
              count={pending.length}
              nodes={pending}
              togglingId={togglingId}
              onToggle={handleToggle}
              onSelect={handleSelect}
              accent="#e8a44a"
            />
            <div className="w-px bg-[#2e2a38] flex-shrink-0" />
            <KanbanColumn
              title="Resolved"
              count={resolved.length}
              nodes={resolved}
              togglingId={togglingId}
              onToggle={handleToggle}
              onSelect={handleSelect}
              accent="#4ade80"
            />
          </div>
        )}
      </div>

      {/* Node detail panel */}
      {selectedId && (
        <div className="w-80 border-l border-[#2e2a38] flex flex-col overflow-hidden flex-shrink-0">
          <NodeDetail
            nodeId={selectedId}
            onClose={() => setSelectedId(null)}
            onDeleted={() => {
              setSelectedId(null);
              fetchActions();
            }}
          />
        </div>
      )}
    </div>
  );
}
