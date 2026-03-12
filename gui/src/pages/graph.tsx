import { useState, useCallback, useEffect } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { api, type Node } from "@/lib/api";
import { getNodeLabel } from "@/lib/constants";
import { TypeBadge } from "@/components/type-badge";
import { BrainGraph } from "@/components/brain-graph";
import { NodeDetail } from "@/components/node-detail";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Search, Loader2, ArrowLeft } from "lucide-react";

export function GraphView() {
  const { nodeId } = useParams<{ nodeId?: string }>();
  const navigate = useNavigate();
  const [depth, setDepth] = useState(2);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [history, setHistory] = useState<string[]>([]);

  // Auto-load: pick the most important node when no nodeId in URL
  const [autoLoading, setAutoLoading] = useState(!nodeId);
  useEffect(() => {
    if (nodeId) return;
    let cancelled = false;
    api.nodes.search({ sort: "newest", limit: "1" }).then(({ results }) => {
      if (cancelled || results.length === 0) {
        setAutoLoading(false);
        return;
      }
      navigate(`/graph/${results[0].id}`, { replace: true });
    }).catch(() => setAutoLoading(false));
    return () => { cancelled = true; };
  }, [nodeId, navigate]);

  // Click = select (open detail panel)
  const handleNodeClick = useCallback((id: string) => {
    setDetailId(id);
  }, []);

  // Double-click = refocus graph on that node
  const handleNodeDoubleClick = useCallback((id: string) => {
    if (id === nodeId) return;
    if (nodeId) setHistory((h) => [...h, nodeId]);
    navigate(`/graph/${id}`);
    setDetailId(null);
  }, [nodeId, navigate]);

  const handleBack = useCallback(() => {
    setHistory((prev) => {
      const next = [...prev];
      const backId = next.pop();
      if (backId) {
        navigate(`/graph/${backId}`);
        setDetailId(null);
      }
      return next;
    });
  }, [navigate]);

  const handleDetailClose = useCallback(() => {
    setDetailId(null);
  }, []);

  const handleDetailDeleted = useCallback(() => {
    setDetailId(null);
    if (detailId === nodeId) navigate("/graph");
  }, [detailId, nodeId, navigate]);

  // Auto-loading state
  if (autoLoading && !nodeId) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 className="h-5 w-5 animate-spin text-[#6e6a78]" />
        <span className="ml-2 text-sm text-[#6e6a78]">Loading graph...</span>
      </div>
    );
  }

  // Fallback: search prompt if auto-load found nothing
  if (!nodeId) {
    return <SearchPrompt onSelect={(id) => navigate(`/graph/${id}`, { replace: true })} />;
  }

  return (
    <div className="flex h-full">
      <div className="flex-1 flex flex-col min-w-0">
        {/* Toolbar */}
        <div className="flex items-center gap-3 px-4 py-2 border-b border-[#2e2a38] bg-[#1a1822]">
          {history.length > 0 && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-[#6e6a78] hover:text-[#ece9f1]"
              onClick={handleBack}
              title="Back"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </Button>
          )}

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
            className="text-xs text-[#9d99a8] hover:text-[#ece9f1] gap-1.5"
            onClick={() => { setHistory([]); navigate("/graph"); }}
          >
            <Search className="h-3 w-3" />
            Search
          </Button>
        </div>

        {/* Graph */}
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
            <div className="absolute bottom-3 left-3 text-[10px] text-[#6e6a78] bg-[#1a1822]/80 px-2 py-1 rounded">
              Click to inspect · Double-click to refocus
            </div>
          </div>
        </div>
      </div>

      {/* Detail panel */}
      {detailId && (
        <div className="w-[28rem] flex-shrink-0 border-l border-[#2e2a38] flex flex-col animate-[slideInRight_0.2s_ease-out]">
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

  return (
    <div className="flex flex-col items-center justify-center h-full px-4">
      <div className="w-full max-w-md space-y-4">
        <div className="text-center space-y-2">
          <h2 className="text-xl font-bold text-[#ece9f1] font-[family-name:var(--font-heading)] tracking-tight">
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
            onKeyDown={(e) => { if (e.key === "Enter") doSearch(); }}
            placeholder="Search nodes..."
            autoFocus
            className="bg-[#1a1822] border-[#2e2a38] text-[#ece9f1] placeholder:text-[#6e6a78] focus:border-[#d4a04a]"
          />
          <Button
            onClick={doSearch}
            disabled={loading || !query.trim()}
            className="bg-[#1a1822] hover:bg-[#231f2b] border border-[#2e2a38] text-[#ece9f1]"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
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
