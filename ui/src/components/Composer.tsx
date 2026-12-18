import { useEffect, useRef, useState } from "react";
import { ArrowUp, Paperclip, Square } from "lucide-react";
import { MODELS } from "../lib/types";
import { Markdown } from "./Markdown";

interface Props {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  streaming: boolean;
  busyElsewhere: boolean;
  model: string;
  onModelChange: (model: string) => void;
}

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  streaming,
  busyElsewhere,
  model,
  onModelChange,
}: Props) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [preview, setPreview] = useState(false);

  useEffect(() => {
    const node = textareaRef.current;
    if (!node) return;
    node.style.height = "0px";
    node.style.height = `${Math.min(node.scrollHeight, 220)}px`;
  }, [value, preview]);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  const canSend = value.trim().length > 0 && !streaming && !busyElsewhere;

  const send = () => {
    if (!canSend) return;
    onSend();
    setPreview(false);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const options = MODELS.some((option) => option.id === model)
    ? MODELS
    : [{ id: model, label: model }, ...MODELS];

  return (
    <div className="composer-wrap">
      <div
        className={`composer ${streaming ? "is-streaming" : ""} ${
          busyElsewhere ? "is-locked" : ""
        }`}
      >
        <div className="composer-tabs">
          <button
            type="button"
            className={`composer-tab ${!preview ? "active" : ""}`}
            onClick={() => setPreview(false)}
          >
            Write
          </button>
          <button
            type="button"
            className={`composer-tab ${preview ? "active" : ""}`}
            onClick={() => setPreview(true)}
            disabled={!value.trim()}
          >
            Preview
          </button>
          <span className="composer-tab-hint">Markdown</span>
        </div>

        {preview ? (
          <div className="composer-preview">
            <Markdown>{value || "*Nothing to preview yet.*"}</Markdown>
          </div>
        ) : (
          <textarea
            ref={textareaRef}
            rows={1}
            value={value}
            disabled={busyElsewhere}
            placeholder={
              busyElsewhere
                ? "A reply is streaming in another chat…"
                : "Ask anything, / for commands, @ for context…"
            }
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                send();
              }
            }}
            aria-label="Message"
          />
        )}

        <div className="composer-bar">
          <button
            type="button"
            className="icon-button"
            title="Attachments arrive with the tools milestone"
            aria-label="Attach a file"
            disabled
          >
            <Paperclip size={16} />
          </button>

          <label className="model-picker">
            <span className="model-dot" aria-hidden="true" />
            <select
              value={model}
              onChange={(event) => onModelChange(event.target.value)}
              aria-label="Model"
            >
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          {streaming ? (
            <button
              type="button"
              className="send-button stop"
              onClick={onStop}
              title="Stop generating"
              aria-label="Stop generating"
            >
              <Square size={14} fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              className="send-button"
              onClick={send}
              disabled={!canSend}
              title="Send (Enter)"
              aria-label="Send message"
            >
              <ArrowUp size={18} />
            </button>
          )}
        </div>
      </div>
      <div className="composer-hint">
        Enter to send · Shift+Enter for a newline · Markdown supported
      </div>
    </div>
  );
}
