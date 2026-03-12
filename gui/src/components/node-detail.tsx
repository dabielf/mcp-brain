import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { api, type NodeDetail as NodeDetailType, type Connection } from "@/lib/api";
import { TYPE_COLORS, getNodeLabel, relativeTime } from "@/lib/constants";
import { TypeBadge } from "@/components/type-badge";
import { DetailSkeleton } from "@/components/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { X, Trash2, Network, Loader2, Check, Plus, Pencil, ChevronDown, ArrowLeft } from "lucide-react";

const RELATED_LIMIT = 6;

interface NodeDetailProps {
  nodeId: string;
  onClose: () => void;
  onDeleted: () => void;
  onBack?: () => void;
  onNavigate?: (id: string) => void;
}

export function NodeDetail({ nodeId, onClose, onDeleted, onBack, onNavigate }: NodeDetailProps) {
  const navigate = useNavigate();
  const [node, setNode] = useState<NodeDetailType | null>(null);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [loadingNode, setLoadingNode] = useState(true);
  const [loadingConns, setLoadingConns] = useState(true);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editingField, setEditingField] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [addingTag, setAddingTag] = useState(false);
  const [newTag, setNewTag] = useState("");
  const [showAllConns, setShowAllConns] = useState(false);

  // Fetch node and connections independently — node shows instantly if cached
  useEffect(() => {
    setLoadingNode(true);
    setLoadingConns(true);
    setNode(null);
    setConnections([]);
    setShowAllConns(false);

    api.nodes.get(nodeId)
      .then((detail) => setNode(detail))
      .catch(() => {})
      .finally(() => setLoadingNode(false));

    api.graph.connections(nodeId)
      .then(({ connections: conns }) => setConnections(conns))
      .catch(() => {})
      .finally(() => setLoadingConns(false));
  }, [nodeId]);

  const handleFieldEdit = (key: string) => {
    if (!node) return;
    const value = node.metadata[key];
    setEditingField(key);
    setEditValue(typeof value === "string" ? value : JSON.stringify(value));
  };

  const saveField = async () => {
    if (!node || editingField === null) return;

    let parsedValue: unknown;
    try {
      parsedValue = JSON.parse(editValue);
    } catch {
      parsedValue = editValue;
    }

    const updatedMetadata = { ...node.metadata, [editingField]: parsedValue };
    try {
      await api.nodes.update(nodeId, { metadata: updatedMetadata });
      setNode({ ...node, metadata: updatedMetadata });
    } catch {
      // handled by api interceptor
    }
    setEditingField(null);
  };

  const handleFieldKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      saveField();
    } else if (e.key === "Escape") {
      setEditingField(null);
    }
  };

  const removeTag = async (tag: string) => {
    if (!node) return;
    const newTags = node.tags.filter((t) => t !== tag);
    try {
      await api.nodes.update(nodeId, { tags: newTags });
      setNode({ ...node, tags: newTags });
    } catch {
      // handled by api interceptor
    }
  };

  const addTag = async () => {
    if (!node || !newTag.trim()) return;
    const tagName = newTag.trim();
    if (node.tags.includes(tagName)) {
      setNewTag("");
      setAddingTag(false);
      return;
    }
    const updatedTags = [...node.tags, tagName];
    try {
      await api.nodes.update(nodeId, { tags: updatedTags });
      setNode({ ...node, tags: updatedTags });
      setNewTag("");
      setAddingTag(false);
    } catch {
      // handled by api interceptor
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await api.nodes.delete(nodeId);
      setShowDeleteDialog(false);
      onDeleted();
    } catch {
      // handled by api interceptor
    } finally {
      setDeleting(false);
    }
  };

  if (loadingNode) {
    return <DetailSkeleton />;
  }

  if (!node) {
    return (
      <div className="flex items-center justify-center h-full text-[#6e6a78] text-sm">
        Node not found
      </div>
    );
  }

  const metadataEntries = Object.entries(node.metadata).filter(
    ([key]) => !key.startsWith("_")
  );

  return (
    <div className="flex flex-col h-full animate-fadeIn min-w-0 overflow-hidden">
      {/* Header */}
      <div className="flex items-start justify-between p-4 border-b border-[#2e2a38]">
        <div className="flex items-start gap-2 min-w-0 flex-1">
          {onBack && (
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 text-[#6e6a78] hover:text-[#ece9f1] flex-shrink-0 mt-0.5"
              onClick={onBack}
              title="Back"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </Button>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 mb-1">
              <TypeBadge type={node.type} />
              <span className="text-[10px] text-[#6e6a78]">{relativeTime(node.created_at)}</span>
            </div>
            <h3 className="text-sm font-semibold text-[#ece9f1] truncate tracking-tight">
              {getNodeLabel(node.metadata)}
            </h3>
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-[#6e6a78] hover:text-[#ece9f1] flex-shrink-0"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>

      <ScrollArea className="flex-1 min-w-0">
        <div className="p-4 space-y-4 min-w-0">
          {/* Info bar */}
          <div className="flex items-center gap-4 text-[10px] text-[#6e6a78]">
            <span>Views: {node.access_count}</span>
            {node.last_accessed && <span>Last: {relativeTime(node.last_accessed)}</span>}
            {node.importance != null && (
              <span className="flex items-center gap-1">
                Importance:
                <span className="inline-block w-8 h-1.5 rounded-full bg-[#2e2a38] overflow-hidden">
                  <span
                    className="block h-full rounded-full bg-gradient-to-r from-[#d4a04a] to-[#e5b35a]"
                    style={{ width: `${Math.round(node.importance * 100)}%` }}
                  />
                </span>
                {Math.round(node.importance * 100)}%
              </span>
            )}
          </div>

          <Separator className="bg-[#2e2a38]" />

          {/* Metadata fields */}
          <div>
            <h4 className="text-[11px] text-[#6e6a78] uppercase tracking-[0.12em] font-semibold mb-2 font-[family-name:var(--font-mono)]">Metadata</h4>
            <div className="space-y-1.5">
              {metadataEntries.map(([key, value]) => {
                const strValue = typeof value === "string"
                  ? value
                  : typeof value === "boolean"
                    ? value ? "true" : "false"
                    : JSON.stringify(value);
                const isLong = strValue.length > 60;

                return (
                  <div key={key} className="group">
                    {editingField === key ? (
                      <div className="rounded px-1 py-0.5 -mx-1">
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-[11px] text-[#6e6a78]">{key}</span>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-5 w-5 text-[#4ade80]"
                            onClick={saveField}
                          >
                            <Check className="h-3 w-3" />
                          </Button>
                        </div>
                        <textarea
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                          onBlur={saveField}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") setEditingField(null);
                            // Enter saves only for short fields; Shift+Enter always inserts newline
                            if (e.key === "Enter" && !e.shiftKey && !isLong) {
                              e.preventDefault();
                              saveField();
                            }
                          }}
                          autoFocus
                          rows={isLong ? Math.min(Math.ceil(editValue.length / 50), 8) : 1}
                          className="w-full text-xs bg-[#100f14] border border-[#d4a04a] rounded-md px-2 py-1.5 text-[#ece9f1] resize-y focus:outline-none focus:ring-1 focus:ring-[#d4a04a]"
                        />
                      </div>
                    ) : (
                      <div
                        className="rounded px-1 py-0.5 -mx-1 cursor-pointer hover:bg-[#2e2a38]/50 transition-colors group/field"
                        onClick={() => handleFieldEdit(key)}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] text-[#6e6a78]">
                            {key}
                          </span>
                          <Pencil className="h-3 w-3 text-[#6e6a78] opacity-0 group-hover/field:opacity-100 transition-opacity flex-shrink-0" />
                        </div>
                        <p className="text-xs text-[#ece9f1] mt-0.5 whitespace-pre-wrap break-words" style={{ overflowWrap: "anywhere" }}>
                          {strValue}
                        </p>
                      </div>
                    )}
                  </div>
                );
              })}
              {metadataEntries.length === 0 && (
                <p className="text-xs text-[#6e6a78] italic">No metadata</p>
              )}
            </div>
          </div>

          <Separator className="bg-[#2e2a38]" />

          {/* Tags */}
          <div>
            <h4 className="text-[11px] text-[#6e6a78] uppercase tracking-[0.12em] font-semibold mb-2 font-[family-name:var(--font-mono)]">Tags</h4>
            <div className="flex flex-wrap gap-1.5">
              {node.tags.map((tag) => (
                <span
                  key={tag}
                  className="text-[11px] px-2 py-0.5 rounded-full bg-[#2e2a38] text-[#9d99a8] flex items-center gap-1 group"
                >
                  {tag}
                  <X
                    className="h-3 w-3 opacity-0 group-hover:opacity-100 cursor-pointer hover:text-white transition-opacity"
                    onClick={() => removeTag(tag)}
                  />
                </span>
              ))}
              {addingTag ? (
                <Input
                  value={newTag}
                  onChange={(e) => setNewTag(e.target.value)}
                  onBlur={() => {
                    if (newTag.trim()) addTag();
                    else setAddingTag(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") addTag();
                    else if (e.key === "Escape") {
                      setNewTag("");
                      setAddingTag(false);
                    }
                  }}
                  autoFocus
                  placeholder="tag name"
                  className="h-6 w-24 text-[11px] px-2 bg-[#100f14] border-[#d4a04a]"
                />
              ) : (
                <button
                  onClick={() => setAddingTag(true)}
                  className="text-[11px] px-2 py-0.5 rounded-full border border-dashed border-[#2e2a38] text-[#6e6a78] hover:border-[#d4a04a] hover:text-[#9d99a8] transition-colors flex items-center gap-0.5"
                >
                  <Plus className="h-3 w-3" />
                  add
                </button>
              )}
            </div>
          </div>

          <Separator className="bg-[#2e2a38]" />

          {/* Related connections */}
          <div>
            <h4 className="text-[11px] text-[#6e6a78] uppercase tracking-[0.12em] font-semibold mb-2 font-[family-name:var(--font-mono)] flex items-center gap-2">
              Related ({connections.length})
              {loadingConns && <Loader2 className="h-3 w-3 animate-spin text-[#6e6a78]" />}
            </h4>
            {connections.length > 0 ? (
              <div className="space-y-1">
                {(showAllConns ? connections : connections.slice(0, RELATED_LIMIT)).map((conn) => (
                  <div
                    key={conn.id}
                    className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-[#2e2a38]/50 cursor-pointer transition-colors"
                    onClick={() => onNavigate ? onNavigate(conn.id) : navigate(`/explorer?id=${conn.id}`)}
                  >
                    <TypeBadge type={conn.type} size="xs" />
                    <span className="text-xs text-[#ece9f1] truncate flex-1 min-w-0">
                      {conn.summary || conn.label || conn.id.slice(0, 8)}
                    </span>
                    <span
                      className="text-[10px] font-mono flex-shrink-0"
                      style={{
                        color: conn.score > 0.7
                          ? "#4ade80"
                          : conn.score > 0.4
                            ? "#e8a44a"
                            : "#6e6a78",
                      }}
                    >
                      {Math.round(conn.score * 100)}%
                    </span>
                  </div>
                ))}
                {connections.length > RELATED_LIMIT && !showAllConns && (
                  <button
                    onClick={() => setShowAllConns(true)}
                    className="flex items-center gap-1 text-[11px] text-[#6e6a78] hover:text-[#9d99a8] transition-colors px-2 py-1"
                  >
                    <ChevronDown className="h-3 w-3" />
                    {connections.length - RELATED_LIMIT} more
                  </button>
                )}
              </div>
            ) : loadingConns ? null : (
              <p className="text-xs text-[#6e6a78] italic">No related nodes found</p>
            )}
          </div>

          {/* Manual links */}
          {node.links.length > 0 && (
            <>
              <Separator className="bg-[#2e2a38]" />
              <div>
                <h4 className="text-[11px] text-[#6e6a78] uppercase tracking-[0.12em] font-semibold mb-2 font-[family-name:var(--font-mono)]">
                  Links ({node.links.length})
                </h4>
                <div className="space-y-1">
                  {node.links.map((link) => (
                    <div
                      key={link.node_id}
                      className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-[#2e2a38]/50 cursor-pointer text-xs text-[#ece9f1] transition-colors"
                      onClick={() => onNavigate ? onNavigate(link.node_id) : navigate(`/explorer?id=${link.node_id}`)}
                    >
                      {link.label && (
                        <span className="text-[10px] text-[#6e6a78]">{link.label}</span>
                      )}
                      <span className="truncate">{link.node_id.slice(0, 8)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </ScrollArea>

      {/* Footer actions */}
      <div className="flex items-center gap-2 p-3 border-t border-[#2e2a38]">
        <Button
          variant="ghost"
          size="sm"
          className="text-xs text-[#d4a04a] gap-1 flex-1 hover:text-[#e5b35a]"
          onClick={() => navigate(`/graph/${nodeId}`)}
        >
          <Network className="h-3 w-3" />
          Show in graph
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="text-xs text-red-400 gap-1 hover:text-red-300"
          onClick={() => setShowDeleteDialog(true)}
        >
          <Trash2 className="h-3 w-3" />
          Delete
        </Button>
      </div>

      {/* Delete confirmation */}
      <Dialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <DialogContent className="bg-[#1a1822] border-[#2e2a38] text-[#ece9f1]">
          <DialogHeader>
            <DialogTitle>Delete node</DialogTitle>
            <DialogDescription className="text-[#6e6a78]">
              Are you sure you want to delete &ldquo;{getNodeLabel(node.metadata)}&rdquo;? This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setShowDeleteDialog(false)} className="text-[#9d99a8]">
              Cancel
            </Button>
            <Button variant="destructive" onClick={handleDelete} disabled={deleting}>
              {deleting && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
