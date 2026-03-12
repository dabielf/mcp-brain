import { useState, useEffect } from "react";
import { api, type Node } from "@/lib/api";
import { getNodeLabel } from "@/lib/constants";
import { NodeDetail } from "@/components/node-detail";
import { CardGridSkeleton } from "@/components/skeleton";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Link2, HardDrive, ExternalLink } from "lucide-react";

interface ResourceCardProps {
  node: Node;
  onClick: () => void;
}

function ResourceCard({ node, onClick }: ResourceCardProps) {
  const label = getNodeLabel(node.metadata);
  const url =
    typeof node.metadata.url === "string" ? node.metadata.url : null;
  const description =
    typeof node.metadata.description === "string"
      ? node.metadata.description
      : typeof node.metadata.summary === "string"
        ? node.metadata.summary
        : null;

  return (
    <button
      onClick={onClick}
      className="w-full text-left bg-[#1a1822] border border-[#2e2a38] rounded-xl p-4 hover:border-[#d4a04a40] hover:bg-[#231f2b] transition-colors focus:outline-none focus:ring-2 focus:ring-[#d4a04a]/40"
    >
      {/* Title row */}
      <div className="flex items-start justify-between gap-2 mb-1">
        <span className="text-sm font-medium text-[#ece9f1] leading-snug line-clamp-2 flex-1">
          {label}
        </span>
        {url && (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="flex-shrink-0 text-[#d4a04a] hover:text-[#e5b35a] transition-colors"
            onClick={(e) => e.stopPropagation()}
            title={url}
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
      </div>

      {/* URL display */}
      {url && (
        <p className="text-[11px] text-[#6e6a78] truncate mb-2">{url}</p>
      )}

      {/* Description */}
      {description && (
        <p className="text-[11px] text-[#9d99a8] line-clamp-2 mb-2">
          {description}
        </p>
      )}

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
            <span className="text-[10px] text-[#6e6a78]">
              +{node.tags.length - 4}
            </span>
          )}
        </div>
      )}
    </button>
  );
}

export function Resources() {
  const [nodes, setNodes] = useState<Node[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      setLoading(true);
      try {
        const { results } = await api.nodes.search({
          type: "resource",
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
            <h2 className="text-lg font-semibold text-[#ece9f1] font-[family-name:var(--font-heading)]">Resources</h2>
            {!loading && (
              <p className="text-[#6e6a78] text-sm mt-0.5">
                {nodes.length} {nodes.length === 1 ? "resource" : "resources"}
              </p>
            )}
          </div>
        </div>

        <Tabs defaultValue="links">
          <TabsList className="bg-[#1a1822] border border-[#2e2a38] mb-6">
            <TabsTrigger
              value="links"
              className="data-[state=active]:bg-[#231f2b] data-[state=active]:text-[#ece9f1] text-[#6e6a78] gap-1.5"
            >
              <Link2 className="h-3.5 w-3.5" />
              Links
            </TabsTrigger>
            <TabsTrigger
              value="files"
              className="data-[state=active]:bg-[#231f2b] data-[state=active]:text-[#ece9f1] text-[#6e6a78] gap-1.5"
            >
              <HardDrive className="h-3.5 w-3.5" />
              Files
            </TabsTrigger>
          </TabsList>

          <TabsContent value="links">
            {loading ? (
              <CardGridSkeleton count={6} cols="grid-cols-1 lg:grid-cols-2 xl:grid-cols-3" />
            ) : nodes.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-center">
                <p className="text-[#6e6a78] text-sm">No resources saved yet.</p>
                <p className="text-[#6e6a78] text-xs mt-1">
                  Ask your AI to save a link or resource and it&apos;ll appear here.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-3 stagger-children">
                {nodes.map((node) => (
                  <ResourceCard
                    key={node.id}
                    node={node}
                    onClick={() => setSelectedId(node.id)}
                  />
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="files">
            <div className="flex flex-col items-center justify-center py-20 text-center border border-dashed border-[#2e2a38] rounded-xl">
              <HardDrive className="h-10 w-10 text-[#2e2a38] mb-3" />
              <p className="text-[#6e6a78] text-sm font-medium">Coming soon — AutoRAG integration</p>
              <p className="text-[#6e6a78] text-xs mt-1 max-w-xs">
                File uploads and document search will be available once AutoRAG support is added.
              </p>
            </div>
          </TabsContent>
        </Tabs>
      </div>

      {/* Detail panel */}
      {selectedId && (
        <div className="w-80 flex-shrink-0 border-l border-[#2e2a38] overflow-y-auto">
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
