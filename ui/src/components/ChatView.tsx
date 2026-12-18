import { useEffect, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import type { Session } from "../lib/types";
import { MessageItem } from "./MessageItem";
import { Logo } from "./Logo";

const SUGGESTIONS = [
  "Explain the architecture of this repository",
  "Write a Rust function that retries with backoff",
  "Draft a release checklist for a desktop app",
  "Compare SQLite and Postgres for local RAG",
];

interface Props {
  session: Session;
  streamingMessageId: string | null;
  onSuggestion: (text: string) => void;
}

export function ChatView({ session, streamingMessageId, onSuggestion }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);

  const scrollToBottom = (smooth = false) => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTo({
      top: node.scrollHeight,
      behavior: smooth ? "smooth" : "auto",
    });
  };

  useEffect(() => {
    setPinned(true);
    scrollToBottom(false);
  }, [session.id]);

  useEffect(() => {
    if (pinned) scrollToBottom(false);
  }, [session.messages, streamingMessageId, pinned]);

  // A new run always jumps back to the live edge, even if the user had
  // scrolled up before pressing Enter.
  useEffect(() => {
    if (!streamingMessageId) return;
    setPinned(true);
    requestAnimationFrame(() => scrollToBottom(false));
  }, [streamingMessageId]);

  const onScroll = () => {
    const node = scrollRef.current;
    if (!node) return;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    setPinned(distance < 120);
  };

  return (
    <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
      <div className="chat-inner">
        {session.messages.length === 0 ? (
          <div className="empty-state">
            <div className="empty-mark">
              <Logo size={44} />
            </div>
            <h1>What are we building?</h1>
            <p>
              Chat with Gemini through Rig. Write Markdown, get readable answers,
              keep the history local.
            </p>
            <div className="suggestions">
              {SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  className="suggestion"
                  onClick={() => onSuggestion(suggestion)}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        ) : (
          session.messages.map((message) => (
            <MessageItem
              key={message.id}
              message={message}
              streaming={message.id === streamingMessageId}
            />
          ))
        )}
      </div>

      {!pinned && session.messages.length > 0 ? (
        <div className="jump-latest-wrap">
          <button
            type="button"
            className="jump-latest"
            onClick={() => {
              setPinned(true);
              scrollToBottom(true);
            }}
            aria-label="Jump to latest"
          >
            <ArrowDown size={16} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
