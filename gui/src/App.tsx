import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { Toaster } from "@/components/ui/sonner";
import { Sidebar } from "@/components/sidebar";
import { CommandPalette } from "@/components/command-palette";
import { Login } from "@/pages/login";
import { Explorer } from "@/pages/explorer";
import { GraphView } from "@/pages/graph";
import { Actions } from "@/pages/actions";
import { Projects } from "@/pages/projects";
import { People } from "@/pages/people";
import { Resources } from "@/pages/resources";
import { Pipeline } from "@/pages/pipeline";
import { Insights } from "@/pages/insights";
import { Playbooks } from "@/pages/playbooks";
import { Contexts } from "@/pages/contexts";
import { Settings } from "@/pages/settings";

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/*" element={<AuthenticatedLayout />} />
      </Routes>
      <Toaster />
    </BrowserRouter>
  );
}

function AuthenticatedLayout() {
  return (
    <div className="flex h-screen bg-[#100f14] text-[#ece9f1]">
      <Sidebar />
      <main className="flex-1 overflow-auto min-h-0">
        <Routes>
          <Route path="/" element={<Navigate to="/pipeline" replace />} />
          <Route path="/explorer/:id?" element={<Explorer />} />
          <Route path="/graph/:nodeId?" element={<GraphView />} />
          <Route path="/actions/:id?" element={<Actions />} />
          <Route path="/projects" element={<Projects />} />
          <Route path="/people/:id?" element={<People />} />
          <Route path="/resources/:id?" element={<Resources />} />
          <Route path="/insights/:id?" element={<Insights />} />
          <Route path="/playbooks/:name?" element={<Playbooks />} />
          <Route path="/contexts/:name?" element={<Contexts />} />
          <Route path="/pipeline" element={<Pipeline />} />
          <Route path="/settings" element={<Settings />} />
        </Routes>
      </main>
      <CommandPalette />
    </div>
  );
}
