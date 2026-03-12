import { useEffect, useState, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandSeparator,
} from "@/components/ui/command";
import { TypeBadge } from "@/components/type-badge";
import { api, type Node } from "@/lib/api";

const NAV_ITEMS = [
  { label: "Explorer", to: "/explorer", group: "Browse" },
  { label: "Graph", to: "/graph", group: "Browse" },
  { label: "Actions", to: "/actions", group: "Manage" },
  { label: "Insights", to: "/insights", group: "Manage" },
  { label: "Projects", to: "/projects", group: "Manage" },
  { label: "People", to: "/people", group: "Manage" },
  { label: "Resources", to: "/resources", group: "Manage" },
  { label: "Pipeline", to: "/pipeline", group: "System" },
  { label: "Playbooks", to: "/playbooks", group: "System" },
  { label: "Settings", to: "/settings", group: "System" },
];

function getNodeTitle(node: Node): string {
  const m = node.metadata as Record<string, unknown>;
  return (
    (m.title as string) ||
    (m.name as string) ||
    (m.label as string) ||
    (m.summary as string) ||
    node.id.slice(0, 8)
  );
}

export function CommandPalette() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Node[]>([]);
  const [searching, setSearching] = useState(false);

  // Open on Cmd+K
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // Reset state when closing
  useEffect(() => {
    if (!open) {
      setQuery("");
      setResults([]);
    }
  }, [open]);

  // Debounced search
  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await api.nodes.search({ query, limit: "8" });
        setResults(res.results);
      } catch {
        setResults([]);
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  const go = useCallback(
    (to: string) => {
      setOpen(false);
      navigate(to);
    },
    [navigate]
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="p-0 gap-0 max-w-xl bg-[#1a1822] border-[#2e2a38] overflow-hidden">
        <Command
          className="bg-transparent"
          shouldFilter={false}
        >
          <CommandInput
            placeholder="Search pages or nodes…"
            value={query}
            onValueChange={setQuery}
            className="text-[#ece9f1] placeholder:text-[#6e6a78]"
          />
          <CommandList className="max-h-[400px]">
            {/* Nav items — always shown when query is empty, filtered by label when typing */}
            {(() => {
              const filtered = query.trim()
                ? NAV_ITEMS.filter((item) =>
                    item.label.toLowerCase().includes(query.toLowerCase())
                  )
                : NAV_ITEMS;
              if (filtered.length === 0) return null;
              return (
                <>
                  <CommandGroup
                    heading="Navigation"
                    className="text-[#6e6a78] [&_[cmdk-group-heading]]:text-[#6e6a78]"
                  >
                    {filtered.map((item) => (
                      <CommandItem
                        key={item.to}
                        value={`nav:${item.to}`}
                        onSelect={() => go(item.to)}
                        className="text-[#ece9f1] data-[selected=true]:bg-[#231f2b] data-[selected=true]:text-white cursor-pointer"
                      >
                        <span className="text-[#6e6a78] text-xs mr-2">{item.group}</span>
                        {item.label}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                  {results.length > 0 && <CommandSeparator className="bg-[#2e2a38]" />}
                </>
              );
            })()}

            {/* Node search results */}
            {results.length > 0 && (
              <CommandGroup
                heading="Nodes"
                className="text-[#6e6a78] [&_[cmdk-group-heading]]:text-[#6e6a78]"
              >
                {results.map((node) => (
                  <CommandItem
                    key={node.id}
                    value={`node:${node.id}`}
                    onSelect={() => go("/explorer")}
                    className="text-[#ece9f1] data-[selected=true]:bg-[#231f2b] data-[selected=true]:text-white cursor-pointer flex items-center gap-2"
                  >
                    <TypeBadge type={node.type} />
                    <span className="truncate">{getNodeTitle(node)}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}

            {/* Empty state */}
            {query.trim() && !searching && results.length === 0 && (
              <CommandEmpty className="text-[#6e6a78] py-6">
                No results found.
              </CommandEmpty>
            )}

            {searching && (
              <div className="py-4 text-center text-sm text-[#9d99a8]">Searching…</div>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
