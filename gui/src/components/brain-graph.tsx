import { useState, useEffect, useMemo, useCallback } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  type Node as RFNode,
  type Edge as RFEdge,
  type NodeProps,
  Handle,
  Position,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  forceSimulation,
  forceLink,
  forceManyBody,
  forceCenter,
  forceCollide,
  type SimulationNodeDatum,
  type SimulationLinkDatum,
} from "d3-force";
import { api } from "@/lib/api";
import { TYPE_COLORS, truncate } from "@/lib/constants";
import { Loader2 } from "lucide-react";

interface BrainGraphProps {
  nodeId: string;
  depth: number;
  limit: number;
  onNodeClick: (id: string) => void;
  onNodeDoubleClick?: (id: string) => void;
}

interface SimNode extends SimulationNodeDatum {
  id: string;
  type: string;
  label: string;
  importance: number | null;
}

interface GraphNodeData {
  label: string;
  nodeType: string;
  importance: number | null;
  size: number;
  color: string;
  isFocused: boolean;
  [key: string]: unknown;
}

function GraphNode({ data }: NodeProps<RFNode<GraphNodeData>>) {
  const { label, nodeType, size, color, isFocused } = data;
  const labelLen = size > 60 ? 28 : size > 45 ? 20 : 14;
  return (
    <div
      className="flex flex-col items-center justify-center rounded-full border-2 transition-shadow cursor-pointer"
      style={{
        width: size,
        height: size,
        backgroundColor: `${color}20`,
        borderColor: isFocused ? "#ece9f1" : `${color}88`,
        boxShadow: isFocused ? `0 0 16px ${color}55` : `0 2px 8px rgba(0,0,0,0.3)`,
      }}
    >
      <Handle type="target" position={Position.Top} className="!bg-transparent !border-none !w-0 !h-0" />
      <span
        className="text-[11px] leading-tight text-center px-1.5 font-medium text-[#ece9f1]"
        style={{ maxWidth: size - 12 }}
      >
        {truncate(label, labelLen)}
      </span>
      <span className="text-[9px] font-medium mt-0.5 uppercase tracking-wide" style={{ color }}>
        {nodeType}
      </span>
      <Handle type="source" position={Position.Bottom} className="!bg-transparent !border-none !w-0 !h-0" />
    </div>
  );
}

const nodeTypes = { graphNode: GraphNode };

export function BrainGraph({ nodeId, depth, limit, onNodeClick, onNodeDoubleClick }: BrainGraphProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rfNodes, setRfNodes] = useState<RFNode<GraphNodeData>[]>([]);
  const [rfEdges, setRfEdges] = useState<RFEdge[]>([]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const data = await api.graph.data(nodeId, depth, limit);
        if (cancelled) return;

        if (data.nodes.length === 0) {
          setRfNodes([]);
          setRfEdges([]);
          setLoading(false);
          return;
        }

        const simNodes: SimNode[] = data.nodes.map((n) => ({ ...n, x: 0, y: 0 }));
        const simLinks: SimulationLinkDatum<SimNode>[] = data.edges.map((e) => ({
          source: e.source,
          target: e.target,
        }));

        const sim = forceSimulation<SimNode>(simNodes)
          .force(
            "link",
            forceLink<SimNode, SimulationLinkDatum<SimNode>>(simLinks)
              .id((d) => d.id)
              .distance(180)
          )
          .force("charge", forceManyBody().strength(-400))
          .force("center", forceCenter(400, 300))
          .force("collide", forceCollide(80))
          .stop();

        for (let i = 0; i < 300; i++) sim.tick();
        if (cancelled) return;

        const nodes: RFNode<GraphNodeData>[] = simNodes.map((sn) => {
          const imp = sn.importance ?? 0.5;
          const isFocused = sn.id === nodeId;
          // Focused node is largest, others scale with importance
          const size = isFocused ? 80 : 36 + imp * 36;
          const color = TYPE_COLORS[sn.type] || "#6e6a78";
          return {
            id: sn.id,
            type: "graphNode",
            position: { x: sn.x ?? 0, y: sn.y ?? 0 },
            data: { label: sn.label, nodeType: sn.type, importance: sn.importance, size, color, isFocused },
            style: { width: size, height: size },
          };
        });

        const edges: RFEdge[] = data.edges.map((e, i) => ({
          id: `e-${i}`,
          source: e.source,
          target: e.target,
          style: {
            stroke: `${TYPE_COLORS[data.nodes.find((n) => n.id === e.source)?.type ?? ""] || "#4a4a6a"}88`,
            strokeWidth: 1 + e.score * 2.5,
          },
          animated: e.score > 0.75,
        }));

        setRfNodes(nodes);
        setRfEdges(edges);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load graph");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => { cancelled = true; };
  }, [nodeId, depth, limit]);

  const handleNodeClick = useCallback(
    (_: React.MouseEvent, node: RFNode) => onNodeClick(node.id),
    [onNodeClick]
  );

  const handleNodeDoubleClick = useCallback(
    (_: React.MouseEvent, node: RFNode) => onNodeDoubleClick?.(node.id),
    [onNodeDoubleClick]
  );

  const defaultViewport = useMemo(() => ({ x: 0, y: 0, zoom: 0.85 }), []);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 className="h-5 w-5 animate-spin text-[#6e6a78]" />
        <span className="ml-2 text-sm text-[#6e6a78]">Loading graph...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-sm text-red-400">{error}</p>
      </div>
    );
  }

  if (rfNodes.length === 0) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-sm text-[#6e6a78]">No connections found for this node.</p>
      </div>
    );
  }

  return (
    <ReactFlow
      nodes={rfNodes}
      edges={rfEdges}
      nodeTypes={nodeTypes}
      onNodeClick={handleNodeClick}
      onNodeDoubleClick={handleNodeDoubleClick}
      defaultViewport={defaultViewport}
      fitView
      fitViewOptions={{ padding: 0.3 }}
      proOptions={{ hideAttribution: true }}
      minZoom={0.1}
      maxZoom={2}
    >
      <Background color="#2a2a4a" gap={20} />
      <Controls
        className="!bg-[#1a1822] !border-[#2e2a38] !rounded-md [&>button]:!bg-[#1a1822] [&>button]:!border-[#2e2a38] [&>button]:!fill-[#6e6a78] [&>button:hover]:!bg-[#231f2b]"
      />
    </ReactFlow>
  );
}
