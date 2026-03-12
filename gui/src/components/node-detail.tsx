import { useState, useEffect, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { api, type NodeDetail as NodeDetailType, type Connection } from "@/lib/api";
import { TYPE_COLORS, getNodeLabel, relativeTime } from "@/lib/constants";
import { TypeBadge } from "@/components/type-badge";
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
import { X, Trash2, Network, Loader2, Check, Plus } from "lucide-react";

interface NodeDetailProps {
  nodeId: string;
  onClose: () => void;
  onDeleted: () => void;
}

export function NodeDetail({ nodeId, onClose, onDeleted }: NodeDetailProps) {
  const navigate = useNavigate();
  const [node, setNode] = useState<NodeDetailType | null>(null);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [loading, setLoading] = useState(true);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [editingField, setEditingField] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [addingTag, setAddingTag] = useState(false);
  const [newTag, setNewTag] = useState("");

  const fetchNode = useCallback(async () => {
    setLoading(true);
    try {
      const [detail, { connections: conns }] = await Promise.all([
        api.nodes.get(nodeId),
        api.graph.connections(nodeId),
      ]);
      setNode(detail);
      setConnections(conns);
    } catch {
      // handled by api interceptor
    } finally {
      setLoading(false);
    }
  }, [nodeId]);

  useEffect(() => {
    fetchNode();
  }, [fetchNode]);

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

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 className="h-5 w-5 animate-spin text-[#6b6b8a]" />
      </div>
    );
  }

  if (!node) {
    return (
      <div className="flex items-center justify-center h-full text-[#6b6b8a] text-sm">
        Node not found
      </div>
    );
  }

  const metadataEntries = Object.entries(node.metadata).filter(
    ([key]) => !key.startsWith("_")
  );

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-start justify-between p-4 border-b border-[#2a2a4a]">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 mb-1">
            <TypeBadge type={node.type} />
            <span className="text-[10px] text-[#6b6b8a]">{relativeTime(node.created_at)}</span>
          </div>
          <h3 className="text-sm font-medium text-white truncate">
            {getNodeLabel(node.metadata)}
          </h3>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-[#6b6b8a] hover:text-white flex-shrink-0"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>

      <ScrollArea className="flex-1">
        <div className="p-4 space-y-4">
          {/* Info bar */}
          <div className="flex items-center gap-4 text-[10px] text-[#6b6b8a]">
            <span>Views: {node.access_count}</span>
            {node.last_accessed && <span>Last: {relativeTime(node.last_accessed)}</span>}
            {node.importance != null && (
              <span className="flex items-center gap-1">
                Importance:
                <span className="inline-block w-8 h-1.5 rounded-full bg-[#2a2a4a] overflow-hidden">
                  <span
                    className="block h-full rounded-full bg-[#5ae85a]"
                    style={{ width: `${Math.round(node.importance * 100)}%` }}
                  />
                </span>
                {Math.round(node.importance * 100)}%
              </span>
            )}
          </div>

          <Separator className="bg-[#2a2a4a]" />

          {/* Metadata fields */}
          <div>
            <h4 className="text-[11px] text-[#6b6b8a] uppercase tracking-wider mb-2">Metadata</h4>
            <div className="space-y-1.5">
              {metadataEntries.map(([key, value]) => (
                <div key={key} className="group">
                  {editingField === key ? (
                    <div className="flex items-center gap-1">
                      <span className="text-[11px] text-[#6b6b8a] w-20 flex-shrink-0">{key}</span>
                      <Input
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        onBlur={saveField}
                        onKeyDown={handleFieldKeyDown}
                        autoFocus
                        className="h-7 text-xs bg-[#0f0f1a] border-[#4a4a8a] flex-1"
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 text-[#5ae85a]"
                        onClick={saveField}
                      >
                        <Check className="h-3 w-3" />
                      </Button>
                    </div>
                  ) : (
                    <div
                      className="flex items-start gap-2 rounded px-1 py-0.5 -mx-1 cursor-pointer hover:bg-[#2a2a4a]/50 transition-colors"
                      onClick={() => handleFieldEdit(key)}
                    >
                      <span className="text-[11px] text-[#6b6b8a] w-20 flex-shrink-0 pt-px">
                        {key}
                      </span>
                      <span className="text-xs text-[#e0e0e0] break-all">
                        {typeof value === "string"
                          ? value
                          : typeof value === "boolean"
                            ? value ? "true" : "false"
                            : JSON.stringify(value)}
                      </span>
                    </div>
                  )}
                </div>
              ))}
              {metadataEntries.length === 0 && (
                <p className="text-xs text-[#6b6b8a] italic">No metadata</p>
              )}
            </div>
          </div>

          <Separator className="bg-[#2a2a4a]" />

          {/* Tags */}
          <div>
            <h4 className="text-[11px] text-[#6b6b8a] uppercase tracking-wider mb-2">Tags</h4>
            <div className="flex flex-wrap gap-1.5">
              {node.tags.map((tag) => (
                <span
                  key={tag}
                  className="text-[11px] px-2 py-0.5 rounded-full bg-[#2a2a4a] text-[#9b9bbb] flex items-center gap-1 group"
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
                  className="h-6 w-24 text-[11px] px-2 bg-[#0f0f1a] border-[#4a4a8a]"
                />
              ) : (
                <button
                  onClick={() => setAddingTag(true)}
                  className="text-[11px] px-2 py-0.5 rounded-full border border-dashed border-[#2a2a4a] text-[#6b6b8a] hover:border-[#4a4a8a] hover:text-[#9b9bbb] transition-colors flex items-center gap-0.5"
                >
                  <Plus className="h-3 w-3" />
                  add
                </button>
              )}
            </div>
          </div>

          <Separator className="bg-[#2a2a4a]" />

          {/* Related connections */}
          <div>
            <h4 className="text-[11px] text-[#6b6b8a] uppercase tracking-wider mb-2">
              Related ({connections.length})
            </h4>
            {connections.length > 0 ? (
              <div className="space-y-1">
                {connections.map((conn) => (
                  <div
                    key={conn.id}
                    className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-[#2a2a4a]/50 cursor-default transition-colors"
                  >
                    <TypeBadge type={conn.type} />
                    <span className="text-xs text-[#e0e0e0] truncate flex-1">
                      {conn.summary || conn.label || conn.id.slice(0, 8)}
                    </span>
                    <span
                      className="text-[10px] font-mono flex-shrink-0"
                      style={{
                        color: conn.score > 0.7
                          ? "#5ae85a"
                          : conn.score > 0.4
                            ? "#e8a44a"
                            : "#6b6b8a",
                      }}
                    >
                      {Math.round(conn.score * 100)}%
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[#6b6b8a] italic">No related nodes found</p>
            )}
          </div>

          {/* Manual links */}
          {node.links.length > 0 && (
            <>
              <Separator className="bg-[#2a2a4a]" />
              <div>
                <h4 className="text-[11px] text-[#6b6b8a] uppercase tracking-wider mb-2">
                  Links ({node.links.length})
                </h4>
                <div className="space-y-1">
                  {node.links.map((link) => (
                    <div
                      key={link.node_id}
                      className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-[#2a2a4a]/50 cursor-default text-xs text-[#e0e0e0]"
                    >
                      {link.label && (
                        <span className="text-[10px] text-[#6b6b8a]">{link.label}</span>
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
      <div className="flex items-center gap-2 p-3 border-t border-[#2a2a4a]">
        <Button
          variant="ghost"
          size="sm"
          className="text-xs text-[#9b9bbb] gap-1 flex-1"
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
        <DialogContent className="bg-[#1a1a2e] border-[#2a2a4a] text-[#e0e0e0]">
          <DialogHeader>
            <DialogTitle>Delete node</DialogTitle>
            <DialogDescription className="text-[#6b6b8a]">
              Are you sure you want to delete &ldquo;{getNodeLabel(node.metadata)}&rdquo;? This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setShowDeleteDialog(false)} className="text-[#9b9bbb]">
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
