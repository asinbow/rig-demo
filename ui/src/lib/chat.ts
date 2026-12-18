import { Channel, invoke } from "@tauri-apps/api/core";
import type { ChatMessage } from "./types";

export type ChatEvent =
  | { type: "delta"; text: string }
  | { type: "done" }
  | { type: "error"; message: string };

export interface StreamOptions {
  runId: string;
  messages: Pick<ChatMessage, "role" | "content">[];
  model: string;
  signal: { cancelled: boolean };
  onEvent: (event: ChatEvent) => void;
}

export const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function streamChat(options: StreamOptions): Promise<void> {
  if (!isTauri) {
    await mockStream(options);
    return;
  }

  const channel = new Channel<ChatEvent>();
  channel.onmessage = (event) => {
    if (!options.signal.cancelled) options.onEvent(event);
  };

  try {
    await invoke("stream_chat", {
      runId: options.runId,
      request: {
        messages: options.messages,
        model: options.model,
      },
      onEvent: channel,
    });
  } catch (error) {
    options.onEvent({
      type: "error",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function cancelChat(runId: string): Promise<void> {
  if (!isTauri) return;
  try {
    await invoke("cancel_chat", { runId });
  } catch {
    // The run may already be finished; cancellation is best-effort.
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mockReply(prompt: string): string {
  return [
    "You are in **preview mode** — the UI is running in a browser, so this reply is mocked.",
    "",
    "### You said",
    "",
    `> ${prompt.replace(/\n/g, "\n> ")}`,
    "",
    "### What this page supports",
    "",
    "- **Markdown** in the composer and in the conversation",
    "- Fenced code blocks with language labels and a copy button",
    "- Tables, blockquotes, task lists, and inline `code`",
    "- Streaming text, stop and regenerate-friendly message states",
    "",
    "```rust",
    "use rig::prelude::*;",
    "",
    "#[tokio::main]",
    "async fn main() -> anyhow::Result<()> {",
    '    let model = rig::providers::gemini::Gemini::from_env()?',
    '        .completion("gemini-3.5-flash-lite");',
    "",
    '    println!("{}", model.call("Hello!").await?.text());',
    "    Ok(())",
    "}",
    "```",
    "",
    "| Piece | Status |",
    "| --- | --- |",
    "| Chat shell | done |",
    "| Markdown rendering | done |",
    "| Local history | done (localStorage) |",
    "| Live Gemini streaming | runs when launched with Tauri |",
    "",
    "> Start the desktop app with `npm run tauri dev` and a `GEMINI_API_KEY` to get a real model reply.",
  ].join("\n");
}

async function mockStream(options: StreamOptions): Promise<void> {
  const text = mockReply(
    options.messages
      .filter((message) => message.role === "user")
      .at(-1)?.content ?? "",
  );
  const chunks = text.match(/\S+\s*/g) ?? [text];

  for (const chunk of chunks) {
    if (options.signal.cancelled) return;
    await sleep(14);
    options.onEvent({ type: "delta", text: chunk });
  }

  if (!options.signal.cancelled) options.onEvent({ type: "done" });
}
