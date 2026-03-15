import { NavLink } from "react-router-dom";
import { cn } from "@/lib/utils";
import {
  Compass,
  Network,
  ListChecks,
  FolderKanban,
  Users,
  BookMarked,
  Sparkles,
  BookOpen,
  Layers,
  Activity,
  Settings,
} from "lucide-react";

const nav = [
  { section: null, items: [
    { to: "/pipeline", label: "Dashboard", icon: Activity },
  ]},
  { section: "Browse", items: [
    { to: "/explorer", label: "Explorer", icon: Compass },
    { to: "/graph", label: "Graph", icon: Network },
  ]},
  { section: "Manage", items: [
    { to: "/actions", label: "Actions", icon: ListChecks },
    { to: "/insights", label: "Insights", icon: Sparkles },
    { to: "/projects", label: "Projects", icon: FolderKanban },
    { to: "/people", label: "People", icon: Users },
    { to: "/resources", label: "Resources", icon: BookMarked },
  ]},
  { section: "System", items: [
    { to: "/contexts", label: "Contexts", icon: Layers },
    { to: "/playbooks", label: "Playbooks", icon: BookOpen },
    { to: "/settings", label: "Settings", icon: Settings },
  ]},
];

export function Sidebar() {
  return (
    <aside className="w-56 bg-[#14121a] border-r border-[#2e2a38]/60 flex flex-col shrink-0">
      {/* Brand */}
      <div className="px-5 py-6 border-b border-[#2e2a38]/60">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-[#d4a04a] flex items-center justify-center flex-shrink-0">
            <svg viewBox="0 0 24 24" className="w-4.5 h-4.5 text-[#100f14]" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 2a8 8 0 0 0-8 8c0 3.4 2.1 6.3 5 7.5V20a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-2.5c2.9-1.2 5-4.1 5-7.5a8 8 0 0 0-8-8Z" />
              <path d="M10 22h4" />
            </svg>
          </div>
          <span className="font-[family-name:var(--font-heading)] text-lg font-bold tracking-wide text-[#ece9f1]">
            Open<span className="text-[#d4a04a]">Brain</span>
          </span>
        </div>
      </div>

      {/* Nav */}
      <nav className="flex-1 px-3 py-4 space-y-5 overflow-y-auto">
        {nav.map((group) => (
          <div key={group.section}>
            {group.section && (
              <div className="text-[10px] uppercase tracking-[0.15em] text-[#6e6a78]/80 px-3 mb-2 font-semibold">
                {group.section}
              </div>
            )}
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    className={({ isActive }) =>
                      cn(
                        "flex items-center gap-3 px-3 py-2 rounded-lg text-[13px] font-medium transition-all duration-150 relative",
                        isActive
                          ? "bg-[#d4a04a]/12 text-[#ece9f1] shadow-[inset_3px_0_0_#d4a04a]"
                          : "text-[#9d99a8] hover:text-[#ece9f1] hover:bg-[#ffffff06]"
                      )
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <Icon
                          size={16}
                          className={cn(
                            "transition-colors duration-150",
                            isActive ? "text-[#d4a04a]" : "text-[#6e6a78]"
                          )}
                        />
                        {item.label}
                      </>
                    )}
                  </NavLink>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Bottom shortcut hint */}
      <div className="px-5 py-4 border-t border-[#2e2a38]/60">
        <div className="flex items-center gap-2 text-[#6e6a78] text-xs">
          <kbd className="inline-flex items-center justify-center rounded-md border border-[#2e2a38] bg-[#1a1822] px-2 py-0.5 font-[family-name:var(--font-mono)] text-[10px] text-[#9d99a8] shadow-[0_1px_2px_rgba(0,0,0,0.3)]">
            ⌘K
          </kbd>
          <span>Command palette</span>
        </div>
      </div>
    </aside>
  );
}
