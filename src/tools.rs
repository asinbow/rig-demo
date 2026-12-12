//! Tools the agent can call. `#[rig_tool]` turns a plain function into a
//! `rig::tool::Tool` implementation: the parameters come from the function
//! signature, the description from the `description` attribute.

use std::time::{SystemTime, UNIX_EPOCH};

use rig::rig_tool;
use rig::tool::ToolExecutionError;

#[rig_tool(
    description = "Add two integers and return the sum. Use this instead of doing arithmetic yourself.",
    params(a = "First operand", b = "Second operand")
)]
pub fn add(a: i64, b: i64) -> Result<i64, ToolExecutionError> {
    Ok(a.saturating_add(b))
}

#[rig_tool(
    description = "The current UTC date and time. Use it whenever the answer depends on 'now'."
)]
pub fn now_utc() -> Result<String, ToolExecutionError> {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(ToolExecutionError::from_error)?
        .as_secs();
    Ok(format_utc(secs))
}

/// Render unix seconds as `YYYY-MM-DD HH:MM:SS UTC` (Howard Hinnant's
/// days-to-civil-date algorithm, so the demo needs no date crate).
fn format_utc(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let rem = unix_secs % 86_400;
    let (h, m, s) = (rem / 3_600, (rem % 3_600) / 60, rem % 60);

    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);

    format!("{year:04}-{month:02}-{day:02} {h:02}:{m:02}:{s:02} UTC")
}

#[cfg(test)]
mod tests {
    use super::{Add, format_utc};
    use rig::serve::adapters::ToolAdapter;

    #[test]
    fn renders_known_instants() {
        assert_eq!(format_utc(0), "1970-01-01 00:00:00 UTC");
        assert_eq!(format_utc(1_700_000_000), "2023-11-14 22:13:20 UTC");
        assert_eq!(format_utc(1_766_000_000), "2025-12-17 19:33:20 UTC");
    }

    // The tool runs offline: this is the same dispatch an agent uses.
    #[tokio::test]
    async fn add_runs_through_the_tool_adapter() {
        let output = ToolAdapter::new(Add)
            .run(serde_json::json!({ "a": 2, "b": 3 }))
            .await
            .unwrap();
        assert_eq!(output.as_json(), Some(&serde_json::json!(5)));
    }
}
