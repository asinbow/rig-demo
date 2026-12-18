import { useMemo, useState } from "react";
import { Plus, Search, Trash2 } from "lucide-react";
import type { Session } from "../lib/types";
import { groupSessions, relativeDay } from "../lib/format";
import { Logo } from "./Logo";

interface Props {
  sessions: Session[];
  activeId: string;
  streamingSessionId: string | null;
  isPreview: boolean;
  open: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
}

export function Sidebar({
  sessions,
  activeId,
  streamingSessionId,
  isPreview,
  open,
  onSelect,
  onNew,
  onDelete,
}: Props) {
  const [query, setQuery] = useState("");

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = needle
      ? sessions.filter((session) =>
          session.title.toLowerCase().includes(needle),
        )
      : sessions;
    return groupSessions(filtered);
  }, [sessions, query]);

  return (
    <aside className={`sidebar ${open ? "open" : ""}`}>
      <div className="brand">
        <Logo size={28} className="brand-mark" />
        <div className="brand-name">RigChat</div>
        <span className="brand-badge">beta</span>
      </div>

      <button type="button" className="new-chat" onClick={onNew}>
        <Plus size={16} />
        New chat
      </button>

      <label className="search-box">
        <Search size={14} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search chats"
          aria-label="Search chats"
        />
      </label>

      <nav className="session-list" aria-label="Chat history">
        {groups.length === 0 ? (
          <div className="session-empty">No chats found</div>
        ) : (
          groups.map((group) => (
            <div key={group.label} className="session-group">
              <div className="group-label">{group.label}</div>
              {group.sessions.map((session) => {
                const streaming = session.id === streamingSessionId;
                return (
                  <div
                    key={session.id}
                    className={`session-item ${
                      session.id === activeId ? "active" : ""
                    }`}
                  >
                    <button
                      type="button"
                      className="session-main"
                      onClick={() => onSelect(session.id)}
                    >
                      <span className="session-title">{session.title}</span>
                      <span className="session-meta">
                        {streaming ? (
                          <span className="streaming-dot" title="Streaming" />
                        ) : null}
                        {streaming ? "Streaming…" : relativeDay(session.updatedAt)}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="session-delete"
                      onClick={() => onDelete(session.id)}
                      title="Delete chat"
                      aria-label={`Delete ${session.title}`}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          ))
        )}
      </nav>

      <div className="sidebar-footer">
        <span className={`sidebar-status ${isPreview ? "preview" : "live"}`} />
        {isPreview ? "Preview mode · mock replies" : "Gemini · local history"}
      </div>
    </aside>
  );
}
