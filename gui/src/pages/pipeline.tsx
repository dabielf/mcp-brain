import { useState, useEffect, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { api, type Stats, type PipelineRun, type ForgottenNode } from "@/lib/api";
import { TYPE_COLORS, getNodeLabel, relativeTime } from "@/lib/constants";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { TypeBadge } from "@/components/type-badge";
import {
  Loader2,
  Network,
  Link2,
  Tag,
  Play,
  CheckCircle2,
  SkipForward,
  Clock,
  Brain,
  Layers,
  Eye,
} from "lucide-react";

// ── Stat Card ──────────────────────────────────────────────────────────────

interface StatCardProps {
  label: string;
  value: number;
  icon: React.ReactNode;
}

function StatCard({ label, value, icon }: StatCardProps) {
  return (
    <Card className="bg-[#1a1a2e] border-[#2a2a4a]">
      <CardContent className="p-5 flex items-center gap-4">
        <div className="text-[#6b6b8a]">{icon}</div>
        <div>
          <p className="text-2xl font-bold text-white tabular-nums">{value.toLocaleString()}</p>
          <p className="text-xs text-[#6b6b8a] mt-0.5">{label}</p>
        </div>
      </CardContent>
    </Card>
  );
}

// ── Type Breakdown ─────────────────────────────────────────────────────────

function TypeBreakdown({ nodesByType }: { nodesByType: Record<string, number> }) {
  const total = Object.values(nodesByType).reduce((a, b) => a + b, 0);
  const sorted = Object.entries(nodesByType).sort((a, b) => b[1] - a[1]);

  if (sorted.length === 0) return null;

  return (
    <Card className="bg-[#1a1a2e] border-[#2a2a4a]">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold text-[#e0e0e0] flex items-center gap-2">
          <Layers className="h-4 w-4 text-[#6b6b8a]" />
          Type Breakdown
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {sorted.map(([type, count]) => {
          const color = TYPE_COLORS[type] || "#6b6b8a";
          const pct = total > 0 ? (count / total) * 100 : 0;
          return (
            <div key={type} className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium" style={{ color }}>
                  {type}
                </span>
                <span className="text-xs text-[#6b6b8a] tabular-nums">
                  {count.toLocaleString()}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-[#2a2a4a] overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{ width: `${pct}%`, backgroundColor: color }}
                />
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

// ── Pipeline Run Row ───────────────────────────────────────────────────────

function PipelineRunRow({ run }: { run: PipelineRun }) {
  const ts = relativeTime(run.timestamp);
  const scored = run.step1?.scored ?? 0;
  const insights = run.step2a?.insights_created ?? 0;
  const anchors = run.step2b?.anchors_consolidated?.length ?? 0;

  if (run.skipped) {
    return (
      <div className="flex items-center gap-3 py-2.5 border-b border-[#2a2a4a] last:border-0">
        <SkipForward className="h-3.5 w-3.5 text-[#4a4a7a] flex-shrink-0" />
        <span className="text-xs text-[#6b6b8a] flex-1">Skipped</span>
        <span className="text-[10px] text-[#4a4a7a]">{ts}</span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-3 py-2.5 border-b border-[#2a2a4a] last:border-0">
      <CheckCircle2 className="h-3.5 w-3.5 text-[#5ae85a] flex-shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="flex flex-wrap gap-x-3 gap-y-0.5">
          {scored > 0 && (
            <span className="text-[11px] text-[#9b9bbb]">
              <span className="text-[#e0e0e0] font-medium">{scored}</span> scored
            </span>
          )}
          {insights > 0 && (
            <span className="text-[11px] text-[#9b9bbb]">
              <span className="text-[#e0e0e0] font-medium">{insights}</span>{" "}
              {insights === 1 ? "insight" : "insights"}
            </span>
          )}
          {anchors > 0 && (
            <span className="text-[11px] text-[#9b9bbb]">
              <span className="text-[#e0e0e0] font-medium">{anchors}</span>{" "}
              {anchors === 1 ? "anchor" : "anchors"} consolidated
            </span>
          )}
          {scored === 0 && insights === 0 && anchors === 0 && (
            <span className="text-[11px] text-[#6b6b8a]">No changes</span>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <span className="text-[10px] text-[#4a4a7a] flex items-center gap-1">
          <Clock className="h-2.5 w-2.5" />
          {run.ms >= 1000 ? `${(run.ms / 1000).toFixed(1)}s` : `${run.ms}ms`}
        </span>
        <span className="text-[10px] text-[#4a4a7a]">{ts}</span>
      </div>
    </div>
  );
}

// ── Forgotten Node Row ─────────────────────────────────────────────────────

function ForgottenRow({ node, onClick }: { node: ForgottenNode; onClick: () => void }) {
  const label = getNodeLabel(node.metadata);
  return (
    <button
      onClick={onClick}
      className="w-full text-left flex items-center gap-3 py-2.5 border-b border-[#2a2a4a] last:border-0 hover:bg-[#1e1e38] -mx-2 px-2 rounded transition-colors group"
    >
      <TypeBadge type={node.type} />
      <span className="flex-1 min-w-0 text-xs text-[#c0c0d8] group-hover:text-white transition-colors truncate">
        {label}
      </span>
      <div className="flex items-center gap-2 flex-shrink-0">
        <span className="text-[10px] text-[#4a4a7a] flex items-center gap-1">
          <Eye className="h-2.5 w-2.5" />
          {node.access_count}
        </span>
        {node.last_accessed ? (
          <span className="text-[10px] text-[#4a4a7a]">{relativeTime(node.last_accessed)}</span>
        ) : (
          <span className="text-[10px] text-[#4a4a7a]">never</span>
        )}
      </div>
    </button>
  );
}

// ── Main Page ──────────────────────────────────────────────────────────────

export function Pipeline() {
  const navigate = useNavigate();
  const [stats, setStats] = useState<Stats | null>(null);
  const [runs, setRuns] = useState<PipelineRun[]>([]);
  const [forgotten, setForgotten] = useState<ForgottenNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [triggering, setTriggering] = useState(false);
  const [triggered, setTriggered] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [statsRes, historyRes, forgottenRes] = await Promise.all([
        api.stats(),
        api.pipeline.history(),
        api.forgotten(10),
      ]);
      setStats(statsRes);
      setRuns(historyRes.runs);
      setForgotten(forgottenRes.results);
    } catch {
      // handled by api interceptor
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function handleTrigger() {
    setTriggering(true);
    try {
      await api.pipeline.trigger();
      setTriggered(true);
      // Reload history after a short delay to pick up the new run
      setTimeout(() => {
        setTriggered(false);
        load();
      }, 2000);
    } catch {
      // handled by api interceptor
    } finally {
      setTriggering(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 className="h-6 w-6 animate-spin text-[#6b6b8a]" />
      </div>
    );
  }

  return (
    <div className="p-6 flex flex-col h-full overflow-auto space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-white">Pipeline</h2>
          <p className="text-xs text-[#6b6b8a] mt-0.5">
            Consolidation engine — scores importance, generates insights, enriches anchors
          </p>
        </div>
        <Button
          size="sm"
          onClick={handleTrigger}
          disabled={triggering || triggered}
          className="gap-2 bg-[#4a4aaa] hover:bg-[#5a5ac0] text-white border-0"
        >
          {triggering ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : triggered ? (
            <CheckCircle2 className="h-3.5 w-3.5" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
          {triggered ? "Triggered" : "Run Now"}
        </Button>
      </div>

      {/* Stats row */}
      {stats && (
        <div className="grid grid-cols-3 gap-3">
          <StatCard
            label="Total nodes"
            value={stats.total_nodes}
            icon={<Network className="h-5 w-5" />}
          />
          <StatCard
            label="Total links"
            value={stats.total_links}
            icon={<Link2 className="h-5 w-5" />}
          />
          <StatCard
            label="Total tags"
            value={stats.total_tags}
            icon={<Tag className="h-5 w-5" />}
          />
        </div>
      )}

      {/* Bottom grid: type breakdown + history + forgotten */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 pb-4">
        {/* Type Breakdown */}
        {stats && (
          <TypeBreakdown nodesByType={stats.nodes_by_type} />
        )}

        {/* Consolidation History */}
        <Card className="bg-[#1a1a2e] border-[#2a2a4a] lg:col-span-1">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold text-[#e0e0e0] flex items-center gap-2">
              <Brain className="h-4 w-4 text-[#6b6b8a]" />
              Recent Runs
            </CardTitle>
          </CardHeader>
          <CardContent>
            {runs.length === 0 ? (
              <p className="text-xs text-[#6b6b8a]">No pipeline history yet.</p>
            ) : (
              <div>
                {runs.slice(0, 20).map((run, i) => (
                  <PipelineRunRow key={`${run.timestamp}-${i}`} run={run} />
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Forgotten Nodes */}
        <Card className="bg-[#1a1a2e] border-[#2a2a4a] lg:col-span-1">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold text-[#e0e0e0] flex items-center gap-2">
              <Eye className="h-4 w-4 text-[#6b6b8a]" />
              Forgotten Nodes
            </CardTitle>
          </CardHeader>
          <CardContent>
            {forgotten.length === 0 ? (
              <p className="text-xs text-[#6b6b8a]">No neglected nodes found.</p>
            ) : (
              <div>
                {forgotten.map((node) => (
                  <ForgottenRow
                    key={node.id}
                    node={node}
                    onClick={() => navigate(`/explorer?id=${node.id}`)}
                  />
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
