import { api } from "./api";

export class VoiceUnavailable extends Error {}

type Listening = () => void;

export async function codexVoice(signal: AbortSignal, listening: Listening): Promise<string> {
  const response = await fetch("/api/agent/voice", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ start: true }),
    signal,
  });

  if (response.status === 409) throw new Error("Another microphone is active. Try again shortly.");

  if (!response.ok || !response.body) throw new VoiceUnavailable("Codex voice is unavailable.");

  signal.throwIfAborted();
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let failure: Error | undefined;

  while (true) {
    const { value, done } = await reader.read();

    if (done) throw failure ?? new Error("Voice disconnected.");

    buffer += value;
    let newline;

    while ((newline = buffer.indexOf("\n")) !== -1) {
      const event = JSON.parse(buffer.slice(0, newline));

      buffer = buffer.slice(newline + 1);

      if (event.error) throw new VoiceUnavailable(event.error);

      if (event.session) {
        signal.throwIfAborted();
        await microphone(event.session, signal, (error) => {
          failure = error;
          void reader.cancel().catch(() => {});
        });
        listening();
      } else if (event.text) return event.text;
    }
  }
}

async function microphone(
  session: string,
  signal: AbortSignal,
  disconnected: (error: Error) => void,
) {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode)
    throw new VoiceUnavailable("This browser can’t stream audio to Codex.");

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true },
  });
  const stop = () => stream.getTracks().forEach((track) => track.stop());

  if (signal.aborted) {
    stop();
    signal.throwIfAborted();
  }

  signal.addEventListener("abort", stop, { once: true });

  for (const track of stream.getTracks())
    track.onended = () => disconnected(new Error("Microphone disconnected."));

  const context = new AudioContext({ sampleRate: 24000 });

  signal.addEventListener("abort", () => void context.close(), { once: true });
  await context.audioWorklet.addModule(new URL("./voice-processor.js", import.meta.url));
  await context.resume();
  signal.throwIfAborted();
  const processor = new AudioWorkletNode(context, "microphone");

  processor.onprocessorerror = () => disconnected(new Error("Audio capture stopped."));
  context.createMediaStreamSource(stream).connect(processor).connect(context.destination);
  let sending = false;

  processor.port.onmessage = async ({ data }: MessageEvent<Int16Array>) => {
    if (signal.aborted) return;

    if (sending) return disconnected(new Error("Voice connection too slow."));

    sending = true;

    try {
      const audio = btoa(String.fromCharCode(...new Uint8Array(data.buffer)));

      await api("/agent/voice", { method: "POST", signal, json: { session, audio } });
    } catch (error) {
      disconnected(error as Error);
    } finally {
      sending = false;
    }
  };
}

type RecognitionResult = { results: SpeechRecognitionResultList };
type RecognitionError = { error: string };
type Recognition = {
  onstart: Listening;
  onresult: (event: RecognitionResult) => void;
  onerror: (event: RecognitionError) => void;
  onend: () => void;
  start: () => void;
  abort: () => void;
};
type SpeechWindow = {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};
const speech = globalThis as SpeechWindow;

export const BrowserSpeech = speech.SpeechRecognition ?? speech.webkitSpeechRecognition;

export async function browserVoice(signal: AbortSignal, listening: Listening): Promise<string> {
  if (!BrowserSpeech) throw new Error("This browser doesn’t support speech recognition.");

  const recognition = new BrowserSpeech();

  return new Promise((resolve, reject) => {
    recognition.onstart = listening;
    recognition.onresult = ({ results }) => {
      const result = results[0];

      if (result?.isFinal) resolve(result[0].transcript.trim());
    };

    recognition.onerror = ({ error }) => reject(new Error(error));
    recognition.onend = () => reject(new Error("No speech detected. Try again."));
    signal.addEventListener("abort", () => recognition.abort(), { once: true });
    recognition.start();
  });
}

export function voiceError(error: Error): string {
  if (
    error.name === "NotAllowedError" ||
    error.message === "not-allowed" ||
    error.message === "service-not-allowed"
  )
    return "Allow microphone access and try again.";

  if (
    error.name === "NotFoundError" ||
    error.name === "NotReadableError" ||
    error.message === "audio-capture"
  )
    return "No microphone available. Check the device and try again.";

  if (error.message === "network")
    return "Browser speech couldn’t connect. Check your connection or type instead.";

  return error.message;
}
