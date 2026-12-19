# RigChat

RigChat is a local-first AI workbench: a Tauri 2 desktop shell, a React chat UI,
and a Rust agent runtime built on [Rig](https://rig.rs) with Google Gemini.

The first vertical slice is in place: an OpenCode-style chat page with local
message history, streaming replies, and Markdown everywhere.

## Current slice

- Chat page with a session sidebar, search, and a flat history list sorted by
  last activity (newest first)
- Messages persist in a local **PostgreSQL sidecar**: the app initializes the
  cluster, starts it on a random `127.0.0.1` port with scram auth, and runs
  SQL migrations on startup
- One-time import of the earlier localStorage history into Postgres
- Markdown rendering for assistant **and** user messages: GFM tables, task
  lists, fenced code blocks with language labels and copy buttons
- Composer uses `@atomic-editor/editor` (CodeMirror 6) for Obsidian-style
  **inline preview**: raw Markdown stays the source of truth, formatting
  renders in place as you type, and the cursor's line shows its syntax
- Streaming replies over a Tauri channel, with stop support
- Browser-only preview mode streams a mock reply, so the UI runs without a key

Not wired yet: tools and approvals, RAG/pgvector, Keychain settings,
single-instance enforcement. Those follow the [design docs](docs/README.md).

## Requirements

- Rust 1.97+, Node 20+, Xcode command line tools (macOS)
- PostgreSQL binaries for the sidecar. In development the app finds them via
  `pg_config`/`PATH` (Homebrew `postgresql@14` works); for a packaged app set
  `RIGCHAT_PG_BIN` or bundle them under `<resources>/pg/bin`.
  `brew install postgresql@14` if `initdb` is missing.
- A Gemini API key.

No manual database setup is needed: the sidecar lives in
`~/Library/Application Support/com.asinbow.rigchat/` (`pgdata`, password file,
`postgres-state.json`).

## Quick start

```bash
npm install                 # installs the Tauri CLI and the UI packages
cp .env.example .env        # paste your Gemini key into GEMINI_API_KEY
npm run tauri dev
```

Get a key at <https://aistudio.google.com/apikey>. The key is read in Rust via
`Gemini::from_env()`; it never reaches the webview. The default model is
`gemini-3.5-flash-lite`; pick another in the composer.

Google retires models for new API keys (`gemini-2.5-flash` already returns
404). To see what your key can call:

```bash
cargo run -p rigchat-cli -- models
```

### Browser preview (no key)

```bash
npm run dev
```

Open <http://127.0.0.1:1420>. Replies are mocked and the sidebar says
"Preview mode"; everything else (Markdown, history, composer) is real.

## CLI demo

The original Rig + Gemini tour still lives in `cli/`:

```bash
cargo run -p rigchat-cli -- ask    "Explain Rust's borrow checker in two sentences"
cargo run -p rigchat-cli -- stream "Write a haiku about cancellable async"
cargo run -p rigchat-cli -- chat
cargo run -p rigchat-cli -- agent  "What is 12345 * 6789?"
cargo run -p rigchat-cli -- models
```

It exercises `Model::call`, `Model::stream`, multi-turn history, and
`AgentBuilder` + `#[rig_tool]`. See `cli/src/main.rs` and `cli/src/tools.rs`.

## Build and test

```bash
npm run build                       # typecheck + Vite build
cargo build -p rigchat-app          # desktop binary
cargo test --workspace              # offline tests
cargo clippy --workspace --all-targets
```

`cargo tauri build` produces the macOS bundle (icons already generated from
`app-icon.svg`).

## Layout

```
src-tauri/        Tauri app, PostgreSQL sidecar, SQL migrations, Gemini bridge
ui/               React + TypeScript chat UI
cli/              Rig + Gemini CLI demo
docs/             Architecture, specs, ADRs, roadmap
app-icon.svg      Source icon for `npx tauri icon`
```

UI stack:

| Piece | Library |
| --- | --- |
| App shell | Tauri 2 |
| UI | React 19 + TypeScript + Vite |
| Composer | `@atomic-editor/editor` (CodeMirror 6 inline Markdown preview) |
| Message rendering | `react-markdown` + `remark-gfm` + `rehype-highlight` |
| Storage | PostgreSQL sidecar + `sqlx` migrations |
| Icons | `lucide-react` |
| Streaming | Tauri `Channel` + Rig `Streamed<Completion>` |

## How streaming works

The webview never talks to Gemini. `stream_chat` receives the visible messages
and a Tauri `Channel`, builds a Rig `CompletionRequest`, and forwards
`StreamEvent::Text` deltas. `cancel_chat` flips a per-run flag; the stream is
dropped on the Rust side.

## Design docs

The implementation baseline for the full product (SQLite, tools and approvals,
RAG, Postgres sidecar, telemetry) lives in [`docs/`](docs/README.md). Start with
[`docs/design/01-architecture.md`](docs/design/01-architecture.md) and
[`docs/specs/07-roadmap.md`](docs/specs/07-roadmap.md).
