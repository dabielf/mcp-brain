import { useState, useEffect } from "react";
import { api, type Node } from "@/lib/api";
import { TYPE_COLORS, getNodeLabel } from "@/lib/constants";
import { NodeDetail } from "@/components/node-detail";
import { Loader2 } from "lucide-react";

const PERSON_COLOR = TYPE_COLORS.person; // "#4ac0e8"

function getInitial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || "?";
}

function getRole(metadata: Record<string, unknown>): string | null {
  const role = metadata.role ?? metadata.summary ?? metadata.description ?? metadata.title;
  if (typeof role === "string" && role.trim()) return role.trim();
  return null;
}

interface PersonCardProps {
  node: Node;
  onClick: () => void;
}

function PersonCard({ node, onClick }: PersonCardProps) {
  const name = getNodeLabel(node.metadata);
  const role = getRole(node.metadata);
  const isUser = node.metadata.is_user === true;
  const initial = getInitial(name);

  return (
    <button
      onClick={onClick}
      className="w-full text-left bg-[#1a1a2e] border border-[#2a2a4a] rounded-xl p-4 hover:border-[#4a4a8a] hover:bg-[#1e1e36] transition-colors focus:outline-none focus:ring-2 focus:ring-[#4ac0e8]/40"
    >
      <div className="flex items-center gap-3 mb-2">
        {/* Avatar circle */}
        <div
          className="flex-shrink-0 w-10 h-10 rounded-full flex items-center justify-center text-lg font-bold text-[#0f0f1a]"
          style={{ backgroundColor: PERSON_COLOR }}
        >
          {initial}
        </div>

        {/* Name + badge */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-medium text-[#e0e0e0] truncate">{name}</span>
            {isUser && (
              <span className="flex-shrink-0 text-[10px] px-1.5 py-0.5 rounded-full bg-[#4ac0e8]/20 text-[#4ac0e8] font-medium leading-none">
                you
              </span>
            )}
          </div>
          {role && (
            <p className="text-[11px] text-[#6b6b8a] truncate mt-0.5">{role}</p>
          )}
        </div>
      </div>

      {/* Tags */}
      {node.tags.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-1">
          {node.tags.slice(0, 4).map((tag) => (
            <span
              key={tag}
              className="text-[10px] px-1.5 py-0.5 rounded-full bg-[#2a2a4a] text-[#9b9bbb]"
            >
              {tag}
            </span>
          ))}
          {node.tags.length > 4 && (
            <span className="text-[10px] text-[#6b6b8a]">+{node.tags.length - 4}</span>
          )}
        </div>
      )}
    </button>
  );
}

export function People() {
  const [nodes, setNodes] = useState<Node[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      setLoading(true);
      try {
        const { results } = await api.nodes.search({
          type: "person",
          sort: "newest",
          limit: "50",
        });
        setNodes(results);
      } catch {
        // handled by api interceptor
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  const handleDeleted = () => {
    setSelectedId(null);
    setNodes((prev) => prev.filter((n) => n.id !== selectedId));
  };

  return (
    <div className="flex h-full">
      {/* Main content */}
      <div className="flex-1 min-w-0 p-6 overflow-y-auto">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h2 className="text-lg font-semibold text-white">People</h2>
            {!loading && (
              <p className="text-[#6b6b8a] text-sm mt-0.5">
                {nodes.length} {nodes.length === 1 ? "person" : "people"}
              </p>
            )}
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="h-6 w-6 animate-spin text-[#6b6b8a]" />
          </div>
        ) : nodes.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <p className="text-[#6b6b8a] text-sm">No people saved yet.</p>
            <p className="text-[#4a4a7a] text-xs mt-1">
              Ask your AI to remember someone and they&apos;ll appear here.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 xl:grid-cols-3 gap-3">
            {nodes.map((node) => (
              <PersonCard
                key={node.id}
                node={node}
                onClick={() => setSelectedId(node.id)}
              />
            ))}
          </div>
        )}
      </div>

      {/* Detail panel */}
      {selectedId && (
        <div className="w-80 flex-shrink-0 border-l border-[#2a2a4a] overflow-y-auto">
          <NodeDetail
            nodeId={selectedId}
            onClose={() => setSelectedId(null)}
            onDeleted={handleDeleted}
          />
        </div>
      )}
    </div>
  );
}
