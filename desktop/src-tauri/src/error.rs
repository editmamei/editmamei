//! The error every app command returns to the window: a stable `code` to branch on and a `message`
//! that is a sentence for a person. Raw I/O and Debug text never goes in `message`.

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AppError {
    pub code: &'static str,
    pub message: String,
}

impl AppError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    /// A request the person (or a newer request) stopped.
    pub fn cancelled() -> Self {
        Self::new("cancelled", "Stopped.")
    }

    /// Claude Desktop is open, so its settings file cannot be edited safely.
    pub fn claude_running() -> Self {
        Self::new(
            "claude_running",
            "Claude Desktop is open. Close it, then try again.",
        )
    }
}

/// Any other failure: a sentence with the code `error`.
impl From<String> for AppError {
    fn from(message: String) -> Self {
        Self::new("error", message)
    }
}

impl From<&str> for AppError {
    fn from(message: &str) -> Self {
        Self::new("error", message)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_as_a_code_and_a_message() {
        let v = serde_json::to_value(AppError::claude_running()).unwrap();
        assert_eq!(v["code"], "claude_running");
        assert!(v["message"].as_str().unwrap().contains("Close it"));
        let v = serde_json::to_value(AppError::from("Ollama did not answer.")).unwrap();
        assert_eq!(v["code"], "error");
    }

    #[test]
    fn cancelled_has_its_own_code() {
        assert_eq!(AppError::cancelled().code, "cancelled");
    }
}
