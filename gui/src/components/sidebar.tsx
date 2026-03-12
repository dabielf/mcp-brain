import { NavLink } from "react-router-dom";
import { cn } from "@/lib/utils";
import {
  Compass,
  Network,
  ListChecks,
  FolderKanban,
  Users,
  BookMarked,
  Activity,
  Settings,
} from "lucide-react";

const nav = [
  { section: "Browse", items: [
    { to: "/explorer", label: "Explorer", icon: Compass },
    { to: "/graph", label: "Graph", icon: Network },
  ]},
  { section: "Manage", items: [
    { to: "/actions", label: "Actions", icon: ListChecks },
    { to: "/projects", label: "Projects", icon: FolderKanban },
    { to: "/people", label: "People", icon: Users },
    { to: "/resources", label: "Resources", icon: BookMarked },
  ]},
  { section: "System", items: [
    { to: "/pipeline", label: "Pipeline", icon: Activity },
    { to: "/settings", label: "Settings", icon: Settings },
  ]},
];

export function Sidebar() {
  return (
    <aside className="w-52 bg-[#1a1822] border-r border-[#2e2a38] flex flex-col shrink-0">
      {/* Brand */}
      <div className="px-4 py-5 border-b border-[#2e2a38]">
        <span className="font-[family-name:var(--font-heading)] text-base font-semibold tracking-wide text-[#ece9f1]">
          Open<span className="text-[#d4a04a]">Brain</span>
        </span>
      </div>

      {/* Nav */}
      <nav className="flex-1 px-2 py-3 space-y-4 overflow-y-auto">
        {nav.map((group) => (
          <div key={group.section}>
            <div className="text-[10px] uppercase tracking-widest text-[#6e6a78] px-3 mb-1.5 font-medium">
              {group.section}
            </div>
            {group.items.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    cn(
                      "flex items-center gap-2.5 px-3 py-1.5 rounded-md text-sm transition-colors relative",
                      isActive
                        ? "bg-[#231f2b] text-[#ece9f1] border-l-2 border-[#d4a04a] pl-[10px]"
                        : "text-[#9d99a8] hover:text-[#ece9f1] hover:bg-[#231f2b] border-l-2 border-transparent pl-[10px]"
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      <Icon
                        size={14}
                        className={isActive ? "text-[#d4a04a]" : "text-[#6e6a78]"}
                      />
                      {item.label}
                    </>
                  )}
                </NavLink>
              );
            })}
          </div>
        ))}
      </nav>

      {/* Bottom shortcut hint */}
      <div className="px-4 py-3 border-t border-[#2e2a38]">
        <div className="flex items-center gap-2 text-[#6e6a78] text-xs">
          <kbd className="inline-flex items-center justify-center rounded border border-[#2e2a38] bg-[#231f2b] px-1.5 py-0.5 font-[family-name:var(--font-mono)] text-[10px] text-[#9d99a8]">
            ⌘K
          </kbd>
          <span>Command palette</span>
        </div>
      </div>
    </aside>
  );
}
