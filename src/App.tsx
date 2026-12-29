import { Component, useEffect, useState, type ReactNode } from "react";
import { api, type FileSummary, type User, type Workspace } from "./api";
import { Home } from "./Home";
import { useLocation } from "./router";
import { Loading, Notice } from "./states";
import { Button } from "@/components/ui/button";

type EditorModule = typeof import("./Editor");
let editorModule: EditorModule | null = null;
const loadEditor = () => import("./Editor").then((module) => { editorModule = module; return module; });

export type Me = { user: User; workspace: Workspace; files: FileSummary[] };

export function App() {
  const { pathname } = new URL(useLocation(), location.origin);
  const shared = pathname.match(/^\/s\/([A-Za-z0-9_-]{43})\/?$/)?.[1];
  const file = pathname.match(/^\/f\/([\w-]+)\/?$/)?.[1];
  return (
    <DestinationBoundary key={shared ?? file ?? "home"}>
      {shared ? <EditorRoute token={shared} /> : file ? <EditorRoute fileId={file} /> : <WorkspaceHome />}
    </DestinationBoundary>
  );
}

function EditorRoute(props: { fileId: string; token?: never } | { token: string; fileId?: never }) {
  const [loaded, setLoaded] = useState(() => editorModule);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (loaded) return;
    let current = true;
    void loadEditor().then((module) => { if (current) setLoaded(module); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [loaded]);
  if (failed) throw new Error("The editor could not be loaded.");
  if (!loaded) return <Loading label={props.token !== undefined ? "Opening shared file…" : "Opening file…"} canvas />;
  return props.token !== undefined ? <loaded.SharedEditor token={props.token} /> : <loaded.Editor fileId={props.fileId} />;
}

class DestinationBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed
      ? <Unavailable message="Sharpner could not finish loading. Check your connection and try again." />
      : this.props.children;
  }
}

function WorkspaceHome() {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api<Me>("/me", { signal: controller.signal }).then(setMe)
      .catch((e: Error) => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, []);
  if (error) return <Unavailable message={error} />;
  return me ? <Home me={me} /> : <Loading label="Opening Sharpner…" />;
}

function Unavailable({ message }: { message: string }) {
  return <Notice title="Sharpner is unavailable" message={message} action={<Button onClick={() => location.reload()}>Try again</Button>} />;
}
