import { useParams, useNavigate } from "react-router-dom";
import { api, type Node } from "@/lib/api";
import { useQuery, setQueryData } from "@/lib/store";
import { getNodeLabel } from "@/lib/constants";
import { NodeDetail } from "@/components/node-detail";
import { CardGridSkeleton } from "@/components/skeleton";

const PERSON_COLOR = "#5ac8e8";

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
      className="w-full text-left bg-[#1a1822] border border-[#2e2a38] rounded-xl p-4 hover:border-[#5ac8e830] hover:bg-[#231f2b] hover:-translate-y-px hover:shadow-lg hover:shadow-black/20 active:translate-y-0 transition-all duration-150 focus:outline-none focus:ring-2 focus:ring-[#5ac8e8]/40"
    >
      <div className="flex items-center gap-3 mb-2">
        {/* Avatar circle */}
        <div
          className="flex-shrink-0 w-10 h-10 rounded-full flex items-center justify-center text-lg font-bold text-[#100f14]"
          style={{ backgroundColor: PERSON_COLOR }}
        >
          {initial}
        </div>

        {/* Name + badge */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-medium text-[#ece9f1] truncate">{name}</span>
            {isUser && (
              <span className="flex-shrink-0 text-[10px] px-1.5 py-0.5 rounded-full bg-[#5ac8e8]/20 text-[#5ac8e8] font-medium leading-none">
                you
              </span>
            )}
          </div>
          {role && (
            <p className="text-[11px] text-[#6e6a78] truncate mt-0.5">{role}</p>
          )}
        </div>
      </div>

      {/* Tags */}
      {node.tags.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-1">
          {node.tags.slice(0, 4).map((tag) => (
            <span
              key={tag}
              className="text-[10px] px-1.5 py-0.5 rounded-full bg-[#2e2a38] text-[#9d99a8]"
            >
              {tag}
            </span>
          ))}
          {node.tags.length > 4 && (
            <span className="text-[10px] text-[#6e6a78]">+{node.tags.length - 4}</span>
          )}
        </div>
      )}
    </button>
  );
}

export function People() {
  const { data, loading } = useQuery<Node[]>("nodes:person", () =>
    api.nodes.search({ type: "person", sort: "newest", limit: "50" }).then((r) => r.results)
  );
  const nodes = data ?? [];
  const { id: selectedId } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const handleDeleted = () => {
    if (selectedId) setQueryData("nodes:person", nodes.filter((n) => n.id !== selectedId));
    navigate("/people");
  };

  return (
    <div className="flex h-full">
      {/* Main content */}
      <div className="flex-1 min-w-0 p-6 overflow-y-auto">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h2 className="text-xl font-bold text-[#ece9f1] font-[family-name:var(--font-heading)] tracking-tight">People</h2>
            {!loading && (
              <p className="text-[#6e6a78] text-sm mt-0.5">
                <span className="text-[#5ac8e8] font-medium font-[family-name:var(--font-mono)]">{nodes.length}</span> {nodes.length === 1 ? "person" : "people"}
              </p>
            )}
          </div>
        </div>

        {loading ? (
          <CardGridSkeleton count={6} cols="grid-cols-2 xl:grid-cols-3" />
        ) : nodes.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <p className="text-[#6e6a78] text-sm">No people saved yet.</p>
            <p className="text-[#6e6a78] text-xs mt-1">
              Ask your AI to remember someone and they&apos;ll appear here.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 xl:grid-cols-3 gap-3 stagger-children">
            {nodes.map((node) => (
              <PersonCard
                key={node.id}
                node={node}
                onClick={() => navigate(`/people/${node.id}`)}
              />
            ))}
          </div>
        )}
      </div>

      {/* Detail panel */}
      {selectedId && (
        <div className="w-[28rem] flex-shrink-0 border-l border-[#2e2a38] flex flex-col overflow-hidden animate-[slideInRight_0.2s_ease-out]">
          <NodeDetail
            key={selectedId}
            nodeId={selectedId}
            onClose={() => navigate("/people")}
            onDeleted={handleDeleted}
          />
        </div>
      )}
    </div>
  );
}
