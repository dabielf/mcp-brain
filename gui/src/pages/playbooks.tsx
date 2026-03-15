import { useState, useCallback } from "react";
import { useParams, useNavigate } from "react-router-dom";
import Markdown from "react-markdown";
import { api, type PlaybookSummary, type Playbook } from "@/lib/api";
import { useQuery, invalidateQueries } from "@/lib/store";
import { relativeTime } from "@/lib/constants";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { CardGridSkeleton } from "@/components/skeleton";
import {
  BookOpen,
  Plus,
  Pencil,
  Trash2,
  ArrowLeft,
  Loader2,
  Save,
} from "lucide-react";

// ── List view ───────────────────────────────────────────────────────────────

function PlaybookCard({
  pb,
  onSelect,
}: {
  pb: PlaybookSummary;
  onSelect: (name: string) => void;
}) {
  return (
    <button
      onClick={() => onSelect(pb.name)}
      className="w-full text-left bg-[#1a1822] border border-[#2e2a38] rounded-lg p-4 hover:border-[#d4a04a40] hover:-translate-y-px hover:shadow-lg hover:shadow-black/20 transition-all group"
    >
      <div className="flex items-center gap-2 mb-2">
        <BookOpen className="h-4 w-4 text-[#d4a04a] flex-shrink-0" />
        <span className="text-sm font-semibold text-[#ece9f1] truncate">
          {pb.name}
        </span>
      </div>
      <p className="text-xs text-[#9d99a8] leading-relaxed line-clamp-2">
        {pb.description}
      </p>
      <p className="text-[10px] text-[#6e6a78] mt-2">
        {relativeTime(pb.updated_at)}
      </p>
    </button>
  );
}

// ── Detail / editor view ────────────────────────────────────────────────────

function PlaybookDetail({
  name,
  onBack,
  onDeleted,
}: {
  name: string;
  onBack: () => void;
  onDeleted: () => void;
}) {
  const { data: pb, loading } = useQuery<Playbook>(
    `playbook:${name}`,
    () => api.playbooks.get(name)
  );
  const [editing, setEditing] = useState(false);
  const [content, setContent] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Fetch the summary for description (list has it)
  const { data: list } = useQuery<{ playbooks: PlaybookSummary[] }>(
    "playbooks",
    () => api.playbooks.list()
  );
  const summary = list?.playbooks.find((p) => p.name === name);

  const startEdit = useCallback(() => {
    if (!pb) return;
    setContent(pb.content);
    setDescription(summary?.description ?? "");
    setEditing(true);
  }, [pb, summary]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.playbooks.update(name, { description, content });
      invalidateQueries(`playbook:${name}`);
      invalidateQueries("playbooks");
      setEditing(false);
    } catch {
      // api interceptor
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await api.playbooks.delete(name);
      invalidateQueries("playbooks");
      onDeleted();
    } catch {
      // api interceptor
    } finally {
      setDeleting(false);
      setDeleteOpen(false);
    }
  };

  if (loading || !pb) {
    return (
      <div className="p-6">
        <div className="skeleton h-6 w-48 mb-4" />
        <div className="skeleton h-4 w-full mb-2" />
        <div className="skeleton h-4 w-3/4 mb-2" />
        <div className="skeleton h-4 w-5/6" />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-3 px-6 py-4 border-b border-[#2e2a38]">
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-[#6e6a78] hover:text-[#ece9f1]"
          onClick={onBack}
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold text-[#ece9f1] truncate font-[family-name:var(--font-heading)]">
            {name}
          </h3>
          {summary && (
            <p className="text-xs text-[#6e6a78] truncate mt-0.5">
              {summary.description}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {editing ? (
            <Button
              size="sm"
              onClick={handleSave}
              disabled={saving}
              className="gap-1.5 bg-[#d4a04a] hover:bg-[#e5b35a] text-[#100f14] font-semibold border-0"
            >
              {saving ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Save className="h-3 w-3" />
              )}
              Save
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              onClick={startEdit}
              className="gap-1.5 text-[#9d99a8] hover:text-[#ece9f1]"
            >
              <Pencil className="h-3 w-3" />
              Edit
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setDeleteOpen(true)}
            className="text-[#6e6a78] hover:text-red-400"
          >
            <Trash2 className="h-3 w-3" />
          </Button>
        </div>
      </div>

      {/* Content */}
      {editing ? (
        <div className="flex-1 flex flex-col p-4 gap-3 min-h-0">
          <div>
            <label className="text-[11px] uppercase tracking-wider text-[#6e6a78] font-medium mb-1 block">
              Description
            </label>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="bg-[#100f14] border-[#2e2a38] text-[#ece9f1] text-sm"
            />
          </div>
          <div className="flex-1 flex flex-col min-h-0">
            <label className="text-[11px] uppercase tracking-wider text-[#6e6a78] font-medium mb-1 block">
              Content
            </label>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              className="flex-1 min-h-0 bg-[#100f14] border border-[#2e2a38] rounded-md p-3 text-sm text-[#ece9f1] font-[family-name:var(--font-mono)] resize-none focus:outline-none focus:border-[#d4a04a] leading-relaxed"
            />
          </div>
        </div>
      ) : (
        <ScrollArea className="flex-1">
          <article className="playbook-prose max-w-2xl mx-auto px-8 py-6">
            <Markdown>{pb.content}</Markdown>
          </article>
        </ScrollArea>
      )}

      {/* Delete dialog */}
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent className="bg-[#1a1822] border-[#2e2a38] text-[#ece9f1]">
          <DialogHeader>
            <DialogTitle>Delete playbook</DialogTitle>
            <DialogDescription className="text-[#6e6a78]">
              Delete "{name}"? This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setDeleteOpen(false)}
              className="text-[#9d99a8]"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleDelete}
              disabled={deleting}
            >
              {deleting && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Create dialog ───────────────────────────────────────────────────────────

function CreatePlaybookDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onCreated: (name: string) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [content, setContent] = useState("");
  const [creating, setCreating] = useState(false);

  const handleCreate = async () => {
    setCreating(true);
    try {
      await api.playbooks.create({ name: name.trim(), description, content });
      invalidateQueries("playbooks");
      onCreated(name.trim());
      setName("");
      setDescription("");
      setContent("");
      onOpenChange(false);
    } catch {
      // api interceptor
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-[#1a1822] border-[#2e2a38] text-[#ece9f1] max-w-lg">
        <DialogHeader>
          <DialogTitle>New Playbook</DialogTitle>
          <DialogDescription className="text-[#6e6a78]">
            Playbooks are behavioral instructions that agents load and follow.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Input
            placeholder="Name (e.g. daily-focus)"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="bg-[#100f14] border-[#2e2a38] text-[#ece9f1]"
          />
          <Input
            placeholder="Description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="bg-[#100f14] border-[#2e2a38] text-[#ece9f1]"
          />
          <textarea
            placeholder="Playbook content (instructions for the agent)..."
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={8}
            className="w-full bg-[#100f14] border border-[#2e2a38] rounded-md p-3 text-sm text-[#ece9f1] font-[family-name:var(--font-mono)] resize-none focus:outline-none focus:border-[#d4a04a] leading-relaxed placeholder:text-[#6e6a78]"
          />
        </div>
        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => onOpenChange(false)}
            className="text-[#9d99a8]"
          >
            Cancel
          </Button>
          <Button
            onClick={handleCreate}
            disabled={creating || !name.trim() || !description || !content}
            className="bg-[#d4a04a] hover:bg-[#e5b35a] text-[#100f14] font-semibold border-0"
          >
            {creating && <Loader2 className="h-3 w-3 animate-spin mr-1" />}
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Main page ───────────────────────────────────────────────────────────────

export function Playbooks() {
  const { data, loading } = useQuery<{ playbooks: PlaybookSummary[] }>(
    "playbooks",
    () => api.playbooks.list()
  );
  const playbooks = data?.playbooks ?? [];
  const { name: selected } = useParams<{ name: string }>();
  const navigate = useNavigate();
  const [createOpen, setCreateOpen] = useState(false);

  if (selected) {
    return (
      <PlaybookDetail
        key={selected}
        name={selected}
        onBack={() => navigate("/playbooks")}
        onDeleted={() => navigate("/playbooks")}
      />
    );
  }

  return (
    <div className="p-6 flex flex-col h-full overflow-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="text-xl font-bold text-[#ece9f1] font-[family-name:var(--font-heading)] tracking-tight">
            Playbooks
          </h2>
          <p className="text-xs text-[#6e6a78] mt-0.5">
            Behavioral instructions for your AI agents
          </p>
        </div>
        <Button
          size="sm"
          onClick={() => setCreateOpen(true)}
          className="gap-1.5 bg-[#d4a04a] hover:bg-[#e5b35a] text-[#100f14] font-semibold border-0"
        >
          <Plus className="h-3.5 w-3.5" />
          New
        </Button>
      </div>

      {loading ? (
        <CardGridSkeleton count={3} cols="grid-cols-1 sm:grid-cols-2 lg:grid-cols-3" />
      ) : playbooks.length === 0 ? (
        <div className="flex flex-col items-center py-16 text-center">
          <div className="w-10 h-10 rounded-full bg-[#d4a04a]/10 flex items-center justify-center mb-3">
            <BookOpen className="h-5 w-5 text-[#d4a04a]/70" />
          </div>
          <p className="text-[#9d99a8] text-sm font-medium">
            No playbooks yet
          </p>
          <p className="text-[#6e6a78] text-xs mt-1">
            Create one to give your agents specialized behavior
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {playbooks.map((pb) => (
            <PlaybookCard key={pb.name} pb={pb} onSelect={(name) => navigate(`/playbooks/${encodeURIComponent(name)}`)} />
          ))}
        </div>
      )}

      <CreatePlaybookDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(name) => navigate(`/playbooks/${encodeURIComponent(name)}`)}
      />
    </div>
  );
}
