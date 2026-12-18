import { memo } from "react";
import { AlertCircle } from "lucide-react";
import type { ChatMessage } from "../lib/types";
import { timeLabel } from "../lib/format";
import { Logo } from "./Logo";
import { Markdown } from "./Markdown";

interface Props {
  message: ChatMessage;
  streaming: boolean;
}

export const MessageItem = memo(function MessageItem({
  message,
  streaming,
}: Props) {
  const isUser = message.role === "user";

  if (isUser) {
    return (
      <article className="message message-user">
        <div className="user-bubble markdown-scope">
          <Markdown>{message.content}</Markdown>
        </div>
        <div className="message-caption">You · {timeLabel(message.createdAt)}</div>
      </article>
    );
  }

  return (
    <article className={`message message-assistant ${streaming ? "is-streaming" : ""}`}>
      <div className="message-head">
        <span className="avatar">
          <Logo size={22} />
        </span>
        <span className="message-author">RigChat</span>
        <span className="message-time">{timeLabel(message.createdAt)}</span>
      </div>

      <div className="assistant-body">
        {message.content ? (
          <Markdown>{message.content}</Markdown>
        ) : streaming ? (
          <div className="thinking" aria-label="RigChat is thinking">
            <span />
            <span />
            <span />
          </div>
        ) : null}

        {streaming && message.content ? <span className="caret" /> : null}

        {message.error ? (
          <div className="message-error" role="alert">
            <AlertCircle size={15} />
            <div>
              <strong>Request failed</strong>
              <p>{message.error}</p>
            </div>
          </div>
        ) : null}

        {message.status === "cancelled" ? (
          <div className="message-note">Stopped by you</div>
        ) : null}
      </div>
    </article>
  );
});
