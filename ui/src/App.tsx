import { useEffect, useRef, useState } from "react";
import { Menu, Sparkles } from "lucide-react";
import { ChatView } from "./components/ChatView";
import { Composer } from "./components/Composer";
import { Logo } from "./components/Logo";
import { Sidebar } from "./components/Sidebar";
import { cancelChat, isTauri, streamChat } from "./lib/chat";
import { suggestTitle } from "./lib/format";
import {
  createSession,
  legacyLocalSessions,
  legacyMigrationDone,
  loadBootstrap,
  loadSessions,
  markLegacyMigrationDone,
  newId,
  persistSessions,
  saveActiveId,
  saveModel,
  saveSessions,
} from "./lib/storage";
import { DEFAULT_MODEL, MODELS, type ChatMessage, type Session } from "./lib/types";

const browserBoot = isTauri ? null : loadBootstrap();

interface Streaming {
  runId: string;
  sessionId: string;
  messageId: string;
  signal: { cancelled: boolean };
}

function modelLabel(model: string): string {
  return MODELS.find((option) => option.id === model)?.label ?? model;
}

function BootScreen({ error }: { error: string | null }) {
  return (
    <div className="boot-screen">
      <Logo size={44} />
      <h1>{error ? "Could not open chat storage" : "Starting RigChat"}</h1>
      <p>{error ?? "Starting the local PostgreSQL sidecar…"}</p>
      {error ? (
        <button type="button" onClick={() => window.location.reload()}>
          Retry
        </button>
      ) : (
        <div className="boot-spinner" aria-label="Loading" />
      )}
    </div>
  );
}

export default function App() {
  const [sessions, setSessions] = useState<Session[] | null>(
    browserBoot?.sessions ?? null,
  );
  const [activeId, setActiveId] = useState(browserBoot?.activeId ?? "");
  const [lastModel, setLastModel] = useState(browserBoot?.model ?? DEFAULT_MODEL);
  const [ready, setReady] = useState(Boolean(browserBoot));
  const [bootError, setBootError] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState<Streaming | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const streamingRef = useRef<Streaming | null>(null);

  const activeSession =
    sessions?.find((session) => session.id === activeId) ?? sessions?.[0];
  const streamingHere =
    streaming && activeSession && streaming.sessionId === activeSession.id
      ? streaming
      : null;
  const busyElsewhere = Boolean(
    streaming && activeSession && streaming.sessionId !== activeSession.id,
  );

  // Tauri loads from PostgreSQL; the browser preview keeps localStorage.
  useEffect(() => {
    if (isTauri === false) return;
    let cancelled = false;

    (async () => {
      try {
        let loaded = await loadSessions();

        // One-time import of the pre-Postgres localStorage history. It only
        // wins when Postgres has no messages yet, so a later empty state
        // cannot resurrect deleted chats.
        if (!legacyMigrationDone()) {
          const legacy = legacyLocalSessions();
          const databaseIsEmpty = loaded.every(
            (session) => session.messages.length === 0,
          );
          if (databaseIsEmpty && legacy.some((session) => session.messages.length > 0)) {
            await persistSessions(legacy);
            loaded = legacy;
          }
          markLegacyMigrationDone();
        }

        if (loaded.length === 0) {
          const session = createSession(DEFAULT_MODEL);
          await persistSessions([session]);
          loaded = [session];
        }
        if (cancelled) return;
        setSessions(loaded);
        setActiveId(loaded[0].id);
        setLastModel(loaded[0].model);
        setReady(true);
      } catch (error) {
        if (!cancelled) {
          setBootError(error instanceof Error ? error.message : String(error));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // Persist after edits, renames, deletes and completed runs. Saves are
  // skipped while a reply streams; `send` writes the user turn up front.
  useEffect(() => {
    if (!ready || !sessions || streaming) return;
    const timer = window.setTimeout(() => {
      persistSessions(sessions)
        .then(() => setStorageError(null))
        .catch((error) => setStorageError(String(error)));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [sessions, ready, streaming]);

  // Browser-only fallbacks: localStorage flush and UI selection.
  useEffect(() => {
    if (isTauri || !sessions) return;
    const flush = () => saveSessions(sessions);
    window.addEventListener("beforeunload", flush);
    return () => window.removeEventListener("beforeunload", flush);
  }, [sessions]);

  useEffect(() => {
    if (!isTauri) saveActiveId(activeId);
  }, [activeId]);

  useEffect(() => {
    if (!isTauri) saveModel(lastModel);
  }, [lastModel]);

  const updateMessage = (
    sessionId: string,
    messageId: string,
    update: (message: ChatMessage) => ChatMessage,
  ) => {
    setSessions((previous) =>
      previous
        ? previous.map((session) =>
            session.id === sessionId
              ? {
                  ...session,
                  updatedAt: Date.now(),
                  messages: session.messages.map((message) =>
                    message.id === messageId ? update(message) : message,
                  ),
                }
              : session,
          )
        : previous,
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
    if (!text || !activeSession || !sessions || streaming) return;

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
      activeSession.title === "New chat"
        ? suggestTitle(text)
        : activeSession.title;
    const requestMessages = [...activeSession.messages, userMessage].map(
      ({ role, content }) => ({ role, content }),
    );

    const nextSessions = sessions.map((session) =>
      session.id === activeSession.id
        ? {
            ...session,
            title,
            updatedAt: now,
            messages: [...session.messages, userMessage, assistantMessage],
          }
        : session,
    );

    setSessions(nextSessions);
    setDraft("");
    setLastModel(activeSession.model);
    // Keep the user's turn durable before the model starts.
    void persistSessions(nextSessions).catch((error) =>
      setStorageError(String(error)),
    );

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
    if (!sessions) return;
    const session = createSession(lastModel);
    setSessions([session, ...sessions]);
    setActiveId(session.id);
    setDraft("");
    setSidebarOpen(false);
  };

  const removeChat = (id: string) => {
    if (!sessions) return;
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
      previous
        ? previous.map((session) =>
            session.id === activeSession.id ? { ...session, model } : session,
          )
        : previous,
    );
  };

  const renameChat = (title: string) => {
    if (!activeSession) return;
    setSessions((previous) =>
      previous
        ? previous.map((session) =>
            session.id === activeSession.id ? { ...session, title } : session,
          )
        : previous,
    );
  };

  const pickSuggestion = (text: string) => {
    setDraft(text);
  };

  if (!ready || !sessions) {
    return <BootScreen error={bootError} />;
  }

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
              value={activeSession.title}
              onChange={(event) => renameChat(event.target.value)}
              onBlur={() => {
                if (!activeSession.title.trim()) renameChat("New chat");
              }}
              aria-label="Chat title"
            />
            <span className="topbar-meta">
              {activeSession.messages.length} messages ·{" "}
              {modelLabel(activeSession.model)}
            </span>
          </div>

          <div className="topbar-right">
            <span className="connection-pill">
              <Sparkles size={13} />
              {isTauri ? "Postgres" : "Preview"}
            </span>
          </div>
        </header>

        {storageError ? (
          <div className="storage-banner">
            Could not save history to PostgreSQL: {storageError}
          </div>
        ) : null}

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
