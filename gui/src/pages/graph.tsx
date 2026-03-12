import { useState, useCallback } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { api, type Node } from "@/lib/api";
import { getNodeLabel } from "@/lib/constants";
import { TypeBadge } from "@/components/type-badge";
import { BrainGraph } from "@/components/brain-graph";
import { NodeDetail } from "@/components/node-detail";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Search, Loader2 } from "lucide-react";

export function GraphView() {
  const { nodeId } = useParams<{ nodeId?: string }>();
  const navigate = useNavigate();
  const [depth, setDepth] = useState(2);
  const [detailId, setDetailId] = useState<string | null>(null);

  const handleNodeClick = useCallback(
    (id: string) => {
      navigate(`/graph/${id}`);
    },
    [navigate]
  );

  const handleNodeDoubleClick = useCallback((id: string) => {
    setDetailId(id);
  }, []);

  const handleDetailClose = useCallback(() => {
    setDetailId(null);
  }, []);

  const handleDetailDeleted = useCallback(() => {
    setDetailId(null);
    // Navigate to graph root if the deleted node was the focused one
    if (detailId === nodeId) {
      navigate("/graph");
    }
  }, [detailId, nodeId, navigate]);

  if (!nodeId) {
    return <SearchPrompt onSelect={(id) => navigate(`/graph/${id}`)} />;
  }

  return (
    <div className="flex h-full">
      <div className="flex-1 flex flex-col min-w-0">
        {/* Toolbar */}
        <div className="flex items-center gap-3 px-4 py-2 border-b border-[#2e2a38] bg-[#1a1822]">
          <h2 className="text-sm font-semibold text-[#ece9f1] mr-2 font-[family-name:var(--font-heading)]">
            Graph
          </h2>

          {/* Depth controls */}
          <div className="flex items-center gap-1">
            <span className="text-[11px] text-[#6e6a78] mr-1">Depth</span>
            {[1, 2, 3].map((d) => (
              <Button
                key={d}
                variant="ghost"
                size="sm"
                className={`h-6 w-6 p-0 text-xs ${
                  depth === d
                    ? "bg-[#231f2b] text-white"
                    : "text-[#6e6a78] hover:text-white hover:bg-[#231f2b]/50"
                }`}
                onClick={() => setDepth(d)}
              >
                {d}
              </Button>
            ))}
          </div>

          <div className="flex-1" />

          <Button
            variant="ghost"
            size="sm"
            className="text-xs text-[#9d99a8] hover:text-[#ece9f1]"
            onClick={() => navigate("/graph")}
          >
            New search
          </Button>
        </div>

        {/* Graph container — explicit height for React Flow */}
        <div className="flex-1 relative">
          <div className="absolute inset-0">
            <BrainGraph
              key={`${nodeId}-${depth}`}
              nodeId={nodeId}
              depth={depth}
              limit={50}
              onNodeClick={handleNodeClick}
              onNodeDoubleClick={handleNodeDoubleClick}
            />
            {/* Double-click hint */}
            <div className="absolute bottom-3 left-3 text-[10px] text-[#6e6a78] bg-[#1a1822]/80 px-2 py-1 rounded">
              Click to refocus, use controls to zoom/pan
            </div>
          </div>
        </div>
      </div>

      {/* Detail panel */}
      {detailId && (
        <div className="w-96 flex-shrink-0 border-l border-[#2e2a38] flex flex-col">
          <NodeDetail
            key={detailId}
            nodeId={detailId}
            onClose={handleDetailClose}
            onDeleted={handleDetailDeleted}
          />
        </div>
      )}
    </div>
  );
}

function SearchPrompt({ onSelect }: { onSelect: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Node[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);

  const doSearch = useCallback(async () => {
    if (!query.trim()) return;
    setLoading(true);
    setSearched(true);
    try {
      const { results: nodes } = await api.nodes.search({ query: query.trim() });
      setResults(nodes);
    } catch {
      // handled by api interceptor
    } finally {
      setLoading(false);
    }
  }, [query]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") doSearch();
    },
    [doSearch]
  );

  return (
    <div className="flex flex-col items-center justify-center h-full px-4">
      <div className="w-full max-w-md space-y-4">
        <div className="text-center space-y-2">
          <h2 className="text-lg font-semibold text-[#ece9f1] font-[family-name:var(--font-heading)]">
            Graph Explorer
          </h2>
          <p className="text-sm text-[#6e6a78]">
            Search for a node to explore its connections
          </p>
        </div>

        <div className="flex gap-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Search nodes..."
            autoFocus
            className="bg-[#1a1822] border-[#2e2a38] text-[#ece9f1] placeholder:text-[#6e6a78] focus:border-[#d4a04a]"
          />
          <Button
            onClick={doSearch}
            disabled={loading || !query.trim()}
            className="bg-[#1a1822] hover:bg-[#231f2b] border border-[#2e2a38] text-[#ece9f1]"
          >
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Search className="h-4 w-4" />
            )}
          </Button>
        </div>

        {results.length > 0 && (
          <div className="space-y-1 max-h-80 overflow-y-auto rounded-md border border-[#2e2a38] bg-[#1a1822] p-1">
            {results.map((node) => (
              <button
                key={node.id}
                onClick={() => onSelect(node.id)}
                className="w-full flex items-center gap-2 px-3 py-2 rounded hover:bg-[#231f2b] transition-colors text-left"
              >
                <TypeBadge type={node.type} />
                <span className="text-sm text-[#ece9f1] truncate flex-1">
                  {getNodeLabel(node.metadata)}
                </span>
                {node.importance != null && (
                  <span className="text-[10px] text-[#6e6a78] font-[family-name:var(--font-mono)] flex-shrink-0">
                    {Math.round(node.importance * 100)}%
                  </span>
                )}
              </button>
            ))}
          </div>
        )}

        {searched && !loading && results.length === 0 && (
          <p className="text-center text-sm text-[#6e6a78]">No results found</p>
        )}
      </div>
    </div>
  );
}
