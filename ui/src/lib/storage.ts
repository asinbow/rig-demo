import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./chat";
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

function normalizeSession(session: Session): Session {
  return {
    ...session,
    // A reply that was streaming when the app closed will never resume in
    // this slice. Mark it so the UI does not show a caret forever.
    messages: session.messages.map((message) =>
      message.status === "streaming"
        ? { ...message, status: "cancelled" as const }
        : message,
    ),
  };
}

function readLocalSessions(): Session[] {
  try {
    const raw = localStorage.getItem(SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isSession).map(normalizeSession);
  } catch {
    return [];
  }
}

/** Load from PostgreSQL when running under Tauri, localStorage in a browser. */
export async function loadSessions(): Promise<Session[]> {
  if (!isTauri) return readLocalSessions();
  const sessions = await invoke<Session[]>("load_sessions");
  return sessions.filter(isSession).map(normalizeSession);
}

/** Persist the whole visible state. localStorage is only the browser preview. */
export async function persistSessions(sessions: Session[]): Promise<void> {
  if (!isTauri) {
    saveLocalSessions(sessions);
    return;
  }
  await invoke("save_sessions", { sessions });
}

function saveLocalSessions(sessions: Session[]): void {
  try {
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions));
  } catch {
    // Storage full or unavailable: the app still works for this session.
  }
}

/** Kept for browser preview mode. */
export function saveSessions(sessions: Session[]): void {
  saveLocalSessions(sessions);
}

const LEGACY_MIGRATION_KEY = "rigchat.postgresMigration.v1";

/** Sessions left behind by the pre-Postgres localStorage slice. */
export function legacyLocalSessions(): Session[] {
  return readLocalSessions();
}

export function legacyMigrationDone(): boolean {
  try {
    return localStorage.getItem(LEGACY_MIGRATION_KEY) === "done";
  } catch {
    return true;
  }
}

export function markLegacyMigrationDone(): void {
  try {
    localStorage.setItem(LEGACY_MIGRATION_KEY, "done");
  } catch {
    // If this fails the next boot may attempt the import again.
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

  const sessions = readLocalSessions();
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
