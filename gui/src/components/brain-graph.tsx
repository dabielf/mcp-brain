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
  return (
    <div
      className="flex flex-col items-center justify-center rounded-full border-2 transition-shadow"
      style={{
        width: size,
        height: size,
        backgroundColor: `${color}22`,
        borderColor: isFocused ? "#fff" : color,
        boxShadow: isFocused ? `0 0 12px ${color}66` : "none",
      }}
    >
      <Handle type="target" position={Position.Top} className="!bg-transparent !border-none !w-0 !h-0" />
      <span
        className="text-[10px] leading-tight text-center px-1 font-medium"
        style={{ color: "#e0e0e0", maxWidth: size - 8 }}
      >
        {truncate(label, 16)}
      </span>
      <span
        className="text-[8px] font-medium mt-0.5"
        style={{ color }}
      >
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

        // Build d3-force simulation
        const simNodes: SimNode[] = data.nodes.map((n) => ({
          ...n,
          x: 0,
          y: 0,
        }));
        const simLinks: SimulationLinkDatum<SimNode>[] = data.edges.map((e) => ({
          source: e.source,
          target: e.target,
        }));

        const sim = forceSimulation<SimNode>(simNodes)
          .force(
            "link",
            forceLink<SimNode, SimulationLinkDatum<SimNode>>(simLinks)
              .id((d) => d.id)
              .distance(150)
          )
          .force("charge", forceManyBody().strength(-300))
          .force("center", forceCenter(400, 300))
          .force("collide", forceCollide(60))
          .stop();

        // Run 300 ticks synchronously
        for (let i = 0; i < 300; i++) sim.tick();

        if (cancelled) return;

        // Convert to React Flow nodes
        const nodes: RFNode<GraphNodeData>[] = simNodes.map((sn) => {
          const importance = sn.importance ?? 0.5;
          const size = 20 + importance * 40;
          const color = TYPE_COLORS[sn.type] || "#6b6b8a";
          return {
            id: sn.id,
            type: "graphNode",
            position: { x: sn.x ?? 0, y: sn.y ?? 0 },
            data: {
              label: sn.label,
              nodeType: sn.type,
              importance: sn.importance,
              size,
              color,
              isFocused: sn.id === nodeId,
            },
            style: { width: size, height: size },
          };
        });

        // Convert to React Flow edges
        const edges: RFEdge[] = data.edges.map((e, i) => ({
          id: `e-${i}`,
          source: e.source,
          target: e.target,
          style: {
            stroke: "#4a4a8a",
            strokeWidth: 1 + e.score * 3,
            opacity: 0.6,
          },
          animated: e.score > 0.7,
        }));

        setRfNodes(nodes);
        setRfEdges(edges);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load graph");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [nodeId, depth, limit]);

  const handleNodeClick = useCallback(
    (_: React.MouseEvent, node: RFNode) => {
      onNodeClick(node.id);
    },
    [onNodeClick]
  );

  const handleNodeDoubleClick = useCallback(
    (_: React.MouseEvent, node: RFNode) => {
      onNodeDoubleClick?.(node.id);
    },
    [onNodeDoubleClick]
  );

  const defaultViewport = useMemo(() => ({ x: 0, y: 0, zoom: 0.8 }), []);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 className="h-6 w-6 animate-spin text-[#6b6b8a]" />
        <span className="ml-2 text-sm text-[#6b6b8a]">Loading graph...</span>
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
        <p className="text-sm text-[#6b6b8a]">No connections found for this node.</p>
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
        className="!bg-[#1a1a2e] !border-[#2a2a4a] !rounded-md [&>button]:!bg-[#1a1a2e] [&>button]:!border-[#2a2a4a] [&>button]:!fill-[#6b6b8a] [&>button:hover]:!bg-[#2a2a4a]"
      />
    </ReactFlow>
  );
}
