import { NavLink } from "react-router-dom";
import { cn } from "@/lib/utils";

const nav = [
  { section: "Browse", items: [
    { to: "/explorer", label: "Explorer" },
    { to: "/graph", label: "Graph" },
  ]},
  { section: "Manage", items: [
    { to: "/actions", label: "Actions" },
    { to: "/projects", label: "Projects" },
    { to: "/people", label: "People" },
    { to: "/resources", label: "Resources" },
  ]},
  { section: "System", items: [
    { to: "/pipeline", label: "Pipeline" },
    { to: "/settings", label: "Settings" },
  ]},
];

export function Sidebar() {
  return (
    <aside className="w-52 bg-[#1a1a2e] border-r border-[#2a2a4a] flex flex-col shrink-0">
      <div className="p-4 font-semibold text-sm tracking-wide text-white">OpenBrain</div>
      <nav className="flex-1 px-2 space-y-4">
        {nav.map((group) => (
          <div key={group.section}>
            <div className="text-[10px] uppercase text-[#6b6b8a] px-2 mb-1">{group.section}</div>
            {group.items.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  cn(
                    "block px-3 py-1.5 rounded-md text-sm transition-colors",
                    isActive ? "bg-[#2a2a4a] text-white" : "text-[#9b9bbb] hover:text-white hover:bg-[#2a2a4a]/50"
                  )
                }
              >
                {item.label}
              </NavLink>
            ))}
          </div>
        ))}
      </nav>
    </aside>
  );
}
