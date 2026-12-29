import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { IconMicrophone, IconMicrophoneOff } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { MAX_COMMENT_BODY } from "../shared/comments";
import {
  BrowserSpeech,
  browserVoice,
  codexVoice,
  voiceError,
  VoiceUnavailable,
} from "./voice-input";

type Session = {
  controller: AbortController;
  browser: boolean;
};

export type VoiceTurn = {
  signal: AbortSignal;
  created: (thread: string) => void;
};

type Props = {
  thread?: string;
  target: string;
  disabled: boolean;
  send: (text: string, turn: VoiceTurn) => Promise<string | undefined>;
};

function useVoice({ thread, target, disabled, send }: Props) {
  const [session, setSession] = useState<Session | null>(null);
  const [muted, setMuted] = useState(false);
  const [phase, setPhase] = useState("Connecting…");
  const [notice, setNotice] = useState("");
  const [fallback, setFallback] = useState(false);
  const [working, setWorking] = useState(false);
  const [reply, setReply] = useState("");

  const latest = useRef(send);
  const conversation = useRef(thread);

  function end(message = "", offerBrowser = false) {
    session?.controller.abort();
    setSession(null);
    setWorking(false);
    setMuted(false);
    setReply("");
    setNotice(
      offerBrowser && !BrowserSpeech ? message + " Browser speech is unavailable here." : message,
    );
    setFallback(offerBrowser && !!BrowserSpeech);
  }

  function start(browser: boolean) {
    setNotice("");
    setFallback(false);
    conversation.current = thread;
    setSession({ controller: new AbortController(), browser });
  }

  useLayoutEffect(() => {
    latest.current = send;

    if (session && conversation.current !== thread) end();
  });

  useLayoutEffect(() => {
    if (!session) return;

    const hide = () => end();
    const timeout = setTimeout(() => end("Voice timed out."), 5 * 60_000);

    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", hide);

    return () => {
      session.controller.abort();
      clearTimeout(timeout);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [session]);

  useLayoutEffect(() => {
    if (!session || session.controller.signal.aborted || disabled || working || reply || muted)
      return;

    const capture = new AbortController();
    const signal = AbortSignal.any([capture.signal, session.controller.signal]);
    const listen = session.browser ? browserVoice : codexVoice;

    setPhase("Connecting…");
    void listen(signal, () => {
      if (!signal.aborted) setPhase("Listening");
    }).then(
      async (text) => {
        if (signal.aborted) return;

        capture.abort();

        if (!text || text.length > MAX_COMMENT_BODY) return end("Try a shorter message.");

        setWorking(true);

        try {
          const summary = await latest.current(text, {
            signal: session.controller.signal,
            created: (id) => {
              conversation.current = id;
            },
          });

          if (session.controller.signal.aborted) return;

          setWorking(false);

          if (!summary) return end();

          setReply(summary);
        } catch (error) {
          if (!session.controller.signal.aborted) end((error as Error).message);
        }
      },
      (error) => {
        if (!signal.aborted) end(voiceError(error), error instanceof VoiceUnavailable);
      },
    );

    return () => capture.abort();
  }, [session, disabled, working, reply, muted, target]);

  const skip = () => setReply("");

  usePlayback(reply, session, skip, end);

  return {
    session,
    start,
    end,
    notice,
    fallback,
    muted,
    setMuted,
    reply,
    skip,
    statusText: reply ? "Speaking" : muted ? "Muted" : working || disabled ? "Paused" : phase,
  };
}

function usePlayback(
  reply: string,
  session: Session | null,
  finished: () => void,
  end: (message: string) => void,
) {
  useLayoutEffect(() => {
    if (!reply || !session || session.controller.signal.aborted) return;

    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance)
      return end("Speech playback is unavailable. Read the reply in Chat.");

    let current = true;
    const speech = new SpeechSynthesisUtterance(reply);

    speech.onend = () => {
      if (current) finished();
    };

    speech.onerror = () => {
      if (current) end("Couldn’t play the reply. Read it in Chat.");
    };

    window.speechSynthesis.speak(speech);

    return () => {
      current = false;
      window.speechSynthesis.cancel();
    };
  }, [reply, session]);
}

export function Voice(props: Props): ReactElement {
  const { disabled } = props;
  const { session, start, end, notice, fallback, muted, setMuted, reply, skip, statusText } =
    useVoice(props);
  const mic = useRef<HTMLButtonElement>(null);
  const mute = useRef<HTMLButtonElement>(null);
  const restore = () => {
    end();
    requestAnimationFrame(() => mic.current?.focus());
  };

  if (!session)
    return (
      <>
        {notice && (
          <div role="status" className="basis-full text-xs text-muted-foreground">
            {notice}{" "}
            {fallback && (
              <>
                Browser speech may send audio to your browser’s speech service. Final transcripts go
                to Codex and are saved in Chat.
              </>
            )}
          </div>
        )}
        {fallback ? (
          <div className="flex items-center gap-1 basis-full text-xs text-muted-foreground">
            <Button
              autoFocus
              variant="secondary"
              size="sm"
              disabled={disabled}
              onClick={() => start(true)}
            >
              Use browser speech
            </Button>
            <Button variant="ghost" size="sm" onClick={restore}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button
            ref={mic}
            variant="ghost"
            size="sm"
            disabled={disabled}
            aria-label="Start Codex voice"
            title="Send microphone audio to Codex and post transcripts to Chat"
            onClick={() => start(false)}
          >
            <IconMicrophone aria-hidden />
            Voice
          </Button>
        )}
      </>
    );

  return (
    <div className="flex items-center gap-1 basis-full text-xs text-muted-foreground">
      <span role="status" className="flex-1 min-w-0">
        {session.browser ? "Browser" : "Codex"} · {statusText}
      </span>
      {reply && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            mute.current?.focus();
            skip();
          }}
        >
          Skip
        </Button>
      )}
      <Button
        ref={mute}
        autoFocus
        variant="ghost"
        size="sm"
        aria-pressed={muted}
        onClick={() => setMuted(!muted)}
      >
        {muted ? <IconMicrophoneOff aria-hidden /> : <IconMicrophone aria-hidden />}
        {muted ? "Unmute" : "Mute"}
      </Button>
      <Button variant="secondary" size="sm" onClick={restore}>
        End
      </Button>
    </div>
  );
}
