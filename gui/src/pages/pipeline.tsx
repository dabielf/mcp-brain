import { useState, useRef, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { api, type Stats, type PipelineRun, type ForgottenNode } from "@/lib/api";
import { useQuery } from "@/lib/store";
import { TYPE_COLORS, getNodeLabel, relativeTime } from "@/lib/constants";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { TypeBadge } from "@/components/type-badge";
import { StatSkeleton, CardSkeleton } from "@/components/skeleton";
import {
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
  Loader2,
} from "lucide-react";

// ── Animated Number ───────────────────────────────────────────────────────

function AnimatedNumber({ value }: { value: number }) {
  const [n, setN] = useState(0);
  const prev = useRef(0);

  useEffect(() => {
    const from = prev.current;
    const diff = value - from;
    if (!diff) { setN(value); return; }
    const dur = 600;
    const t0 = performance.now();
    let raf: number;
    const tick = (now: number) => {
      const p = Math.min((now - t0) / dur, 1);
      setN(Math.round(from + diff * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
      else prev.current = value;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);

  return <>{n.toLocaleString()}</>;
}

// ── Stat Card ──────────────────────────────────────────────────────────────

interface StatCardProps {
  label: string;
  value: number;
  icon: React.ReactNode;
  color?: string;
}

function StatCard({ label, value, icon, color = "#6e6a78" }: StatCardProps) {
  return (
    <Card className="bg-[#1a1822] border-[#2e2a38]/60 overflow-hidden relative group hover:border-[#2e2a38] transition-colors">
      {/* Subtle colored glow at top */}
      <div className="absolute top-0 left-0 right-0 h-px" style={{ background: `linear-gradient(90deg, transparent, ${color}40, transparent)` }} />
      <CardContent className="p-5 flex items-center gap-4">
        <div
          className="w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0"
          style={{ backgroundColor: `${color}15`, color, boxShadow: `inset 0 0 0 1px ${color}25` }}
        >
          {icon}
        </div>
        <div>
          <p className="text-3xl font-bold text-[#ece9f1] tabular-nums font-[family-name:var(--font-heading)] tracking-tight">
            <AnimatedNumber value={value} />
          </p>
          <p className="text-[11px] text-[#6e6a78] mt-0.5 uppercase tracking-wider font-medium">{label}</p>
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
    <Card className="bg-[#1a1822] border-[#2e2a38]/60">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-bold text-[#ece9f1] flex items-center gap-2 tracking-tight">
          <Layers className="h-4 w-4 text-[#b8a9e0]" />
          Type Breakdown
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {sorted.map(([type, count], idx) => {
          const color = TYPE_COLORS[type] || "#6e6a78";
          const pct = total > 0 ? (count / total) * 100 : 0;
          return (
            <div key={type} className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium" style={{ color }}>
                  {type}
                </span>
                <span className="text-xs text-[#6e6a78] tabular-nums font-[family-name:var(--font-mono)]">
                  {count.toLocaleString()}
                </span>
              </div>
              <div className="h-2 rounded-full bg-[#2e2a38]/60 overflow-hidden">
                <div
                  className="h-full rounded-full animate-[barGrow_0.5s_ease-out_both] origin-left"
                  style={{ width: `${pct}%`, backgroundColor: color, animationDelay: `${idx * 60}ms`, boxShadow: `0 0 8px ${color}30` }}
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
      <div className="flex items-center gap-3 py-2.5 border-b border-[#2e2a38] last:border-0">
        <SkipForward className="h-3.5 w-3.5 text-[#6e6a78] flex-shrink-0" />
        <span className="text-xs text-[#6e6a78] flex-1">Skipped</span>
        <span className="text-[10px] text-[#6e6a78] font-[family-name:var(--font-mono)]">{ts}</span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-3 py-2.5 border-b border-[#2e2a38] last:border-0">
      <CheckCircle2 className="h-3.5 w-3.5 text-[#4ade80] flex-shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="flex flex-wrap gap-x-3 gap-y-0.5">
          {scored > 0 && (
            <span className="text-[11px] text-[#9d99a8]">
              <span className="text-[#ece9f1] font-medium">{scored}</span> scored
            </span>
          )}
          {insights > 0 && (
            <span className="text-[11px] text-[#9d99a8]">
              <span className="text-[#ece9f1] font-medium">{insights}</span>{" "}
              {insights === 1 ? "insight" : "insights"}
            </span>
          )}
          {anchors > 0 && (
            <span className="text-[11px] text-[#9d99a8]">
              <span className="text-[#ece9f1] font-medium">{anchors}</span>{" "}
              {anchors === 1 ? "anchor" : "anchors"} consolidated
            </span>
          )}
          {scored === 0 && insights === 0 && anchors === 0 && (
            <span className="text-[11px] text-[#6e6a78]">No changes</span>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <span className="text-[10px] text-[#6e6a78] flex items-center gap-1 font-[family-name:var(--font-mono)]">
          <Clock className="h-2.5 w-2.5" />
          {run.ms >= 1000 ? `${(run.ms / 1000).toFixed(1)}s` : `${run.ms}ms`}
        </span>
        <span className="text-[10px] text-[#6e6a78] font-[family-name:var(--font-mono)]">{ts}</span>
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
      className="w-full text-left flex items-center gap-3 py-2.5 border-b border-[#2e2a38] last:border-0 hover:bg-[#231f2b] -mx-2 px-2 rounded transition-colors group"
    >
      <TypeBadge type={node.type} />
      <span className="flex-1 min-w-0 text-xs text-[#ece9f1] group-hover:text-white transition-colors truncate">
        {label}
      </span>
      <div className="flex items-center gap-2 flex-shrink-0">
        <span className="text-[10px] text-[#6e6a78] flex items-center gap-1 font-[family-name:var(--font-mono)]">
          <Eye className="h-2.5 w-2.5" />
          {node.access_count}
        </span>
        {node.last_accessed ? (
          <span className="text-[10px] text-[#6e6a78] font-[family-name:var(--font-mono)]">
            {relativeTime(node.last_accessed)}
          </span>
        ) : (
          <span className="text-[10px] text-[#6e6a78]">never</span>
        )}
      </div>
    </button>
  );
}

// ── Main Page ──────────────────────────────────────────────────────────────

export function Pipeline() {
  const navigate = useNavigate();
  const { data: stats } = useQuery<Stats>("stats", () => api.stats());
  const { data: runs } = useQuery<PipelineRun[]>("pipeline:history", () =>
    api.pipeline.history().then((r) => r.runs)
  );
  const { data: forgotten } = useQuery<ForgottenNode[]>("forgotten", () =>
    api.forgotten(10).then((r) => r.results)
  );
  const [triggering, setTriggering] = useState(false);
  const [triggered, setTriggered] = useState(false);

  async function handleTrigger() {
    setTriggering(true);
    try {
      await api.pipeline.trigger();
      setTriggered(true);
      setTimeout(() => setTriggered(false), 2000);
      // mutate() auto-invalidates stats, pipeline history, and forgotten
    } catch {
      // handled by api interceptor
    } finally {
      setTriggering(false);
    }
  }

  return (
    <div className="p-6 flex flex-col h-full overflow-auto space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold text-[#ece9f1] font-[family-name:var(--font-heading)] tracking-tight">
            Dashboard
          </h2>
          <p className="text-xs text-[#6e6a78] mt-1">
            Automatic maintenance & insights
          </p>
        </div>
        <Button
          size="sm"
          onClick={handleTrigger}
          disabled={triggering || triggered}
          className="gap-2 bg-[#d4a04a] hover:bg-[#e5b35a] text-[#100f14] font-semibold border-0 shadow-[0_2px_12px_rgba(212,160,74,0.25)] hover:shadow-[0_4px_20px_rgba(212,160,74,0.35)] transition-all"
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
      <div className="grid grid-cols-3 gap-3 stagger-children">
        {stats ? (
          <>
            <StatCard label="Total nodes" value={stats.total_nodes} icon={<Network className="h-5 w-5" />} color="#5ac8e8" />
            <StatCard label="Total links" value={stats.total_links} icon={<Link2 className="h-5 w-5" />} color="#d4a04a" />
            <StatCard label="Total tags" value={stats.total_tags} icon={<Tag className="h-5 w-5" />} color="#4ade80" />
          </>
        ) : (
          <>
            <StatSkeleton />
            <StatSkeleton />
            <StatSkeleton />
          </>
        )}
      </div>

      {/* Bottom grid: type breakdown + history + forgotten */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 pb-4">
        {/* Type Breakdown */}
        {stats ? (
          <TypeBreakdown nodesByType={stats.nodes_by_type} />
        ) : (
          <CardSkeleton />
        )}

        {/* Consolidation History */}
        <Card className="bg-[#1a1822] border-[#2e2a38]/60 lg:col-span-1">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-bold text-[#ece9f1] flex items-center gap-2 tracking-tight">
              <Brain className="h-4 w-4 text-[#d4a04a]" />
              Recent Runs
            </CardTitle>
          </CardHeader>
          <CardContent>
            {runs === null ? (
              <div className="space-y-3">
                <div className="skeleton h-4 w-full" />
                <div className="skeleton h-4 w-3/4" />
                <div className="skeleton h-4 w-5/6" />
              </div>
            ) : runs.length === 0 ? (
              <p className="text-xs text-[#6e6a78]">No pipeline history yet.</p>
            ) : (
              <div className="stagger-children">
                {runs.slice(0, 20).map((run, i) => (
                  <PipelineRunRow key={`${run.timestamp}-${i}`} run={run} />
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Forgotten Nodes */}
        <Card className="bg-[#1a1822] border-[#2e2a38]/60 lg:col-span-1">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-bold text-[#ece9f1] flex items-center gap-2 tracking-tight">
              <Eye className="h-4 w-4 text-[#f05888]" />
              Forgotten Nodes
            </CardTitle>
          </CardHeader>
          <CardContent>
            {forgotten === null ? (
              <div className="space-y-3">
                <div className="skeleton h-4 w-full" />
                <div className="skeleton h-4 w-2/3" />
              </div>
            ) : forgotten.length === 0 ? (
              <p className="text-xs text-[#6e6a78]">Everything's getting attention — no forgotten memories.</p>
            ) : (
              <div className="stagger-children">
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
