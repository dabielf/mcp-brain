import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { api, type ProjectStats } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CardGridSkeleton } from "@/components/skeleton";
import { FileStack, CheckSquare } from "lucide-react";

const STATUS_COLORS: Record<string, string> = {
  active: "text-[#4ade80] border-[#4ade80]/40 bg-[#4ade80]/10",
  paused: "text-[#e8a44a] border-[#e8a44a]/40 bg-[#e8a44a]/10",
  completed: "text-[#5ac8e8] border-[#5ac8e8]/40 bg-[#5ac8e8]/10",
  archived: "text-[#6e6a78] border-[#6e6a78]/40 bg-[#6e6a78]/10",
};

function ImportanceBar({ value }: { value: number | null }) {
  const pct = value != null ? Math.round(value * 100) : 0;
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 h-1.5 rounded-full bg-[#2e2a38] overflow-hidden">
        <div
          className="h-full rounded-full bg-gradient-to-r from-[#d4a04a] to-[#e5b35a] animate-[barGrow_0.5s_ease-out_both] origin-left"
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="text-[10px] text-[#6e6a78] w-6 text-right">{pct}%</span>
    </div>
  );
}

interface ProjectCardProps {
  project: ProjectStats;
  onClick: () => void;
}

function ProjectCard({ project, onClick }: ProjectCardProps) {
  const statusClass =
    STATUS_COLORS[project.status?.toLowerCase()] ?? STATUS_COLORS.archived;

  return (
    <Card
      className="bg-[#1a1822] border-[#2e2a38] border-l-2 border-l-[#e85a8a]/25 cursor-pointer hover:border-[#d4a04a40] hover:-translate-y-px hover:shadow-lg hover:shadow-black/20 active:translate-y-0 transition-all duration-150 group"
      onClick={onClick}
    >
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="text-[#ece9f1] text-base font-semibold leading-tight group-hover:text-white transition-colors">
            {project.name}
          </CardTitle>
          {project.status && (
            <span
              className={[
                "text-[10px] px-1.5 py-0.5 rounded border font-medium whitespace-nowrap flex-shrink-0",
                statusClass,
              ].join(" ")}
            >
              {project.status}
            </span>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {/* Importance bar */}
        <div>
          <p className="text-[10px] text-[#6e6a78] mb-1 uppercase tracking-wide">
            Importance
          </p>
          <ImportanceBar value={project.importance} />
        </div>

        {/* Stats row */}
        <div className="flex items-center gap-4 pt-1">
          <div className="flex items-center gap-1.5 text-[#6e6a78]">
            <FileStack className="h-3.5 w-3.5" />
            <span className="text-xs">
              {project.node_count}{" "}
              <span className="text-[10px]">
                {project.node_count === 1 ? "node" : "nodes"}
              </span>
            </span>
          </div>
          {project.pending_actions > 0 && (
            <div className="flex items-center gap-1.5 text-[#e8a44a]">
              <CheckSquare className="h-3.5 w-3.5" />
              <span className="text-xs">
                {project.pending_actions}{" "}
                <span className="text-[10px]">
                  {project.pending_actions === 1 ? "action" : "actions"}
                </span>
              </span>
            </div>
          )}
          {project.pending_actions === 0 && (
            <div className="flex items-center gap-1.5 text-[#6e6a78]">
              <CheckSquare className="h-3.5 w-3.5" />
              <span className="text-xs text-[10px]">no pending actions</span>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export function Projects() {
  const [projects, setProjects] = useState<ProjectStats[]>([]);
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();

  useEffect(() => {
    async function fetch() {
      try {
        const { projects } = await api.projects.stats();
        setProjects(projects);
      } catch {
        // handled by api interceptor
      } finally {
        setLoading(false);
      }
    }
    fetch();
  }, []);

  return (
    <div className="p-6 flex flex-col h-full overflow-auto">
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-xl font-bold text-[#ece9f1] font-[family-name:var(--font-heading)] tracking-tight">Projects</h2>
      </div>

      {loading && (
        <CardGridSkeleton count={6} />
      )}

      {!loading && projects.length === 0 && (
        <p className="text-[#6e6a78] text-sm">No projects found.</p>
      )}

      {!loading && projects.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4 stagger-children">
          {projects.map((project) => (
            <ProjectCard
              key={project.id}
              project={project}
              onClick={() =>
                navigate(`/explorer?tags=${encodeURIComponent(project.name)}`)
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}
