import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Paperclip, Square } from "lucide-react";
import { Prec } from "@codemirror/state";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import {
  AtomicCodeMirrorEditor,
  type AtomicCodeMirrorEditorHandle,
} from "@atomic-editor/editor";
import "@atomic-editor/editor/styles.css";
import { MODELS } from "../lib/types";

interface Props {
  sessionId: string;
  value: string;
  onChange: (value: string) => void;
  onSend: (markdown: string) => void;
  onStop: () => void;
  streaming: boolean;
  busyElsewhere: boolean;
  model: string;
  onModelChange: (model: string) => void;
}

export function Composer({
  sessionId,
  value,
  onChange,
  onSend,
  onStop,
  streaming,
  busyElsewhere,
  model,
  onModelChange,
}: Props) {
  const editor = useRef<AtomicCodeMirrorEditorHandle | null>(null);
  // Bumped whenever the draft changes from the outside (a suggestion, a
  // send, a session switch). Atomic Editor owns the document after mount,
  // so switching documents requires a remount.
  const [documentEpoch, setDocumentEpoch] = useState(0);
  const lastEmitted = useRef(value);
  const sendRef = useRef<() => void>(() => {});

  const canSend = value.trim().length > 0 && !streaming && !busyElsewhere;

  sendRef.current = () => {
    const markdown = editor.current?.getMarkdown() ?? value;
    if (!markdown.trim() || streaming || busyElsewhere) return;
    onSend(markdown);
  };

  useEffect(() => {
    if (value !== lastEmitted.current) {
      lastEmitted.current = value;
      setDocumentEpoch((epoch) => epoch + 1);
    }
  }, [value]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => editor.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [documentEpoch]);

  const extensions = useMemo(
    () => [
      // Keep the composer literal. Atomic Editor pairs brackets and
      // emphasis markers for prose; in a chat box that turns a fast
      // `**bold**` into stray trailing markers. We insert these marks
      // exactly as typed and let the inline preview do the formatting.
      Prec.highest(
        EditorView.inputHandler.of((view, from, to, text) => {
          if (
            text !== "*" &&
            text !== "_" &&
            text !== "`" &&
            text !== "["
          ) {
            return false;
          }
          view.dispatch({
            changes: { from, to, insert: text },
            selection: { anchor: from + text.length },
            userEvent: "input.type",
          });
          return true;
        }),
      ),
      Prec.highest(
        keymap.of([
          {
            key: "Enter",
            run: (view) => {
              if (view.composing) return false;
              sendRef.current();
              return true;
            },
          },
          {
            key: "Mod-Enter",
            run: (view) => {
              if (view.composing) return false;
              sendRef.current();
              return true;
            },
          },
        ]),
      ),
      placeholder("Ask anything, / for commands, @ for context…"),
    ],
    [],
  );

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
        <div className="composer-editor">
          <AtomicCodeMirrorEditor
            documentId={`${sessionId}:${documentEpoch}`}
            markdownSource={value}
            editorHandleRef={editor}
            readOnly={busyElsewhere}
            extensions={extensions}
            onMarkdownChange={(markdown) => {
              lastEmitted.current = markdown;
              onChange(markdown);
            }}
            onLinkClick={(url) => {
              window.open(url, "_blank", "noopener,noreferrer");
            }}
          />
        </div>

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
              onClick={() => sendRef.current()}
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
        Enter to send · Shift+Enter for a newline · Markdown rendered inline
      </div>
    </div>
  );
}
