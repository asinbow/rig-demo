import { DEFAULT_MODEL, type ChatMessage, type Session } from "./types";

const SESSIONS_KEY = "rigchat.sessions.v1";
const ACTIVE_KEY = "rigchat.activeSession.v1";
const MODEL_KEY = "rigchat.model.v1";

export function newId(): string {
  return crypto.randomUUID();
}

export function createSession(model = DEFAULT_MODEL): Session {
  const now = Date.now();
  return {
    id: newId(),
    title: "New chat",
    model,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

function isMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as Record<string, unknown>;
  return (
    typeof msg.id === "string" &&
    (msg.role === "user" || msg.role === "assistant") &&
    typeof msg.content === "string" &&
    typeof msg.createdAt === "number" &&
    typeof msg.status === "string"
  );
}

function isSession(value: unknown): value is Session {
  if (!value || typeof value !== "object") return false;
  const session = value as Record<string, unknown>;
  return (
    typeof session.id === "string" &&
    typeof session.title === "string" &&
    typeof session.model === "string" &&
    typeof session.createdAt === "number" &&
    typeof session.updatedAt === "number" &&
    Array.isArray(session.messages) &&
    session.messages.every(isMessage)
  );
}

function readSessions(): Session[] {
  try {
    const raw = localStorage.getItem(SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isSession).map((session) => ({
      ...session,
      // A reply that was streaming when the app closed will never resume in
      // this slice. Mark it so the UI does not show a caret forever.
      messages: session.messages.map((message) =>
        message.status === "streaming"
          ? { ...message, status: "cancelled" as const }
          : message,
      ),
    }));
  } catch {
    return [];
  }
}

export function saveSessions(sessions: Session[]): void {
  try {
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions));
  } catch {
    // Storage full or unavailable: the app still works for this session.
  }
}

export function saveActiveId(id: string): void {
  try {
    localStorage.setItem(ACTIVE_KEY, id);
  } catch {
    /* ignore */
  }
}

export function saveModel(model: string): void {
  try {
    localStorage.setItem(MODEL_KEY, model);
  } catch {
    /* ignore */
  }
}

export interface Bootstrap {
  sessions: Session[];
  activeId: string;
  model: string;
}

/** Read once at module load so React StrictMode does not create two chats. */
export function loadBootstrap(): Bootstrap {
  const storedModel = (() => {
    try {
      return localStorage.getItem(MODEL_KEY) ?? DEFAULT_MODEL;
    } catch {
      return DEFAULT_MODEL;
    }
  })();

  const sessions = readSessions();
  if (sessions.length === 0) {
    const session = createSession(storedModel);
    return { sessions: [session], activeId: session.id, model: storedModel };
  }

  let activeId = sessions[0].id;
  try {
    const storedActive = localStorage.getItem(ACTIVE_KEY);
    if (storedActive && sessions.some((session) => session.id === storedActive)) {
      activeId = storedActive;
    }
  } catch {
    /* ignore */
  }

  return { sessions, activeId, model: storedModel };
}
