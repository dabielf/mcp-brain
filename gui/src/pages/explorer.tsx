import { useState, useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import { NodeList } from "@/components/node-list";
import { NodeDetail } from "@/components/node-detail";

export function Explorer() {
  const [searchParams] = useSearchParams();
  const [selectedId, setSelectedId] = useState<string | null>(
    searchParams.get("id")
  );
  const [history, setHistory] = useState<string[]>([]);

  const tagsParam = searchParams.get("tags");
  const initialTags = tagsParam ? tagsParam.split(",").filter(Boolean) : undefined;

  // Selecting from list = new browsing context, clear history
  const handleSelect = useCallback((id: string | null) => {
    setHistory([]);
    setSelectedId(id);
  }, []);

  // Drilling into a related node from the detail panel
  const handleNavigate = useCallback((id: string) => {
    setSelectedId((prev) => {
      if (prev) setHistory((h) => [...h, prev]);
      return id;
    });
  }, []);

  const handleBack = useCallback(() => {
    setHistory((prev) => {
      const next = [...prev];
      const backId = next.pop();
      if (backId) setSelectedId(backId);
      return next;
    });
  }, []);

  const handleDeleted = useCallback(() => {
    setSelectedId(null);
    setHistory([]);
  }, []);

  const handleClose = useCallback(() => {
    setSelectedId(null);
    setHistory([]);
  }, []);

  return (
    <div className="flex h-full">
      {/* Left panel — node list */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 border-r border-[#2a2a4a]">
        <NodeList
          selectedId={selectedId}
          onSelect={handleSelect}
          initialTags={initialTags}
        />
      </div>

      {/* Right panel — node detail */}
      {selectedId && (
        <div className="w-[28rem] flex-shrink-0 flex flex-col animate-[slideInRight_0.2s_ease-out]">
          <NodeDetail
            key={selectedId}
            nodeId={selectedId}
            onClose={handleClose}
            onDeleted={handleDeleted}
            onBack={history.length > 0 ? handleBack : undefined}
            onNavigate={handleNavigate}
          />
        </div>
      )}
    </div>
  );
}
