mod tools;

use std::io::{self, Write};

use anyhow::{Context, Result, bail};
use futures::StreamExt;
use rig::agent::AgentBuilder;
use rig::completion::{CompletionRequest, Message};
use rig::providers::gemini::{self, Gemini};
use rig::streaming::{Item, StreamEvent};

const PREAMBLE: &str = "You are a concise, helpful assistant. Prefer short answers.";

/// Gemini retires models for new API keys over time (`gemini-2.5-flash` now
/// returns 404). This is the model Google currently points new keys at; run
/// `cargo run -- models` to see what yours can use, or set `GEMINI_MODEL`.
const DEFAULT_MODEL: &str = "gemini-3.5-flash-lite";

const USAGE: &str = "\
rigchat — Rig + Gemini

  cargo run -p rigchat-cli -- ask    <question...>   one-shot completion
  cargo run -p rigchat-cli -- stream <question...>   streamed completion
  cargo run -p rigchat-cli -- chat                   multi-turn REPL (empty line to quit)
  cargo run -p rigchat-cli -- agent  <question...>   agent with tools (arithmetic, UTC clock)
  cargo run -p rigchat-cli -- models                 list the models your key can use
";

#[tokio::main]
async fn main() -> Result<()> {
    dotenvy::dotenv().ok();
    let args: Vec<String> = std::env::args().skip(1).collect();

    match args.first().map(String::as_str) {
        Some("ask") => ask(join(&args[1..])).await,
        Some("stream") => stream(join(&args[1..])).await,
        Some("chat") => chat().await,
        Some("agent") => agent(join(&args[1..])).await,
        Some("models") => list_models().await,
        _ => {
            print!("{USAGE}");
            Ok(())
        }
    }
}

/// One prompt, one answer.
async fn ask(prompt: String) -> Result<()> {
    require_prompt(&prompt, "ask")?;

    let response = model()?
        .call(CompletionRequest::new(prompt).preamble(PREAMBLE))
        .await?;

    println!("{}", response.text());
    println!("\n[{}]", usage_line(&response.usage));
    Ok(())
}

/// The same call, printed as it streams in.
async fn stream(prompt: String) -> Result<()> {
    require_prompt(&prompt, "stream")?;

    let mut reply = model()?.stream(CompletionRequest::new(prompt).preamble(PREAMBLE))?;

    while let Some(item) = reply.next().await {
        match item? {
            Item::Event(StreamEvent::Text { text, .. }) => {
                print!("{text}");
                io::stdout().flush()?;
            }
            Item::Event(StreamEvent::Reasoning { .. }) => {}
            Item::Event(_) => {}
            // A payload the decoder does not model; nothing to show.
            Item::Unknown(_) => {}
        }
    }
    println!();
    Ok(())
}

/// A REPL that grows the conversation with each turn.
async fn chat() -> Result<()> {
    let model = model()?;
    let mut history: Vec<Message> = Vec::new();

    println!("Chat with Gemini. Press enter on an empty line to quit.");
    loop {
        print!("you> ");
        io::stdout().flush()?;

        let mut input = String::new();
        if io::stdin().read_line(&mut input)? == 0 || input.trim().is_empty() {
            println!();
            return Ok(());
        }

        let request = CompletionRequest::new(Message::user(input.trim()))
            .preamble(PREAMBLE)
            .messages(history.clone());
        let response = model.call(request).await?;
        let answer = response.text();

        println!("gemini> {answer}\n");
        history.extend([Message::user(input.trim()), Message::assistant(answer)]);
    }
}

/// An agent that can call tools: Rig runs the loop, the model picks the tools.
async fn agent(prompt: String) -> Result<()> {
    require_prompt(&prompt, "agent")?;

    let agent = AgentBuilder::new(model()?)
        .preamble(PREAMBLE)
        // A run's turn budget defaults to 1 completion call. A tool-calling
        // run needs at least one more turn to answer with the tool's result.
        .default_max_turns(8)
        .tool(tools::Add)
        .tool(tools::NowUtc)
        .build();

    let response = agent.prompt(prompt).await?;

    println!("{}", response.output());
    println!(
        "\n[{} across {} completion call(s)]",
        usage_line(&response.usage),
        response.completion_calls.len()
    );
    Ok(())
}

/// What this API key can actually use, straight from Google.
async fn list_models() -> Result<()> {
    let mut models: Vec<_> = client()?.list_models().await?.into_iter().collect();
    models.sort_by(|a, b| a.id.cmp(&b.id));

    for model in models {
        println!("{:<40} {}", model.id, model.display_name());
    }
    Ok(())
}

/// The Gemini client; the key comes from `GEMINI_API_KEY`.
fn client() -> Result<Gemini> {
    Gemini::from_env()
        .map_err(|e| anyhow::anyhow!("{e}"))
        .context("GEMINI_API_KEY must be set — copy .env.example to .env")
}

/// The Gemini completion model, selected by `GEMINI_MODEL` or the default.
fn model() -> Result<rig::Model<gemini::completion::GenerateContent>> {
    let name = std::env::var("GEMINI_MODEL").unwrap_or_else(|_| DEFAULT_MODEL.into());
    Ok(client()?.completion(name))
}

fn join(args: &[String]) -> String {
    args.join(" ")
}

fn require_prompt(prompt: &str, subcommand: &str) -> Result<()> {
    if prompt.trim().is_empty() {
        bail!("usage: cargo run -p rigchat-cli -- {subcommand} <prompt>");
    }
    Ok(())
}

fn usage_line(usage: &rig::completion::Usage) -> String {
    let count = |tokens: Option<u64>| {
        tokens
            .map(|n| n.to_string())
            .unwrap_or_else(|| "?".to_string())
    };
    format!(
        "{} input / {} output tokens",
        count(usage.input_tokens),
        count(usage.output_tokens)
    )
}
