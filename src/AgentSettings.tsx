import { useEffect, useRef, useState, type ComponentProps } from "react";
import { ResponsiveDialog } from "./dialog-runtime";
import { toast } from "./toast";
import { IconCheck, IconChevronDown, IconCopy } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

/** A disclosure row: full width, label left, a chevron that turns over while open. */
const disclosure = "h-8 w-full justify-between px-2 text-[13px] data-[state=open]:bg-accent [&>svg]:text-muted-foreground [&>svg]:transition-transform data-[state=open]:[&>svg]:rotate-180";

export function AgentSettings({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [promptOpen, setPromptOpen] = useState(false);
  const url = `${location.origin}/mcp`;
  const guideUrl = `${location.origin}/agent-setup.md`;
  const cli = `claude mcp add --transport http sharpner ${url}`;
  const prompt = [
    "Connect this agent to Sharpner.",
    "",
    `Setup guide: ${guideUrl}`,
    `MCP endpoint: ${url}`,
    `Claude Code command: ${cli}`,
    "",
    "1. Read the setup guide and identify the MCP client in this environment. Use its supported setup mechanism and preserve the settings of other MCP servers.",
    "2. Add Sharpner. It needs no sign-in, key or other credentials.",
    "3. Verify the connection by listing its tools and calling get_app_state. Report which files it can see.",
    "4. If this environment cannot complete setup, explain the exact missing capability and the next step for me. Do not claim success until verified, and do not create or edit designs during setup.",
  ].join("\n");
  const json = JSON.stringify({ mcpServers: { sharpner: { type: "http", url } } }, null, 2);
  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange} title="Connect an agent"
      description="Design with your agent and watch its changes appear live." className="agent-dialog sm:max-w-[500px]">
      <div className="flex min-w-0 flex-col gap-4">
        <Tabs defaultValue="agent" className="min-w-0 gap-4">
          <TabsList className="w-full" aria-label="Connection setup">
            <TabsTrigger value="agent">Agent</TabsTrigger>
            <TabsTrigger value="manual">Manual setup</TabsTrigger>
          </TabsList>
          <TabsContent value="agent" className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-col gap-1">
              <h3 className="text-[13px] font-medium">Let your agent connect</h3>
              <p className="m-0 text-xs leading-relaxed text-muted-foreground">Paste this prompt into your coding agent. It sets up the connection and checks it.</p>
            </div>
            <CopyButton text={prompt} label="Copy setup prompt" variant="default" size="lg" className="h-9 w-full text-[13px] font-semibold" />
            <Collapsible open={promptOpen} onOpenChange={setPromptOpen}>
              <CollapsibleTrigger asChild><Button variant="ghost" className={disclosure}>{promptOpen ? "Hide prompt" : "Show prompt"}<IconChevronDown aria-hidden /></Button></CollapsibleTrigger>
              <CollapsibleContent className="pt-2"><pre className="well m-0 max-h-64 overflow-auto rounded-[12px] px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">{prompt}</pre></CollapsibleContent>
            </Collapsible>
          </TabsContent>
          <TabsContent value="manual" className="flex min-w-0 flex-col gap-3">
            <CopyBlock label="MCP endpoint" text={url} />
            <CopyBlock label="Claude Code" text={cli} />
            <CopyBlock label="mcp.json" text={json} pre />
            <p className="m-0 text-xs leading-relaxed text-muted-foreground">Use Streamable HTTP. No sign-in is needed. The <a href={guideUrl} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">setup guide</a> covers agents on another machine.</p>
          </TabsContent>
        </Tabs>
      </div>
    </ResponsiveDialog>
  );
}

/** Copyable text in a recessed well. */
function CopyBlock({ label, text, pre }: { label: string; text: string; pre?: boolean }) {
  return (
    <div className="well flex min-w-0 flex-col gap-1.5 rounded-[12px] py-2.5 text-xs/relaxed">
      <div className="flex items-center justify-between gap-2 pr-1.5 pl-3"><span className="text-muted-foreground">{label}</span><CopyButton text={text} /></div>
      {pre ? <pre className="m-0 max-h-56 overflow-auto px-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">{text}</pre> : <code className="block px-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words select-all">{text}</code>}
    </div>
  );
}

function CopyButton({ text, label = "Copy", variant = "ghost", size = "sm", className }: {
  text: string; label?: string;
} & Pick<ComponentProps<typeof Button>, "variant" | "size" | "className">) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <Button type="button" variant={variant} size={size} className={className} aria-live="polite" onClick={async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); clearTimeout(timer.current); timer.current = setTimeout(() => setCopied(false), 1400); }
    catch { toast("Could not copy. Select the text to copy it manually.", { tone: "error" }); }
  }}>{copied ? <IconCheck aria-hidden /> : <IconCopy aria-hidden />}<span>{copied ? "Copied" : label}</span></Button>;
}
