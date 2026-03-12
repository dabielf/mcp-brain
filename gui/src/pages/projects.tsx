import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { api, type ProjectStats } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Loader2, FileStack, CheckSquare } from "lucide-react";

const STATUS_COLORS: Record<string, string> = {
  active: "text-[#5ae85a] border-[#5ae85a]/40 bg-[#5ae85a]/10",
  paused: "text-[#e8a44a] border-[#e8a44a]/40 bg-[#e8a44a]/10",
  completed: "text-[#4a9ae8] border-[#4a9ae8]/40 bg-[#4a9ae8]/10",
  archived: "text-[#6b6b8a] border-[#6b6b8a]/40 bg-[#6b6b8a]/10",
};

function ImportanceBar({ value }: { value: number | null }) {
  const pct = value != null ? Math.round(value * 100) : 0;
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 h-1.5 rounded-full bg-[#2a2a4a] overflow-hidden">
        <div
          className="h-full rounded-full bg-gradient-to-r from-[#4a4aaa] to-[#7a5af8] transition-all"
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="text-[10px] text-[#6b6b8a] w-6 text-right">{pct}%</span>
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
      className="bg-[#1a1a2e] border-[#2a2a4a] cursor-pointer hover:border-[#4a4a8a] transition-colors group"
      onClick={onClick}
    >
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="text-[#e0e0e0] text-base font-semibold leading-tight group-hover:text-white transition-colors">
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
          <p className="text-[10px] text-[#6b6b8a] mb-1 uppercase tracking-wide">
            Importance
          </p>
          <ImportanceBar value={project.importance} />
        </div>

        {/* Stats row */}
        <div className="flex items-center gap-4 pt-1">
          <div className="flex items-center gap-1.5 text-[#6b6b8a]">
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
            <div className="flex items-center gap-1.5 text-[#6b6b8a]">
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
        <h2 className="text-lg font-semibold text-white">Projects</h2>
        {loading && <Loader2 className="h-4 w-4 animate-spin text-[#6b6b8a]" />}
      </div>

      {!loading && projects.length === 0 && (
        <p className="text-[#6b6b8a] text-sm">No projects found.</p>
      )}

      {!loading && projects.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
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
