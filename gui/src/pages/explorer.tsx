import { useState, useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import { NodeList } from "@/components/node-list";
import { NodeDetail } from "@/components/node-detail";

export function Explorer() {
  const [searchParams] = useSearchParams();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const tagsParam = searchParams.get("tags");
  const initialTags = tagsParam ? tagsParam.split(",").filter(Boolean) : undefined;

  const handleDeleted = useCallback(() => {
    setSelectedId(null);
  }, []);

  const handleClose = useCallback(() => {
    setSelectedId(null);
  }, []);

  return (
    <div className="flex h-full">
      {/* Left panel — node list */}
      <div className="flex-1 flex flex-col min-w-0 border-r border-[#2a2a4a]">
        <NodeList
          selectedId={selectedId}
          onSelect={setSelectedId}
          initialTags={initialTags}
        />
      </div>

      {/* Right panel — node detail */}
      {selectedId && (
        <div className="w-96 flex-shrink-0 flex flex-col">
          <NodeDetail
            key={selectedId}
            nodeId={selectedId}
            onClose={handleClose}
            onDeleted={handleDeleted}
          />
        </div>
      )}
    </div>
  );
}
