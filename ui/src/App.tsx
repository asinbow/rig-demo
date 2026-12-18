import { useEffect, useRef, useState } from "react";
import { Menu, Sparkles } from "lucide-react";
import { ChatView } from "./components/ChatView";
import { Composer } from "./components/Composer";
import { Sidebar } from "./components/Sidebar";
import { cancelChat, isTauri, streamChat } from "./lib/chat";
import { suggestTitle } from "./lib/format";
import {
  createSession,
  loadBootstrap,
  newId,
  saveActiveId,
  saveModel,
  saveSessions,
} from "./lib/storage";
import { MODELS, type ChatMessage, type Session } from "./lib/types";

const BOOT = loadBootstrap();

interface Streaming {
  runId: string;
  sessionId: string;
  messageId: string;
  signal: { cancelled: boolean };
}

function modelLabel(model: string): string {
  return MODELS.find((option) => option.id === model)?.label ?? model;
}

export default function App() {
  const [sessions, setSessions] = useState<Session[]>(BOOT.sessions);
  const [activeId, setActiveId] = useState(BOOT.activeId);
  const [lastModel, setLastModel] = useState(BOOT.model);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState<Streaming | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const streamingRef = useRef<Streaming | null>(null);

  const activeSession = sessions.find((session) => session.id === activeId) ?? sessions[0];
  const streamingHere =
    streaming && activeSession && streaming.sessionId === activeSession.id
      ? streaming
      : null;
  const busyElsewhere = Boolean(streaming && activeSession && streaming.sessionId !== activeSession.id);

  useEffect(() => {
    const timer = window.setTimeout(() => saveSessions(sessions), 250);
    return () => window.clearTimeout(timer);
  }, [sessions]);

  useEffect(() => {
    const flush = () => saveSessions(sessions);
    window.addEventListener("beforeunload", flush);
    return () => window.removeEventListener("beforeunload", flush);
  }, [sessions]);

  useEffect(() => {
    saveActiveId(activeId);
  }, [activeId]);

  useEffect(() => {
    saveModel(lastModel);
  }, [lastModel]);

  const updateMessage = (
    sessionId: string,
    messageId: string,
    update: (message: ChatMessage) => ChatMessage,
  ) => {
    setSessions((previous) =>
      previous.map((session) =>
        session.id === sessionId
          ? {
              ...session,
              updatedAt: Date.now(),
              messages: session.messages.map((message) =>
                message.id === messageId ? update(message) : message,
              ),
            }
          : session,
      ),
    );
  };

  const finishRun = (run: Streaming) => {
    if (streamingRef.current?.runId === run.runId) {
      streamingRef.current = null;
      setStreaming(null);
    }
  };

  const send = async (textOverride?: string) => {
    const text = (textOverride ?? draft).trim();
    if (!text || !activeSession || streaming) return;

    const now = Date.now();
    const userMessage: ChatMessage = {
      id: newId(),
      role: "user",
      content: text,
      createdAt: now,
      status: "complete",
    };
    const assistantMessage: ChatMessage = {
      id: newId(),
      role: "assistant",
      content: "",
      createdAt: now,
      status: "streaming",
    };

    const title =
      activeSession.title === "New chat" ? suggestTitle(text) : activeSession.title;
    const requestMessages = [...activeSession.messages, userMessage].map(
      ({ role, content }) => ({ role, content }),
    );

    setSessions((previous) =>
      previous.map((session) =>
        session.id === activeSession.id
          ? {
              ...session,
              title,
              updatedAt: now,
              messages: [...session.messages, userMessage, assistantMessage],
            }
          : session,
      ),
    );
    setDraft("");
    setLastModel(activeSession.model);

    const run: Streaming = {
      runId: newId(),
      sessionId: activeSession.id,
      messageId: assistantMessage.id,
      signal: { cancelled: false },
    };
    streamingRef.current = run;
    setStreaming(run);

    let finished = false;

    await streamChat({
      runId: run.runId,
      messages: requestMessages,
      model: activeSession.model,
      signal: run.signal,
      onEvent: (event) => {
        if (run.signal.cancelled) return;

        if (event.type === "delta") {
          updateMessage(run.sessionId, run.messageId, (message) => ({
            ...message,
            content: message.content + event.text,
          }));
          return;
        }

        if (event.type === "done") {
          finished = true;
          updateMessage(run.sessionId, run.messageId, (message) => ({
            ...message,
            status: "complete",
          }));
          finishRun(run);
          return;
        }

        finished = true;
        updateMessage(run.sessionId, run.messageId, (message) => ({
          ...message,
          status: "error",
          error: event.message,
        }));
        finishRun(run);
      },
    });

    // The command may resolve without a final event (for example if the
    // window closed or the stream ended early). Do not leave a caret forever.
    if (!finished && !run.signal.cancelled) {
      updateMessage(run.sessionId, run.messageId, (message) =>
        message.status === "streaming"
          ? { ...message, status: "complete" }
          : message,
      );
      finishRun(run);
    }
  };

  const stop = () => {
    const run = streamingRef.current;
    if (!run) return;
    run.signal.cancelled = true;
    void cancelChat(run.runId);
    updateMessage(run.sessionId, run.messageId, (message) => ({
      ...message,
      status: "cancelled",
    }));
    streamingRef.current = null;
    setStreaming(null);
  };

  const newChat = () => {
    const session = createSession(lastModel);
    setSessions((previous) => [session, ...previous]);
    setActiveId(session.id);
    setDraft("");
    setSidebarOpen(false);
  };

  const removeChat = (id: string) => {
    if (!window.confirm("Delete this chat? This cannot be undone.")) return;

    if (streamingRef.current?.sessionId === id) stop();

    const remaining = sessions.filter((session) => session.id !== id);
    if (remaining.length === 0) {
      const session = createSession(lastModel);
      setSessions([session]);
      setActiveId(session.id);
      return;
    }

    setSessions(remaining);
    if (activeId === id) setActiveId(remaining[0].id);
  };

  const changeModel = (model: string) => {
    setLastModel(model);
    if (!activeSession) return;
    setSessions((previous) =>
      previous.map((session) =>
        session.id === activeSession.id ? { ...session, model } : session,
      ),
    );
  };

  const renameChat = (title: string) => {
    if (!activeSession) return;
    setSessions((previous) =>
      previous.map((session) =>
        session.id === activeSession.id ? { ...session, title } : session,
      ),
    );
  };

  const pickSuggestion = (text: string) => {
    setDraft(text);
  };

  const conversationTitle = activeSession?.title ?? "New chat";

  if (!activeSession) return null;

  return (
    <div className="app">
      <Sidebar
        sessions={sessions}
        activeId={activeSession.id}
        streamingSessionId={streaming?.sessionId ?? null}
        isPreview={!isTauri}
        open={sidebarOpen}
        onSelect={(id) => {
          setActiveId(id);
          setDraft("");
          setSidebarOpen(false);
        }}
        onNew={newChat}
        onDelete={removeChat}
      />

      {sidebarOpen ? (
        <button
          type="button"
          className="sidebar-scrim"
          onClick={() => setSidebarOpen(false)}
          aria-label="Close chats"
        />
      ) : null}

      <main className="main">
        <header className="topbar">
          <button
            type="button"
            className="icon-button sidebar-toggle"
            onClick={() => setSidebarOpen((open) => !open)}
            aria-label="Toggle chats"
          >
            <Menu size={18} />
          </button>

          <div className="topbar-title">
            <input
              className="title-input"
              value={conversationTitle}
              onChange={(event) => renameChat(event.target.value)}
              onBlur={() => {
                if (!conversationTitle.trim()) renameChat("New chat");
              }}
              aria-label="Chat title"
            />
            <span className="topbar-meta">
              {activeSession.messages.length} messages · {modelLabel(activeSession.model)}
            </span>
          </div>

          <div className="topbar-right">
            <span className="connection-pill">
              <Sparkles size={13} />
              {isTauri ? "Live" : "Preview"}
            </span>
          </div>
        </header>

        <ChatView
          session={activeSession}
          streamingMessageId={streamingHere?.messageId ?? null}
          onSuggestion={pickSuggestion}
        />

        <Composer
          sessionId={activeSession.id}
          value={draft}
          onChange={setDraft}
          onSend={(markdown) => void send(markdown)}
          onStop={stop}
          streaming={Boolean(streamingHere)}
          busyElsewhere={busyElsewhere}
          model={activeSession.model}
          onModelChange={changeModel}
        />
      </main>
    </div>
  );
}
