import { NotificationBell } from "./Notifications";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { Me } from "./App";
import { api, localChat, timeAgo, type FileSummary } from "./api";
import { Link, navigate } from "./router";
import { askConfirm, askText } from "./dialog";
import { toast } from "./toast";
import { createFileSearch } from "./search";
import { usePreviewPrefetch } from "./hooks/use-preview-prefetch";
import { IconAlertCircle, IconDots, IconFile, IconLayout2, IconLibrary, IconPencil, IconPlus, IconSearch, IconTerminal2, IconTrash } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";

export function Home({ me, prepareEditor }: { me: Me; prepareEditor: () => void }) {
  const prefetch = usePreviewPrefetch();
  const current = me.workspace;
  const [files, setFiles] = useState(me.files);
  const [error, setError] = useState<string | null>(null);
  const [input, setQuery] = useState("");
  const query = useDeferredValue(input);
  const [view, setView] = useState<"all" | "libraries">("all");
  const chat = localChat();
  const [agentOpen, setAgentOpen] = useState(false);
  const [AgentSettings, setAgentSettings] = useState<typeof import("./AgentSettings").AgentSettings | null>(null);
  const [agentLoading, setAgentLoading] = useState(false);
  const openingAgent = useRef(false);
  const [creating, setCreating] = useState(false);
  const alive = useRef(true);
  const sequence = useRef(0);

  const load = useCallback(async () => {
    const seq = ++sequence.current;
    const data = await api<{ files: FileSummary[] }>(`/workspaces/${current.id}`);
    if (alive.current && seq === sequence.current) setFiles(data.files);
  }, [current.id]);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; sequence.current++; };
  }, []);

  const openAgent = async (trigger: HTMLButtonElement) => {
    if (openingAgent.current) return;
    if (AgentSettings) { setAgentOpen(true); return; }
    openingAgent.current = true;
    setAgentLoading(true);
    // Keep the initiating control available as the dialog's focus-return target.
    trigger.focus({ preventScroll: true });
    try {
      const module = await import("./AgentSettings");
      if (!alive.current || !trigger.isConnected) return;
      trigger.focus({ preventScroll: true });
      setAgentSettings(() => module.AgentSettings);
      setAgentOpen(true);
    } catch {
      if (alive.current) toast("Agent settings could not load. Refresh the page and try again.", { tone: "error" });
    } finally {
      openingAgent.current = false;
      if (alive.current) setAgentLoading(false);
    }
  };

  const newFile = async () => {
    const name = await askText({ title: "New file", label: "File name", initial: "Untitled", confirm: "Create file" });
    if (name === null) return;
    setCreating(true); setError(null);
    try {
      const file = await api<{ id: string }>(`/workspaces/${current.id}/files`, { method: "POST", json: { name } });
      navigate(`/f/${file.id}`);
    } catch (e) { setError((e as Error).message); }
    finally { setCreating(false); }
  };
  const libraries = useMemo(() => files.filter((f) => f.used_by > 0), [files]);
  const names = useMemo(() => new Map(files.map((f) => [f.id, f.name])), [files]);
  const search = useMemo(() => createFileSearch(names), [names]);
  const group = view === "all" ? files : libraries;
  const visible = useMemo(() => search(group, query), [group, query, search]);

  const renameFile = useCallback(async (file: FileSummary) => {
    const name = await askText({ title: "Rename file", label: "File name", initial: file.name, confirm: "Rename" });
    if (name === null || name === file.name) return;
    try { await api(`/files/${file.id}`, { method: "PATCH", json: { name } }); await load(); }
    catch (e) { setError((e as Error).message); }
  }, [load]);

  // Only workspace owners may delete; the API enforces it too.
  const canDelete = current.role === "owner";
  const deleteFile = useCallback(async (file: FileSummary) => {
    const ok = await askConfirm({
      title: `Delete “${file.name}”?`, confirm: "Delete file", danger: true,
      message: file.used_by > 0
        ? `${file.used_by === 1 ? "One file uses" : `${file.used_by} files use`} its design system. Its pages and designs are removed for everyone in ${current.name}. This can’t be undone.`
        : `Its pages and designs are removed for everyone in ${current.name}. This can’t be undone.`,
    });
    if (!ok) return;
    try { await api(`/files/${file.id}`, { method: "DELETE" }); toast(`Deleted ${file.name}`, { tone: "success" }); await load(); }
    catch (e) { setError((e as Error).message); }
  }, [current.name, load]);

  return (
    <div className="home shell">
      <header className="home-header">
        <Link href="/" className="home-mark mark-tile" aria-label="Sharpner home"><img className="mark" src="/mark.svg" width={18} height={18} alt="" /></Link>
        <span className="home-header-divider" aria-hidden>/</span>
        <span className="workspace-name">{current.name}</span>
        <div className="home-header-actions">
          <Button variant="secondary" className="connect-agent" onClick={(e) => void openAgent(e.currentTarget)} aria-disabled={agentLoading} aria-busy={agentLoading} aria-label={chat ? "MCP setup" : "Connect an agent"} title={chat ? "MCP setup" : "Connect an agent"}>
            {agentLoading ? <Spinner aria-hidden /> : <IconTerminal2 aria-hidden />}<span className="connect-agent-label">{chat ? "MCP setup" : "Connect agent"}</span>
          </Button>
          <NotificationBell />
        </div>
      </header>
      <main className="home-sheet sheet rim">
        <div className="home-main">
          <Tabs key={current.id} value={view} onValueChange={(value) => setView(value as typeof view)} className="dashboard">
            <div className="home-head">
              <div className="home-title">
                <h1>Files</h1>
                <span className="home-count" aria-label={`${files.length} files`}>{files.length}</span>
              </div>
              <TabsList className="home-tabs" aria-label="File views">
                <TabsTrigger value="all">All files <Badge variant="secondary">{files.length}</Badge></TabsTrigger>
                <TabsTrigger value="libraries">Libraries <Badge variant="secondary">{libraries.length}</Badge></TabsTrigger>
              </TabsList>
              <InputGroup className="home-search">
                <InputGroupAddon><IconSearch aria-hidden /></InputGroupAddon>
                <InputGroupInput aria-label="Search by file name or project name" value={input} onChange={(e) => setQuery(e.target.value)} placeholder="Search by file name or project name" type="search" enterKeyHint="search" />
              </InputGroup>
              <Button size="lg" className="new-file" onClick={newFile} disabled={creating} aria-label="New file">
                {creating ? <Spinner aria-hidden /> : <IconPlus aria-hidden />}
                <span className="new-file-long">{creating ? "Creating…" : "New file"}</span><span className="new-file-short" aria-hidden>{creating ? "…" : "New"}</span>
              </Button>
            </div>
            <TabsContent value={view}>
            {error && <Alert variant="destructive" className="mb-6"><IconAlertCircle aria-hidden /><AlertDescription className="flex flex-wrap items-center gap-3"><span className="min-w-0 flex-1 break-words">{error}</span><Button variant="secondary" onClick={() => { setError(null); void load().catch((e: Error) => setError(e.message)); }}>Try again</Button></AlertDescription></Alert>}
            {!visible.length ? (
              <Empty className="home-empty well rise">
                <EmptyHeader>
                  <EmptyMedia variant="icon">{query ? <IconSearch aria-hidden /> : view === "libraries" ? <IconLibrary aria-hidden /> : <IconFile aria-hidden />}</EmptyMedia>
                  <EmptyTitle role="heading" aria-level={2}>{query ? "No files match" : view === "libraries" ? "No shared libraries yet" : "Start with a file"}</EmptyTitle>
                  <EmptyDescription>{query ? `No file or library in ${current.name} matches “${query.trim()}”.` : view === "libraries" ? "When a file uses another file’s design system, that file shows up here." : chat ? "Create a file, then open Chat to design with Codex CLI or Claude Code." : "Create one, then ask your agent to design in it. Everyone in the workspace sees changes live."}</EmptyDescription>
                </EmptyHeader>
                {(query || view === "all") && <EmptyContent>
                  {query ? <Button variant="secondary" size="lg" onClick={() => setQuery("")}>Clear search</Button> : <div className="flex flex-wrap justify-center gap-3">
                    <Button size="lg" onClick={newFile}><IconPlus aria-hidden />New file</Button>
                    {!chat && <Button variant="secondary" size="lg" onClick={(e) => void openAgent(e.currentTarget)} aria-disabled={agentLoading} aria-busy={agentLoading}>{agentLoading ? <Spinner aria-hidden /> : <IconTerminal2 aria-hidden />}Connect an agent</Button>}
                  </div>}
                </EmptyContent>}
              </Empty>
            ) : (
              <FileGrid files={visible} names={names} prepareEditor={prefetch ? prepareEditor : undefined}
                onRename={renameFile} onDelete={canDelete ? deleteFile : undefined} />
            )}
            </TabsContent>
          </Tabs>
        </div>
      </main>
      {AgentSettings && <AgentSettings open={agentOpen} onOpenChange={setAgentOpen} />}
    </div>
  );
}

const FileGrid = memo(function FileGrid({ files, names, prepareEditor, onRename, onDelete }: {
  files: readonly FileSummary[]; names: Map<string, string>; prepareEditor?: () => void;
  onRename: (file: FileSummary) => void; onDelete?: (file: FileSummary) => void;
}) {
  return (
    <div className="file-grid">
      {files.map((file, i) => <FileCard key={file.id} file={file} names={names} eager={i === 0} prepareEditor={prepareEditor}
        onRename={onRename} onDelete={onDelete} />)}
    </div>
  );
});

const FileCard = memo(function FileCard({ file, names, eager, prepareEditor, onRename, onDelete }: {
  file: FileSummary; names: Map<string, string>; eager: boolean; prepareEditor?: () => void;
  onRename: (file: FileSummary) => void; onDelete?: (file: FileSummary) => void;
}) {
  const meta = fileMeta(file, names);
  const href = `/f/${file.id}`;

  return (
    <article className="file-card">
      <Link href={href} className="file-cover well" aria-label={`Open ${file.name}`}
        onPointerEnter={prepareEditor} onFocus={prepareEditor}>
        {file.cover ? <img src={file.cover} alt="" decoding="async" loading={eager ? "eager" : "lazy"} /> : <span className="file-cover-empty"><span className="key"><IconLayout2 aria-hidden /></span>Empty canvas</span>}
        {file.used_by > 0 && <span className="file-cover-chip key" aria-hidden>Library</span>}
      </Link>
      <div className="file-card-foot">
        <div className="min-w-0 flex-1">
          <h3><Link href={href} tabIndex={-1} title={file.name} onPointerEnter={prepareEditor}>{file.name}</Link></h3>
          <p title={meta}>{meta}</p>
        </div>
        <FileMenu file={file} onRename={() => onRename(file)} onDelete={onDelete ? () => onDelete(file) : undefined} />
      </div>
    </article>
  );
});

function fileMeta(file: FileSummary, names: Map<string, string>) {
  const parts = [`Edited ${timeAgo(file.updated_at)}`];
  if (file.used_by > 0) parts.unshift(`Library for ${file.used_by} ${file.used_by === 1 ? "file" : "files"}`);
  if (file.library_id) parts.push(`Uses ${names.get(file.library_id) ?? "a library"}`);
  return parts.join(" · ");
}

/** The file's rare actions live behind one quiet button instead of on the card. */
function FileMenu({ file, onRename, onDelete }: { file: FileSummary; onRename: () => void; onDelete?: () => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const openAction = (action: () => void) => requestAnimationFrame(() => {
    // The menu item unmounts; make the persistent trigger the modal's focus-return target.
    trigger.current?.focus();
    action();
  });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} variant="ghost" size="icon" className="file-menu-trigger" aria-label={`More actions for ${file.name}`}><IconDots aria-hidden /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem onSelect={() => openAction(onRename)}><IconPencil aria-hidden />Rename</DropdownMenuItem>
        {onDelete && <DropdownMenuItem variant="destructive" onSelect={() => openAction(onDelete)}><IconTrash aria-hidden />Delete…</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
