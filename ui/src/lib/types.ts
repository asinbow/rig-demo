export type Role = "user" | "assistant";

export type MessageStatus = "streaming" | "complete" | "cancelled" | "error";

export interface ChatMessage {
  id: string;
  role: Role;
  content: string;
  createdAt: number;
  status: MessageStatus;
  error?: string;
}

export interface Session {
  id: string;
  title: string;
  model: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

export interface ModelOption {
  id: string;
  label: string;
  hint?: string;
}

export const MODELS: ModelOption[] = [
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite", hint: "default" },
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
  { id: "gemini-3-flash-preview", label: "Gemini 3 Flash", hint: "preview" },
];

export const DEFAULT_MODEL = MODELS[0].id;
