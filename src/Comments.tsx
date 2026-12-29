import { lazy, Suspense, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { IconHistory, IconMapPin, IconSparkles, IconArrowLeft, IconCheck, IconMessageCircle, IconPlus, IconRefresh, IconTrash, IconX } from "@tabler/icons-react";
import type { Actor, CommentAnchor, CommentDetail, CommentThread, MentionableMember } from "../shared/types";
import { MAX_COMMENT_BODY, mayDeleteMessage, mayDeleteThread } from "../shared/comments";
import { askConfirm } from "./dialog";
import { insertMention, mentionQuery, mentionSegments, mentionsIn, mentionSuggestions } from "../shared/mentions";
import { markNotificationsRead, refreshNotifications } from "./notification-store";
import type { Room } from "./room";
import { timeAgo } from "./api";
import { Avatar } from "./Avatar";
import { toast } from "./toast";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { providers, type Provider } from "../shared/agent";
import { References } from "./references/References";
import { ExploreLayouts } from "./ExploreLayouts";
import { MemoryControl } from "./Memory";
import { chatScope, type Chat, type Picked, type ChatContext } from "./chat";
import { ChatOptions } from "./ChatOptions";
import { Voice, type VoiceTurn } from "./Voice";
import { Textarea } from "@/components/ui/textarea";

const Inspector = lazy(() => import("./Inspector"));

export function CommentsPanel({ conversation, details, agent, chat, room, userId, owner, open, activeId, draft, onSelect, onNew, onClose, onCancelDraft }: {
  /** Workspace owners may delete anyone's comment; members delete their own and their agent's. */
  conversation: [number, React.Dispatch<React.SetStateAction<number>>];
  details: [CommentDetail | null, React.Dispatch<React.SetStateAction<CommentDetail | null>>];
  agent: Chat; chat?: ChatContext; room: Room; userId: string; owner: boolean; open: boolean; activeId: string | null; draft: CommentAnchor | null;
  onSelect: (thread: CommentThread | null) => void; onNew: () => void; onClose: () => void; onCancelDraft: () => void;
}) {
  const posting = useRef(false);
  const [saving, setSaving] = useState(false);
  const [newConversation, setNewConversation] = conversation;
  const inspect = chat?.inspect;
  const [picked, setPicked] = useState<Picked>();
  useEffect(() => { if (!inspect) setPicked(undefined); }, [inspect?.session]);
  const [history, setHistory] = useState(false);
  const [filter, setFilter] = useState<"open" | "resolved">("open");
  const [detail, setDetail] = details;
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [drafts] = useState(createCommentDrafts);
  const panel = useRef<HTMLElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const active = activeId ? room.comments.get(activeId) : undefined;
  const activeThread = useRef(active?.id);
  useLayoutEffect(() => { activeThread.current = active?.id; }, [active?.id]);
  const online = room.status === "open";
  // One new comment is drafted at a time. Placing it again moves it, so its text stays with it.
  const draftKey = chat ? `new:${chat.fileId}:${chat.page.id}:${newConversation}` : "new";
  const composer = (draftKey: string) => ({ drafts, draftKey, room, open });

  // On wide screens the panel is a column beside the canvas, which narrows to make room. The phone sheet floats
  // over the canvas instead, which reserves only as much space as the sheet actually uses (see .comments-open .canvas).
  useEffect(() => {
    if (!open) return;
    const element = panel.current, editor = element?.parentElement;
    if (!element || !editor) return;
    const observer = new ResizeObserver(() => editor.style.setProperty("--comments-panel-height", `${element.getBoundingClientRect().height}px`));
    observer.observe(element);
    return () => { observer.disconnect(); editor.style.removeProperty("--comments-panel-height"); };
  }, [open]);

  // Reading a thread answers the mentions that pointed here.
  useEffect(() => { if (open && active) void markNotificationsRead({ threadId: active.id }); }, [open, active?.id]);

  useEffect(() => {
    if (!open) return;
    const target = panel.current?.querySelector<HTMLElement>("textarea") ?? panel.current?.querySelector<HTMLElement>("button");
    target?.focus({ preventScroll: true });
  }, [open, active?.id, history, draft]);

  const currentDetail = detail?.id === active?.id ? detail : null;
  const hasDetail = useEffectEvent((revision: number) => currentDetail !== null && currentDetail.revision >= revision);
  const storeDetail = (next: CommentDetail) => {
    setDetail((current) => current?.id === next.id && current.revision >= next.revision ? current : next);
  };

  useEffect(() => {
    if (!open || !active) return;
    setError(null);
    if (hasDetail(active.revision)) return;
    const controller = new AbortController();
    room.getComment(active.id, controller.signal).then((next) => {
      if (!controller.signal.aborted) storeDetail(next);
    }).catch((e: Error) => {
      if (!controller.signal.aborted) setError(e.message);
    });
    return () => controller.abort();
  }, [room, open, active?.id, active?.revision, retry]);

  useEffect(() => {
    if (messages.current) messages.current.scrollTop = messages.current.scrollHeight;
  }, [open, currentDetail?.id, currentDetail?.messages.length]);

  const showHistory = !active && !draft && (!chat || history && !inspect);
  const listing = open && showHistory;
  const { openCount, listedThreads } = useMemo(() => {
    let openCount = 0;
    const listedThreads: CommentThread[] = [];
    if (open && (!chat || listing)) {
      for (const thread of room.comments.values()) {
        const unresolved = thread.resolvedAt === null;
        if (unresolved) openCount++;
        if (listing && unresolved === (filter === "open")) listedThreads.push(thread);
      }
      listedThreads.sort((a, b) => b.updatedAt - a.updatedAt || b.number - a.number);
    }
    return { openCount, listedThreads };
  }, [room, room.commentsRevision, open, listing, filter, !!chat]);

  const resolve = async (thread: CommentThread, fromList = false) => {
    if (busy || !online) return;
    setBusy(true);
    try {
      const next = await room.resolveComment(thread.id, thread.resolvedAt === null);
      if (activeThread.current === next.id) storeDetail(next);
      setAnnouncement(next.resolvedAt ? `Comment #${next.number} resolved` : `Comment #${next.number} reopened`);
      if (fromList) requestAnimationFrame(() => panel.current?.querySelector<HTMLButtonElement>(".comment-card-open, .comment-filters button[aria-pressed=true]")?.focus({ preventScroll: true }));
    }
    catch (e) { toast((e as Error).message, { tone: "error" }); }
    finally { setBusy(false); }
  };
  const viewer = { id: userId };
  const deleteThread = async (thread: CommentThread, detail: CommentDetail) => {
    if (busy || !online) return;
    const replies = detail.messages.length - 1;
    const ok = await askConfirm({
      title: `Delete ${chat ? "chat" : "comment"} #${thread.number}?`, confirm: chat ? "Delete chat" : "Delete comment", danger: true,
      message: `${replies > 0 ? `Its ${replies === 1 ? "reply is" : `${replies} replies are`} deleted too, for everyone. ` : "It is removed for everyone. "}This can’t be undone.${chat ? " The CLI may keep a local copy." : ""}`,
    });
    if (!ok) return;
    setBusy(true);
    try { await room.deleteComment(thread.id); onSelect(null); setAnnouncement(`Comment #${thread.number} deleted`); void refreshNotifications(); }
    catch (e) { toast((e as Error).message, { tone: "error" }); }
    finally { setBusy(false); }
  };
  const deleteReply = async (thread: CommentThread, messageId: string) => {
    if (busy || !online) return;

    if (!await askConfirm({ title: "Delete reply?", message: chat ? "This removes the reply and disconnects both agent sessions. The CLI may keep a local copy." : "It is removed for everyone. This can’t be undone.", confirm: "Delete reply", danger: true })) return;
    setBusy(true);
    try {
      const next = await room.deleteReply(thread.id, messageId);
      if (activeThread.current === next.id) storeDetail(next);
      setAnnouncement("Reply deleted");
      // Mentions the deleted messages sent are gone on the server; show that in the bell now, not at the next poll.
      void refreshNotifications();
    }
    catch (e) { toast((e as Error).message, { tone: "error" }); }
    finally { setBusy(false); }
  };
  const label = (anchor: CommentAnchor) => {
    const node = anchor.nodeId ? room.nodes.get(anchor.nodeId) : undefined;
    return [room.pages.find((p) => p.id === anchor.pageId)?.name, node?.name ?? "Canvas"].filter(Boolean).join(" · ");
  };
  const scope = open && chat && !showHistory ? chatScope(room, chat, active?.anchor ?? draft ?? undefined, picked, agent.exploring) : null;
  const showList = () => { setHistory(true); onCancelDraft(); onSelect(null); };
  const newChat = () => {
    setNewConversation(value => value + 1);
    setHistory(false);
    onCancelDraft();
    onSelect(null);
    panel.current?.querySelector("textarea")?.focus();
  };
  const failure = active && agent.failure?.id === active.id ? agent.failure : null;
  const inspection = agent.inspection?.id === currentDetail?.id && agent.inspection?.revision === currentDetail?.revision ? agent.inspection : null;
  const stateId = inspection?.stateId;
  const stateLink = chat && stateId && room.nodes.get(stateId)?.pageId === chat.page.id &&
    <Button size="sm" variant="link" onClick={() => { chat.focus([stateId]); onClose(); }}>Show state on canvas</Button>;
  const pinned = draft ?? (active && !active.anchor.unpinned ? active.anchor : null);
  const draftId = active ? `reply:${active.id}` : draftKey;
  const messageKey = inspect ? `${draftId}:${inspect.session.id}:${picked?.rev}:${picked?.target.offset}` : draftId;
  const disabled = !online || busy || saving || !!agent.pending || !!scope?.error || !!active && (!currentDetail || !!error);
  const openNewThread = (thread: CommentThread, voice?: VoiceTurn) => {
    if (voice) {
      voice.created(thread.id);
      const body = drafts.read(messageKey);
      if (body) {
        drafts.write(messageKey.replace(draftId, `reply:${thread.id}`), body);
        drafts.write(messageKey, "");
      }
    }

    onCancelDraft();
    onSelect(thread);
  };

  const send = async (body: string, mentions: string[] = [], voice?: VoiceTurn) => {
    if (!chat || !scope || disabled || posting.current) throw new Error("Chat is unavailable.");

    const signal = voice?.signal;

    posting.current = true;
    setSaving(true);

    try {
      const thread = active ? await room.replyComment(active.id, body, mentions) :
        await room.createComment(draft ?? { pageId: chat.page.id, nodeId: null, x: 0, y: 0, unpinned: true }, body, mentions);

      if (signal?.aborted) return;

      if (!active) openNewThread(thread, voice);

      if (!active || activeThread.current === thread.id) storeDetail(thread);
      const reply = agent.run(thread, scope, signal);

      if (voice) return reply;
    } finally {
      posting.current = false;
      setSaving(false);
    }
  };

  const chatBox = chat && scope && <div className="comment-reply chat-box">
    {agent.pending && <div className="chat-progress" role="status"><IconSparkles aria-hidden />
      {providers[agent.pending.provider]} {agent.pending.id === active?.id ? "is working…" : "is working in another chat…"}
      <Button variant="secondary" size="sm" onClick={agent.stop}>Stop</Button>
    </div>}
    {failure && active && !agent.pending && <div className="chat-failure" role="alert">{failure.message}
      {!failure.element && !inspect && !!failure.explore === agent.exploring && failure.revision === active.revision && <Button variant="secondary" size="sm" disabled={disabled} onClick={() => void agent.run(active, failure.stateScope ?? scope)}>Retry</Button>}
    </div>}
    {inspect && <Suspense fallback={<p role="status">Opening inspector…</p>}>
      <Inspector inspect={inspect} room={room} onPick={setPicked} disabled={disabled}
        onApply={async () => {
          setBusy(true);
          try { await send("Update " + scope.label + " in this instance only."); }
          catch (e) { toast((e as Error).message, { tone: "error" }); }
          finally { setBusy(false); }
        }} />
    </Suspense>}
    <div className="chat-target">
      {pinned && <IconMapPin aria-hidden />}
      <span>{scope.error ?? (pinned && !inspect && !agent.exploring ? label(pinned) : scope.label)}</span>
      {!inspect && <Button type="button" size="sm" className="ml-auto" variant={agent.exploring ? "secondary" : "ghost"} disabled={saving || !!agent.pending} aria-pressed={agent.exploring} onClick={agent.toggleExplore}>Explore layouts</Button>}
      {draft && <Button variant="ghost" size="icon-sm" aria-label="Remove pin" onClick={onCancelDraft}><IconX aria-hidden /></Button>}
    </div>
    <div className="flex flex-wrap items-center gap-1 pb-2">
      <References fileId={chat.fileId} provider={agent.provider} disabled={saving || !!agent.pending} included={agent.included} change={agent.include} />
      <DraftMemory drafts={drafts} messageKey={messageKey} key={chat.fileId + chat.page.id} room={room} fileId={chat.fileId} pageId={chat.page.id}
        targets={scope.targets} />
      {agent.provider === "codex" && online && <Voice key={JSON.stringify([chat.fileId, chat.page.id, newConversation])}
        thread={active?.id} target={JSON.stringify([draft, scope, agent.included, agent.settings])} disabled={disabled || !!scope.element?.patch}
        send={(text, turn) => send(text, [], turn)} />}
    </div>
    {agent.included.length > 0 && <p className="mb-2 text-xs text-muted-foreground">{providers[agent.provider]} gets the selected notes and links. Supported screenshots are included. The CLI may retain them for later turns.</p>}
    <CommentComposer key={active?.id ?? draftKey} {...composer(messageKey)}
      label="Message" placeholder={scope.element?.patch ? "Apply or reset your preview to send a message." : agent.exploring ? "Describe the frame and constraints to keep…" : "Describe a change or ask a question…"} submit={scope.explore ? "Preview" : "Send"}
      disabled={disabled || !!scope.element?.patch}
      controls={<><NativeSelect aria-label="Agent" value={agent.provider} disabled={saving || !!agent.pending}
        onChange={e => agent.choose(e.target.value as Provider)}>
        {Object.entries(providers).map(([id, name]) => <NativeSelectOption key={id} value={id}>{name}</NativeSelectOption>)}
      </NativeSelect>
      <ChatOptions key={JSON.stringify([active?.id ?? draftKey, agent.provider])} fileId={chat.fileId} provider={agent.provider}
        settings={agent.settings} change={agent.configure} disabled={saving || !!agent.pending} />
</>}
      onSubmit={async (body, mentions) => { await send(body, mentions); }} />
  </div>;

  return <aside ref={panel} id="comments-panel" hidden={!open} className={`comments-panel panel${chat ? " chat-panel" : ""}`} aria-label={chat ? "Chat" : "Comments"} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") { e.preventDefault(); if (inspect) inspect.close(); else onClose(); } }} onPointerDown={(e) => e.stopPropagation()}>
    {open && <>
    <p className="sr-only" role="status">{announcement}</p>
    <header className="comments-heading">
      <h2>{chat ? showHistory ? "Chat history" : "Chat" : <>Comments <span className="comment-count" aria-label={`${openCount} open`}>{openCount}</span></>}</h2>
      <div className="flex gap-1 text-muted-foreground">
        {inspect ? <Button variant="secondary" size="sm" onClick={inspect.close}>Done inspecting</Button> : chat ? <>
          {!showHistory && <Button variant="ghost" size="icon-sm" title="Chat history" aria-label="Chat history" onClick={showList}><IconHistory aria-hidden /></Button>}
          <Button variant="ghost" size="icon-sm" title="Pin a chat" aria-label="Pin a chat here" onClick={onNew} disabled={!online}><IconMapPin aria-hidden /></Button>
          <Button variant="ghost" size="icon-sm" title="New chat" aria-label="New chat" onClick={newChat}><IconPlus aria-hidden /></Button>
        </> : <Button variant="ghost" size="icon-sm" aria-label="Add a comment" title="Add a comment (C)" onClick={onNew} disabled={!online}><IconPlus aria-hidden /></Button>}
        <Button variant="ghost" size="icon-sm" aria-label={chat ? "Close chat" : "Close comments"} onClick={onClose}><IconX aria-hidden /></Button>
      </div>
    </header>
    <div className="comments-rule" aria-hidden />
    </>}
    {inspect && !active ? <div className="grow" /> : chat && !active && !showHistory ? open && <div className="chat-start">
      <IconSparkles aria-hidden />
      <h3>{agent.exploring ? "Compare layouts" : scope?.targets.length ? "What would you like to change?" : "What would you like to design?"}</h3>
      <p>{agent.exploring ? "Select a frame to redesign it, or clear the selection for a new frame. Compare two or three options before applying one." : pinned ? "Describe what should change at the pin." : scope?.targets.length ? "Select a design to focus the chat, or work on the whole page." : "Describe a frame to create it here. Then keep refining it in this chat."}</p>
      <p>Messages are shared in this file. Your agent receives recent messages, design source and file memory{agent.exploring ? "." : ", and applies changes directly."} The CLI may keep drafts and references even after deletion.</p>
    </div> : draft && !active ? <div className="comment-draft">
      <p className="comment-location">{label(draft)}</p>
      <CommentComposer key={draftKey} {...composer(draftKey)} label="Your comment" placeholder="What could be better here?" submit="Post comment" disabled={!online} suggestionsBelow
        onSubmit={async (body, mentions) => { const thread = await room.createComment(draft, body, mentions); storeDetail(thread); onCancelDraft(); onSelect(thread); }} />
      <Button variant="ghost" size="sm" onClick={() => { drafts.write(draftKey, ""); onCancelDraft(); }}>Discard draft</Button>
      <p className="comment-hint">Type @ to tag a teammate; they’ll be notified. Your agent can read this feedback when you ask it to address comments.</p>
    </div> : active ? <>
      {open && <>
        <div className="comment-thread-toolbar">
          {chat ? <span className="chat-title">#{active.number} · {label(active.anchor)}</span> :
            <Button variant="ghost" size="lg" onClick={() => onSelect(null)}><IconArrowLeft aria-hidden />All comments</Button>}
          <div className="flex items-center gap-1">
            {currentDetail && mayDeleteThread(currentDetail.messages, viewer, owner) && <Button variant="ghost" size="icon-lg" aria-label={`Delete ${chat ? "chat" : "comment"} #${active.number}`}
              title={chat ? "Delete chat" : "Delete comment"} disabled={busy || !online || agent.pending?.id === active.id} onClick={() => void deleteThread(active, currentDetail)}><IconTrash aria-hidden /></Button>}
            <Button variant="secondary" size="lg" disabled={busy || !online || agent.pending?.id === active.id} onClick={() => void resolve(active)}>
              {active.resolvedAt ? <IconRefresh aria-hidden /> : <IconCheck aria-hidden />}{active.resolvedAt ? "Reopen" : "Resolve"}
            </Button>
          </div>
        </div>
        {!chat && <p className="comment-location">#{active.number} · {label(active.anchor)}</p>}
        <div className="comment-messages" role="log" ref={messages} aria-busy={!currentDetail && !error}>
          {error ? <div className="comment-load-error" role="alert"><p>{error}</p><Button variant="secondary" size="sm" onClick={() => setRetry((v) => v + 1)}>Try again</Button></div>
            : !currentDetail ? <p className="comment-hint" role="status">Loading conversation…</p>
            : currentDetail.messages.map((message, index) => <article className="comment-message" key={message.id}>
              <Avatar name={message.author.name} id={message.author.id} src={message.author.avatar} agent={message.author.agent} />
              <div className="comment-message-body">
                <div className="comment-author"><strong>{message.author.name}</strong><time dateTime={new Date(message.createdAt).toISOString()} title={new Date(message.createdAt).toLocaleString()}>{timeAgo(message.createdAt)}</time>
                  {index > 0 && mayDeleteMessage(message.author, viewer, owner) && <Button variant="ghost" size="icon-sm" className="comment-message-delete" aria-label={`Delete reply by ${message.author.name}`}
                    title="Delete reply" disabled={busy || !online || agent.pending?.id === active.id} onClick={() => void deleteReply(active, message.id)}><IconTrash aria-hidden /></Button>}
                </div>
                <p><MentionText body={message.body} mentions={message.mentions} userId={userId} /></p>
              {chat && inspection && message === currentDetail.messages.at(-1) && message.author.agent && <>
                {stateLink}
                {inspection.layout && <MemoryControl room={room} fileId={chat.fileId} pageId={chat.page.id} targets={[]} message="" layout={inspection.layout} />}
                {inspection.screenshot && <Button asChild size="sm" variant="link"><a download="sharpner-check.jpg" href={`data:image/jpeg;base64,${inspection.screenshot}`}>Screenshot</a></Button>}
                {inspection.draft && <Button asChild size="sm" variant="link"><a download="sharpner-draft.json" href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(inspection.draft))}`}>Download draft</a></Button>}
              </>}
            </div>
          </article>)}
        {active.resolvedAt !== null && <p className="comment-resolved"><IconCheck aria-hidden />Resolved by {active.resolvedBy?.name ?? "a member"}</p>}
      </div>
      </>}
      {!chat && <div className="comment-reply">
        <CommentComposer key={active.id} {...composer(`reply:${active.id}`)} label="Reply to comment" placeholder="Reply…" submit="Reply" disabled={!online}
          onSubmit={async (body, mentions) => {
            const next = await room.replyComment(active.id, body, mentions);
            if (activeThread.current === next.id) storeDetail(next);
          }} />
      </div>}
    </> : listing && <>
      <div className="comment-filters well" aria-label={chat ? "Filter chats" : "Filter comments"}>
        <Button variant={filter === "open" ? "secondary" : "ghost"} size="sm" aria-pressed={filter === "open"} onClick={() => setFilter("open")}>Open <span>{openCount}</span></Button>
        <Button variant={filter === "resolved" ? "secondary" : "ghost"} size="sm" aria-pressed={filter === "resolved"} onClick={() => setFilter("resolved")}>Resolved <span>{room.comments.size - openCount}</span></Button>
      </div>
      <div className="comment-list">
        {listedThreads.map((thread) => <div className="comment-card" key={thread.id}>
          <button className="comment-card-open" onClick={() => onSelect(thread)}>
            <Avatar id={thread.firstMessage.author.id} name={thread.firstMessage.author.name} src={thread.firstMessage.author.avatar} agent={thread.firstMessage.author.agent} />
            <span className="comment-card-text">
              <span className="comment-card-top"><strong>{thread.firstMessage.author.name}</strong><span>#{thread.number}</span></span>
              <span className="comment-card-body"><MentionText body={thread.firstMessage.body} mentions={thread.firstMessage.mentions} userId={userId} /></span>
              <span className="comment-card-meta">{chat && thread.chat && `${providers[thread.chat.provider]} · `}{label(thread.anchor)} · {timeAgo(thread.updatedAt)}{thread.messageCount > 1 && ` · ${thread.messageCount - 1} ${thread.messageCount === 2 ? "reply" : "replies"}`}</span>
            </span>
          </button>
          <Button variant="ghost" size="icon-sm" className="comment-card-resolve" disabled={busy || !online}
            aria-label={`${thread.resolvedAt ? "Reopen" : "Resolve"} comment ${thread.number}`} title={thread.resolvedAt ? "Reopen comment" : "Resolve comment"}
            onClick={() => void resolve(thread, true)}>
            {thread.resolvedAt ? <IconRefresh aria-hidden /> : <IconCheck aria-hidden />}
          </Button>
        </div>)}
        {listedThreads.length === 0 && <div className="comments-empty">
          <IconMessageCircle aria-hidden /><p>No {filter} {chat ? "chats" : "comments"}</p>
          {chat ? <Button variant="secondary" size="sm" onClick={newChat}>New chat</Button> : <>
          <span>{filter === "open" ? "Pin feedback anywhere on the canvas. Ask your agent to address it when you’re ready." : "Resolved conversations will stay here."}</span>
          {filter === "open" && <Button variant="secondary" size="sm" disabled={!online} onClick={onNew}>Add a comment</Button>}</>}
        </div>}
      </div>
    </>}
    {chatBox}
    {agent.review && <ExploreLayouts review={agent.review} opener={panel.current?.querySelector("textarea") ?? null} />}
    {open && !online && <p className="comment-offline" role="status">Reconnecting… Your draft is kept here.</p>}
  </aside>;
}

/** A message body with its tagged members highlighted; tags of the viewer stand out. */
function MentionText({ body, mentions, userId }: { body: string; mentions?: Actor[]; userId: string }) {
  return <>{mentionSegments(body, mentions).map((segment, i) => segment.mention
    ? <span key={i} className={`comment-mention${segment.mention.id === userId ? " self" : ""}`}>{segment.text}</span>
    : segment.text)}</>;
}

/**
 * Suggestions sit in the panel's flow, never floating, so no scrolling column or sheet can clip them: under the box
 * for a new comment, which starts at the top of the panel, and over it for a reply, which sits at the bottom.
 */
function CommentComposer({ controls, drafts, draftKey, room, open, label, placeholder, submit, disabled, onSubmit, suggestionsBelow = false }: {
  controls?: ReactNode; drafts: ReturnType<typeof createCommentDrafts>; draftKey: string; room: Room; open: boolean; label: string; placeholder: string; submit: string; disabled: boolean;
  onSubmit: (body: string, mentions: string[]) => Promise<void>; suggestionsBelow?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [caret, setCaret] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const body = useSyncExternalStore(drafts.subscribe, () => drafts.read(draftKey));
  const [members, setMembers] = useState<MentionableMember[] | null>(null);
  const typed = caret === null ? null : mentionQuery(body, caret);
  const suggesting = open && !!typed && typed.start !== dismissed;
  const query = suggesting ? typed?.query ?? null : null;
  const suggestions = useMemo(() => query !== null && members ? mentionSuggestions(members, query) : [], [members, query]);
  const choice = suggestions[Math.min(active, suggestions.length - 1)];

  useEffect(() => {
    if (!suggesting || members) return;
    let current = true;
    room.members().then((list) => { if (current) setMembers(list); }).catch(() => {});
    return () => { current = false; };
  }, [room, suggesting, members]);

  const track = (element: HTMLTextAreaElement) => setCaret(element.selectionStart === element.selectionEnd ? element.selectionStart : null);
  const pick = (member: MentionableMember) => {
    if (!typed || caret === null) return;
    const next = insertMention(body, caret, typed.start, member.name);
    drafts.write(draftKey, next.text);
    setCaret(next.caret); setActive(0);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(next.caret, next.caret); });
  };
  const post = async () => {
    if (!body.trim() || busy || disabled) return;
    setBusy(true);
    try {
      const mentions = body.includes("@") ? mentionsIn(body, members ?? await room.members().catch(() => [])).map((member) => member.id) : [];
      await onSubmit(body.trim(), mentions);
      if (drafts.read(draftKey) === body) drafts.write(draftKey, "");
      if (controls) input.current?.focus({ preventScroll: true });
    }
    catch (e) { toast((e as Error).message, { tone: "error" }); }
    finally { setBusy(false); }
  };
  const list = suggestions.length > 0 && <ul id={listId} role="listbox" className="mention-suggestions floaty" aria-label="Tag a teammate">
      {suggestions.map((member) => <li key={member.id} id={`${listId}-${member.id}`} role="option" aria-selected={member === choice}
        className="mention-option" onPointerDown={(e) => { e.preventDefault(); pick(member); }} onPointerEnter={() => setActive(suggestions.indexOf(member))}>
        <Avatar id={member.id} name={member.name} src={member.avatar} />
        <span><strong>{member.name}</strong>{member.login && member.login !== member.name && <small>@{member.login}</small>}</span>
      </li>)}
    </ul>;
  return <form className="comment-composer" onSubmit={(e) => { e.preventDefault(); void post(); }}>
    {!suggestionsBelow && list}
    <Textarea ref={input} aria-label={label} placeholder={placeholder} value={body} maxLength={MAX_COMMENT_BODY} readOnly={busy} autoFocus
      role="combobox" aria-autocomplete="list" aria-expanded={suggestions.length > 0} aria-controls={suggestions.length ? listId : undefined}
      aria-activedescendant={choice ? `${listId}-${choice.id}` : undefined}
      onChange={(e) => { drafts.write(draftKey, e.target.value); track(e.target); setActive(0); }}
      onSelect={(e) => track(e.currentTarget)} onBlur={() => setCaret(null)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (choice) {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => (Math.min(i, suggestions.length - 1) + (e.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length);
            return;
          }
          if ((e.key === "Enter" || e.key === "Tab") && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); pick(choice); return; }
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setDismissed(typed!.start); return; }
        }
        if ((controls ? !e.shiftKey : e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); void post(); }
      }} />
    {suggestionsBelow && list}
    <div className="comment-composer-actions">{controls ?? <span>{body.length > MAX_COMMENT_BODY - 500 ? `${body.length}/${MAX_COMMENT_BODY}` : "@ to tag · ⌘ / Ctrl + Enter to post"}</span>}
      <Button type="submit" size="sm" disabled={disabled || busy || !body.trim()}>{busy ? "Posting…" : submit}</Button>
    </div>
  </form>;
}

function DraftMemory({ drafts, messageKey, ...props }: Omit<React.ComponentProps<typeof MemoryControl>, "message"> & {
  drafts: ReturnType<typeof createCommentDrafts>; messageKey: string;
}) {
  const message = useSyncExternalStore(drafts.subscribe, () => drafts.read(messageKey));
  return <MemoryControl {...props} message={message} />;
}

function createCommentDrafts() {
  const bodies = new Map<string, string>();
  const changes = new EventTarget();
  return {
    read: (key: string) => bodies.get(key) ?? "",
    write: (key: string, body: string) => {
      if (body) bodies.set(key, body); else bodies.delete(key);
      changes.dispatchEvent(new Event("change"));
    },
    subscribe: (listener: () => void) => {
      changes.addEventListener("change", listener);
      return () => changes.removeEventListener("change", listener);
    },
  };
}
