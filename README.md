# RigChat

RigChat is a local-first AI workbench: Tauri 2 desktop shell + React UI + Rust
agent runtime (Rig 0.47) + Gemini. This repository currently holds the
Rig + Gemini CLI demo and the design/spec baseline for the desktop app.

The CLI demo is a small tour of [Rig](https://rig.rs) against Google Gemini: a
one-shot completion, a streamed completion, a multi-turn chat, and an agent
that calls your own Rust tools.

## Setup

Rust 1.97+ (Rig 0.47 is edition 2024).

```bash
cp .env.example .env    # then paste your key into GEMINI_API_KEY
```

Get a key at <https://aistudio.google.com/apikey>. The key is read from
`GEMINI_API_KEY` by `Gemini::from_env()`; the model defaults to
`gemini-3.5-flash-lite` and can be changed with `GEMINI_MODEL`.

Google retires models for new API keys (e.g. `gemini-2.5-flash` now returns
404), so list what your key can use:

```bash
cargo run -- models
```

## Run

```bash
cargo run -- ask    "Explain Rust's borrow checker in two sentences"
cargo run -- stream "Write a haiku about cancellable async"
cargo run -- chat
cargo run -- agent  "What is 12345 * 6789, rounded to the nearest thousand? What time is it in UTC?"
cargo run -- models
```

`cargo run --` with no subcommand prints the usage.

## What each command shows

| Command  | File            | Rig API |
| -------- | --------------- | ------- |
| `ask`    | `src/main.rs`   | `Model::call` with a `CompletionRequest` (preamble, temperature) |
| `stream` | `src/main.rs`   | `Model::stream`, reading `StreamEvent::Text` deltas |
| `chat`   | `src/main.rs`   | `CompletionRequest::messages` to replay history each turn |
| `agent`  | `src/main.rs`, `src/tools.rs` | `AgentBuilder` + `#[rig_tool]` functions, with the model running the tool loop |
| `models` | `src/main.rs`   | `Gemini::list_models` — what the key is allowed to call |

The core plumbing is three lines:

```rust
let gemini = Gemini::from_env()?;                                   // GEMINI_API_KEY
let model = gemini.completion("gemini-3.5-flash-lite");           // Model<GenerateContent>
let response = model.call(CompletionRequest::new("Who are you?")).await?;
println!("{}", response.text());
```

A tool is a plain function — `#[rig_tool]` derives the name, JSON schema, and
`Tool` impl from the signature:

```rust
#[rig_tool(description = "Add two integers", params(a = "First operand", b = "Second operand"))]
pub fn add(a: i64, b: i64) -> Result<i64, ToolExecutionError> {
    Ok(a + b)
}
```

`AgentBuilder::new(model).tool(tools::Add).build()` then hands it to the model.

## Tests

```bash
cargo test
```

Two offline tests: the UTC formatter, and a tool executed through Rig's
`ToolAdapter` (the same dispatch path an agent uses — no API key needed).

## Design docs

The design and specifications for the full desktop app (Tauri + React + Rig,
local knowledge/RAG, Postgres sidecar plan) live in [`docs/`](docs/README.md).
They are the implementation baseline; this crate is the Gemini/Rig demo.

## Layout

```
src/main.rs    client setup + the four subcommands
src/tools.rs   #[rig_tool] functions and their tests
.env.example   key + model override
```
