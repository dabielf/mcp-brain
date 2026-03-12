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
    <div className="flex h-screen bg-[#0f0f1a] text-[#e0e0e0]">
      <Sidebar />
      <main className="flex-1 overflow-auto">
        <Routes>
          <Route path="/" element={<Navigate to="/explorer" replace />} />
          <Route path="/explorer" element={<Explorer />} />
          <Route path="/graph/:nodeId?" element={<GraphView />} />
          <Route path="/actions" element={<Actions />} />
          <Route path="/projects" element={<Projects />} />
          <Route path="/people" element={<People />} />
          <Route path="/resources" element={<Resources />} />
          <Route path="/pipeline" element={<Pipeline />} />
          <Route path="/settings" element={<Settings />} />
        </Routes>
      </main>
      <CommandPalette />
    </div>
  );
}
