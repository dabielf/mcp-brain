import { useState, useEffect, useCallback, useRef } from "react";
import { api, type Node } from "@/lib/api";
import { TYPE_COLORS, getNodeLabel, relativeTime, truncate } from "@/lib/constants";
import { TypeBadge } from "@/components/type-badge";
import { NodeListSkeleton } from "@/components/skeleton";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
// ScrollArea replaced with plain div for IntersectionObserver compat
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Search, ChevronDown, Tag, Trash2, X, Loader2 } from "lucide-react";

const NODE_TYPES = ["thought", "action", "person", "goal", "project", "resource"] as const;
const PAGE_SIZE = 20;

type SortOption = "newest" | "relevance" | "importance";

interface NodeListProps {
  selectedId: string | null;
  onSelect: (id: string) => void;
  initialTags?: string[];
}

export function NodeList({ selectedId, onSelect, initialTags }: NodeListProps) {
  const [nodes, setNodes] = useState<Node[]>([]);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [typeFilters, setTypeFilters] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<SortOption>("newest");
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkTagInput, setBulkTagInput] = useState("");
  const [showTagDialog, setShowTagDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [bulkLoading, setBulkLoading] = useState(false);
  const [tagFilter, setTagFilter] = useState<string[]>(initialTags ?? []);

  // Debounce: query updates immediately (for input display), debouncedQuery after 300ms
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 300);
    return () => clearTimeout(timer);
  }, [query]);

  const fetchNodes = useCallback(
    async (newOffset: number, append = false) => {
      setLoading(true);
      try {
        const params: Record<string, string> = {
          limit: String(PAGE_SIZE),
          offset: String(newOffset),
        };
        if (debouncedQuery.trim()) params.query = debouncedQuery.trim();
        if (typeFilters.size > 0) params.type = Array.from(typeFilters).join(",");
        if (tagFilter.length > 0) params.tags = tagFilter.join(",");

        if (sort === "newest") params.sort = "newest";
        else if (sort === "relevance" && debouncedQuery.trim()) params.sort = "relevance";
        else if (sort === "importance") params.sort = "importance";

        const { results } = await api.nodes.search(params);
        if (append) {
          setNodes((prev) => [...prev, ...results]);
        } else {
          setNodes(results);
        }
        setHasMore(results.length === PAGE_SIZE);
      } catch {
        // silently fail — API errors handled by interceptor
      } finally {
        setLoading(false);
      }
    },
    [debouncedQuery, typeFilters, sort, tagFilter]
  );

  // Reset and fetch when filters change
  useEffect(() => {
    setOffset(0);
    setSelectedIds(new Set());
    fetchNodes(0);
  }, [fetchNodes]);

  const toggleType = (type: string) => {
    setTypeFilters((prev) => {
      const next = new Set(prev);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  };

  const toggleSelect = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const scrollRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);
  const hasMoreRef = useRef(true);
  const offsetRef = useRef(0);

  // Keep refs in sync for the scroll handler
  useEffect(() => { loadingRef.current = loading; }, [loading]);
  useEffect(() => { hasMoreRef.current = hasMore; }, [hasMore]);
  useEffect(() => { offsetRef.current = offset; }, [offset]);

  // Infinite scroll via scroll listener
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const check = () => {
      if (loadingRef.current || !hasMoreRef.current) return;
      const { scrollTop, scrollHeight, clientHeight } = el;
      if (scrollHeight - scrollTop - clientHeight < 300) {
        loadingRef.current = true;
        const next = offsetRef.current + PAGE_SIZE;
        setOffset(next);
        fetchNodes(next, true);
      }
    };

    el.addEventListener("scroll", check, { passive: true });
    // Also check after render in case content doesn't fill the container
    check();
    return () => el.removeEventListener("scroll", check);
  }, [fetchNodes, hasMore, nodes.length]);

  const handleBulkTag = async () => {
    if (!bulkTagInput.trim()) return;
    setBulkLoading(true);
    try {
      const tags = bulkTagInput
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      await api.nodes.batch({ node_ids: Array.from(selectedIds), add_tags: tags });
      setSelectedIds(new Set());
      setBulkTagInput("");
      setShowTagDialog(false);
      fetchNodes(0);
    } catch {
      // handled by api interceptor
    } finally {
      setBulkLoading(false);
    }
  };

  const handleBulkDelete = async () => {
    setBulkLoading(true);
    try {
      for (const id of selectedIds) {
        await api.nodes.delete(id);
      }
      setSelectedIds(new Set());
      setShowDeleteDialog(false);
      fetchNodes(0);
    } catch {
      // handled by api interceptor
    } finally {
      setBulkLoading(false);
    }
  };

  const removeTagFilter = (tag: string) => {
    setTagFilter((prev) => prev.filter((t) => t !== tag));
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Search */}
      <div className="p-4 space-y-3 border-b border-[#2e2a38]">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#6e6a78]" />
          <Input
            placeholder="Search nodes..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-9 bg-[#100f14] border-[#2e2a38] text-[#ece9f1] placeholder:text-[#6e6a78]"
          />
        </div>

        {/* Type filter pills */}
        <div className="flex flex-wrap gap-1.5">
          {NODE_TYPES.map((type) => {
            const active = typeFilters.has(type);
            const color = TYPE_COLORS[type];
            return (
              <button
                key={type}
                onClick={() => toggleType(type)}
                className="text-[11px] px-2 py-0.5 rounded-full font-medium transition-colors"
                style={{
                  color: active ? "#100f14" : color,
                  backgroundColor: active ? color : `${color}18`,
                  borderWidth: 1,
                  borderColor: active ? color : `${color}40`,
                }}
              >
                {type}
              </button>
            );
          })}
        </div>

        {/* Tag filters (from URL) */}
        {tagFilter.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {tagFilter.map((tag) => (
              <span
                key={tag}
                className="text-[11px] px-2 py-0.5 rounded-full bg-[#2e2a38] text-[#9d99a8] flex items-center gap-1"
              >
                {tag}
                <X
                  className="h-3 w-3 cursor-pointer hover:text-white"
                  onClick={() => removeTagFilter(tag)}
                />
              </span>
            ))}
          </div>
        )}

        {/* Sort dropdown */}
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-[#6e6a78] uppercase tracking-wider font-[family-name:var(--font-mono)]">
            {nodes.length} result{nodes.length !== 1 ? "s" : ""}
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="text-[#9d99a8] h-7 text-xs gap-1">
                {sort === "newest" ? "Newest" : sort === "relevance" ? "Relevance" : "Importance"}
                <ChevronDown className="h-3 w-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="bg-[#1a1822] border-[#2e2a38]"
            >
              <DropdownMenuItem onClick={() => setSort("newest")} className="text-[#ece9f1] text-xs">
                Newest
              </DropdownMenuItem>
              {query.trim() && (
                <DropdownMenuItem
                  onClick={() => setSort("relevance")}
                  className="text-[#ece9f1] text-xs"
                >
                  Relevance
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onClick={() => setSort("importance")}
                className="text-[#ece9f1] text-xs"
              >
                Importance
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Bulk action bar */}
      {selectedIds.size > 0 && (
        <div className="flex items-center gap-2 px-4 py-2 bg-[#1a1822] border-b border-[#2e2a38]">
          <span className="text-xs text-[#9d99a8]">{selectedIds.size} selected</span>
          <div className="flex-1" />
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-[#9d99a8] gap-1"
            onClick={() => setShowTagDialog(true)}
          >
            <Tag className="h-3 w-3" /> Tag
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-red-400 gap-1 hover:text-red-300"
            onClick={() => setShowDeleteDialog(true)}
          >
            <Trash2 className="h-3 w-3" /> Delete
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-[#6e6a78]"
            onClick={() => setSelectedIds(new Set())}
          >
            <X className="h-3 w-3" />
          </Button>
        </div>
      )}

      {/* Node list */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto min-h-0">
        {loading && nodes.length === 0 ? (
          <NodeListSkeleton />
        ) : (
          <div className="divide-y divide-[#2e2a38]/50 stagger-children">
            {nodes.map((node) => (
              <div
                key={node.id}
                className={`flex items-start gap-3 px-4 py-3 cursor-pointer transition-colors hover:bg-[#231f2b] ${
                  selectedId === node.id ? "bg-[#231f2b] border-l-2 border-l-[#d4a04a]" : ""
                }`}
                onClick={() => onSelect(node.id)}
              >
                {/* Checkbox */}
                <div
                  className="mt-0.5 flex-shrink-0"
                  onClick={(e) => toggleSelect(node.id, e)}
                >
                  <div
                    className={`h-4 w-4 rounded border transition-colors flex items-center justify-center ${
                      selectedIds.has(node.id)
                        ? "bg-[#d4a04a] border-[#d4a04a]"
                        : "border-[#2e2a38] hover:border-[#d4a04a]"
                    }`}
                  >
                    {selectedIds.has(node.id) && (
                      <svg className="h-3 w-3 text-white" viewBox="0 0 12 12" fill="none">
                        <path d="M2 6l3 3 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    )}
                  </div>
                </div>

                {/* Content */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-[#ece9f1] truncate">
                      {truncate(getNodeLabel(node.metadata), 60)}
                    </span>
                    <TypeBadge type={node.type} />
                  </div>
                  {/* Tags */}
                  {node.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1">
                      {node.tags.slice(0, 4).map((tag) => (
                        <span
                          key={tag}
                          className="text-[10px] px-1.5 py-0 rounded bg-[#2e2a38]/50 text-[#6e6a78]"
                        >
                          {tag}
                        </span>
                      ))}
                      {node.tags.length > 4 && (
                        <span className="text-[10px] text-[#6e6a78]">+{node.tags.length - 4}</span>
                      )}
                    </div>
                  )}
                </div>

                {/* Right side: importance + time */}
                <div className="flex flex-col items-end gap-1 flex-shrink-0">
                  <span className="text-[10px] text-[#6e6a78]">{relativeTime(node.created_at)}</span>
                  {node.importance != null && (
                    <div className="w-12 h-1.5 rounded-full bg-[#2e2a38] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-[#d4a04a] to-[#e5b35a]"
                        style={{ width: `${Math.round(node.importance * 100)}%` }}
                      />
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Empty state */}
        {!loading && nodes.length === 0 && (
          <div className="flex flex-col items-center justify-center py-16 text-[#6e6a78]">
            <Search className="h-8 w-8 mb-3 opacity-50" />
            <p className="text-sm">No nodes found</p>
            <p className="text-xs mt-1">Try adjusting your search or filters</p>
          </div>
        )}

        {/* Loading indicator for infinite scroll */}
        {loading && nodes.length > 0 && (
          <div className="p-4 flex justify-center">
            <Loader2 className="h-4 w-4 animate-spin text-[#6e6a78]" />
          </div>
        )}
      </div>

      {/* Bulk Tag Dialog */}
      <Dialog open={showTagDialog} onOpenChange={setShowTagDialog}>
        <DialogContent className="bg-[#1a1822] border-[#2e2a38] text-[#ece9f1]">
          <DialogHeader>
            <DialogTitle>Add tags</DialogTitle>
            <DialogDescription className="text-[#6e6a78]">
              Add tags to {selectedIds.size} selected node{selectedIds.size !== 1 ? "s" : ""}. Separate multiple tags with commas.
            </DialogDescription>
          </DialogHeader>
          <Input
            placeholder="tag1, tag2, ..."
            value={bulkTagInput}
            onChange={(e) => setBulkTagInput(e.target.value)}
            className="bg-[#100f14] border-[#2e2a38]"
            onKeyDown={(e) => {
              if (e.key === "Enter") handleBulkTag();
            }}
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setShowTagDialog(false)} className="text-[#9d99a8]">
              Cancel
            </Button>
            <Button onClick={handleBulkTag} disabled={bulkLoading || !bulkTagInput.trim()}>
              {bulkLoading && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
              Add tags
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Delete Dialog */}
      <Dialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <DialogContent className="bg-[#1a1822] border-[#2e2a38] text-[#ece9f1]">
          <DialogHeader>
            <DialogTitle>Delete nodes</DialogTitle>
            <DialogDescription className="text-[#6e6a78]">
              Are you sure you want to delete {selectedIds.size} node{selectedIds.size !== 1 ? "s" : ""}? This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setShowDeleteDialog(false)} className="text-[#9d99a8]">
              Cancel
            </Button>
            <Button variant="destructive" onClick={handleBulkDelete} disabled={bulkLoading}>
              {bulkLoading && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
