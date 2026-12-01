//! What each window may send down its engine pipe. The chat's own rules live in TypeScript; this is the
//! backstop that holds even if script in a window misbehaves.
//!
//! - A `markup-*` window (or any window that is not `main`) may send only `initialize`, `ping`,
//!   `notifications/*`, `resources/read`, `resources/list` and JSON-RPC responses.
//! - The `main` window may not call a tool that runs code or other tools (the chat's deny shape), and
//!   its `tools/call` arguments never carry `companion` or `handoff`.
//!
//! Every line is parsed and written out again, so the engine receives exactly what was checked.

use serde_json::{Value, json};

/// The outcome for one line: what to forward to the engine, and the answers to write back to the window.
#[derive(Debug, Default, PartialEq)]
pub struct Filtered {
    pub forward: Option<String>,
    pub replies: Vec<String>,
}

/// The same set and shape as `CHAT_DENIED` / `DENIED_SHAPE` in `src/lib/chat/tools.ts`: the engine's automation
/// group (`src/core/tool-groups.ts`) plus a few GIMP names the group does not list.
const DENIED_NAMES: [&str; 18] = [
    "ps_execute_script",
    "ps_play_action",
    "ps_list_actions",
    "ps_batch",
    "ps_sequence",
    "ps_template_create_evidence",
    "ps_template_save",
    "ps_template_list",
    "ps_template_apply",
    "ps_template_verify",
    "ps_template_recall",
    "ps_template_delete",
    "gimp_look",
    "gimp_preset_look",
    "gimp_batch",
    "gimp_execute_script",
    "gimp_run_script",
    "gimp_play_action",
];
const DENIED_PARTS: [&str; 5] = [
    "execute_script",
    "run_script",
    "play_action",
    "batch",
    "sequence",
];

pub fn is_denied_tool(name: &str) -> bool {
    let n = name.to_lowercase();
    if DENIED_NAMES.contains(&n.as_str()) {
        return true;
    }
    ["ps_", "gimp_"]
        .iter()
        .find_map(|p| n.strip_prefix(p))
        .is_some_and(|rest| DENIED_PARTS.iter().any(|d| rest.contains(d)))
}

const RESTRICTED_METHODS: [&str; 4] = ["initialize", "ping", "resources/read", "resources/list"];

fn restricted_method_ok(method: &str) -> bool {
    RESTRICTED_METHODS.contains(&method) || method.starts_with("notifications/")
}

fn is_tools_call(method: &str) -> bool {
    method.eq_ignore_ascii_case("tools/call")
}

/// The largest line a window may send down its pipe (a tool call carrying an image can be a few MB).
const MAX_LINE_BYTES: usize = 8 * 1024 * 1024;

const NOT_JSON_RPC: &str = "The engine pipe takes JSON-RPC messages only.";

/// A JSON-RPC error answer, or a tool error result for a refused `tools/call` (so the client's call resolves with
/// a message). A message without an id (a notification) has nobody to answer.
fn refusal(msg: &Value, why: &str) -> Option<String> {
    let id = msg.get("id")?.clone();
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let body = if is_tools_call(method) {
        json!({"jsonrpc": "2.0", "id": id, "result": {"isError": true, "content": [{"type": "text", "text": why}]}})
    } else {
        json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": why}})
    };
    Some(body.to_string())
}

/// Decides one message: `Ok` is what to forward (checked and cleaned), `Err` the reason for a refusal.
fn check_message(restricted: bool, msg: &Value) -> Result<Value, &'static str> {
    let Some(obj) = msg.as_object() else {
        return Err(NOT_JSON_RPC);
    };
    let Some(method) = obj.get("method") else {
        // No method: it must be a response to something the engine asked.
        return if obj.contains_key("id")
            && (obj.contains_key("result") || obj.contains_key("error"))
        {
            Ok(msg.clone())
        } else {
            Err(NOT_JSON_RPC)
        };
    };
    let Some(method) = method.as_str() else {
        return Err(NOT_JSON_RPC);
    };
    if restricted {
        return if restricted_method_ok(method) {
            Ok(msg.clone())
        } else {
            Err("This window may not send that request to the engine.")
        };
    }
    if !is_tools_call(method) {
        return Ok(msg.clone());
    }
    let name = obj
        .get("params")
        .and_then(|p| p.get("name"))
        .and_then(Value::as_str);
    match name {
        Some(n) if !is_denied_tool(n) => {}
        Some(_) => return Err("That tool is not available in the app."),
        None => return Err("A tool call needs a tool name."),
    }
    let mut out = obj.clone();
    if let Some(args) = out
        .get_mut("params")
        .and_then(Value::as_object_mut)
        .and_then(|p| p.get_mut("arguments"))
        .and_then(Value::as_object_mut)
    {
        args.remove("companion");
        args.remove("handoff");
    }
    Ok(Value::Object(out))
}

/// Applies the window's rules to one line (a message or a batch).
pub fn filter_line(label: &str, line: &str) -> Filtered {
    let restricted = label != "main";
    let invalid = |why: &str| Filtered {
        forward: None,
        replies: vec![
            json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32600, "message": why}})
                .to_string(),
        ],
    };
    if line.len() > MAX_LINE_BYTES {
        return invalid("That message is too large for the engine pipe.");
    }
    let Ok(value) = serde_json::from_str::<Value>(line) else {
        return invalid(NOT_JSON_RPC);
    };
    match value {
        Value::Array(items) => {
            if items.is_empty() {
                return invalid("An empty batch is not a request.");
            }
            let mut kept = Vec::new();
            let mut replies = Vec::new();
            for m in &items {
                match check_message(restricted, m) {
                    Ok(v) => kept.push(v),
                    Err(why) => replies.extend(refusal(m, why)),
                }
            }
            Filtered {
                forward: (!kept.is_empty()).then(|| Value::Array(kept).to_string()),
                replies,
            }
        }
        single => match check_message(restricted, &single) {
            Ok(v) => Filtered {
                forward: Some(v.to_string()),
                replies: vec![],
            },
            Err(why) => Filtered {
                forward: None,
                replies: refusal(&single, why).into_iter().collect(),
            },
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(name: &str, args: Value) -> String {
        json!({"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":name,"arguments":args}})
            .to_string()
    }

    fn forwarded(f: &Filtered) -> Value {
        serde_json::from_str(f.forward.as_ref().expect("forwarded")).unwrap()
    }

    fn request(method: &str) -> String {
        json!({"jsonrpc":"2.0","id":1,"method":method}).to_string()
    }

    #[test]
    fn the_deny_shape_matches_the_chat() {
        for n in [
            "ps_execute_script",
            "PS_Execute_Script",
            "ps_play_action",
            "ps_batch",
            "ps_sequence",
            "gimp_batch",
            "gimp_execute_script",
            "gimp_run_script",
            "gimp_play_action",
            "ps_run_batch_now",
            "gimp_sequence_x",
        ] {
            assert!(is_denied_tool(n), "{n}");
        }
        for n in [
            "ps_ping",
            "ps_get_preview",
            "ps_document",
            "gimp_inspect",
            "batch",
            "execute_script",
        ] {
            assert!(!is_denied_tool(n), "{n}");
        }
    }

    #[test]
    fn a_line_over_the_cap_is_refused() {
        let big = format!(
            r#"{{"jsonrpc":"2.0","id":1,"method":"ping","params":{{"x":"{}"}}}}"#,
            "a".repeat(MAX_LINE_BYTES)
        );
        let f = filter_line("main", &big);
        assert!(f.forward.is_none());
        assert_eq!(f.replies.len(), 1);
        assert!(filter_line("main", &request("ping")).forward.is_some());
    }

    /// The engine's own list: every `name: 'automation'` row of `src/core/tool-groups.ts` is refused by the gate.
    #[test]
    fn every_automation_tool_in_the_engine_source_is_denied() {
        let src = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../src/core/tool-groups.ts"
        ));
        let names: Vec<&str> = src
            .lines()
            .filter_map(|l| {
                let (name, group) = l.trim().split_once(':')?;
                (group.trim().trim_end_matches(',') == "'automation'"
                    && (name.starts_with("ps_") || name.starts_with("gimp_")))
                .then_some(name.trim())
            })
            .collect();
        assert!(names.len() > 4, "found only {names:?}");
        for n in names {
            assert!(is_denied_tool(n), "{n}");
        }
    }

    #[test]
    fn every_automation_group_tool_is_denied() {
        for n in [
            "ps_sequence",
            "ps_list_actions",
            "ps_play_action",
            "ps_execute_script",
            "ps_batch",
            "gimp_batch",
        ] {
            assert!(is_denied_tool(n), "{n}");
        }
    }

    #[test]
    fn a_markup_window_may_send_only_the_handshake_and_panel_reads() {
        for m in [
            "initialize",
            "ping",
            "resources/read",
            "resources/list",
            "notifications/initialized",
            "notifications/cancelled",
        ] {
            assert!(
                filter_line("markup-abc", &request(m)).forward.is_some(),
                "{m}"
            );
        }
        for m in [
            "tools/call",
            "tools/list",
            "prompts/get",
            "resources/subscribe",
            "completion/complete",
            "Tools/Call",
            "PING",
        ] {
            let f = filter_line("markup-abc", &request(m));
            assert!(f.forward.is_none(), "{m}");
            assert_eq!(f.replies.len(), 1, "{m}");
        }
    }

    #[test]
    fn a_markup_window_may_answer_the_engine() {
        let ok = json!({"jsonrpc":"2.0","id":3,"result":{}}).to_string();
        assert!(filter_line("markup-abc", &ok).forward.is_some());
        let err = json!({"jsonrpc":"2.0","id":3,"error":{"code":-1,"message":"x"}}).to_string();
        assert!(filter_line("markup-abc", &err).forward.is_some());
    }

    #[test]
    fn a_refused_request_is_answered() {
        let f = filter_line("markup-abc", &call("ps_ping", json!({})));
        assert!(f.forward.is_none());
        let r: Value = serde_json::from_str(&f.replies[0]).unwrap();
        assert_eq!(r["id"], 7);
        assert_eq!(r["result"]["isError"], true);
        let f = filter_line(
            "markup-abc",
            &json!({"jsonrpc":"2.0","id":"a","method":"tools/list"}).to_string(),
        );
        let r: Value = serde_json::from_str(&f.replies[0]).unwrap();
        assert_eq!(r["id"], "a");
        assert_eq!(r["error"]["code"], -32601);
    }

    #[test]
    fn a_refused_notification_has_nobody_to_answer() {
        let line = json!({"jsonrpc":"2.0","method":"tools/call","params":{"name":"ps_ping"}});
        assert_eq!(
            filter_line("markup-abc", &line.to_string()),
            Filtered::default()
        );
    }

    #[test]
    fn the_main_window_cannot_run_automation_tools_in_any_casing() {
        for n in [
            "ps_execute_script",
            "PS_EXECUTE_SCRIPT",
            "Ps_Batch",
            "gimp_play_action",
            "ps_sequence",
        ] {
            let f = filter_line("main", &call(n, json!({})));
            assert!(f.forward.is_none(), "{n}");
            let r: Value = serde_json::from_str(&f.replies[0]).unwrap();
            assert_eq!(r["result"]["isError"], true);
        }
        let line =
            json!({"jsonrpc":"2.0","id":1,"method":"TOOLS/CALL","params":{"name":"ps_batch"}});
        assert!(filter_line("main", &line.to_string()).forward.is_none());
    }

    #[test]
    fn the_main_window_keeps_its_normal_traffic() {
        let f = filter_line("main", &call("ps_get_preview", json!({"max_size": 512})));
        assert_eq!(forwarded(&f)["params"]["arguments"]["max_size"], 512);
        for m in ["initialize", "tools/list", "resources/read", "ping"] {
            assert!(filter_line("main", &request(m)).forward.is_some(), "{m}");
        }
    }

    #[test]
    fn the_main_window_loses_companion_and_handoff_arguments() {
        let f = filter_line(
            "main",
            &call(
                "ps_mark_up",
                json!({"companion": true, "handoff": "x", "keep": 1}),
            ),
        );
        assert_eq!(forwarded(&f)["params"]["arguments"], json!({"keep": 1}));
    }

    #[test]
    fn a_tool_call_without_a_name_is_refused() {
        let line = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":5}});
        assert!(filter_line("main", &line.to_string()).forward.is_none());
        assert!(
            filter_line("main", &request("tools/call"))
                .forward
                .is_none()
        );
    }

    #[test]
    fn batches_are_checked_message_by_message() {
        let batch = json!([
            {"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"ps_ping"}},
            {"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"PS_Batch"}},
            {"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"ps_mark_up","arguments":{"companion":true}}}
        ]);
        let f = filter_line("main", &batch.to_string());
        let kept = forwarded(&f);
        assert_eq!(kept.as_array().unwrap().len(), 2);
        assert_eq!(kept[1]["params"]["arguments"], json!({}));
        assert_eq!(f.replies.len(), 1);
        let r: Value = serde_json::from_str(&f.replies[0]).unwrap();
        assert_eq!(r["id"], 2);

        let all_bad = json!([
            {"jsonrpc":"2.0","id":1,"method":"ps_x"},
            {"jsonrpc":"2.0","id":2,"method":"tools/call"}
        ]);
        let f = filter_line("markup-q", &all_bad.to_string());
        assert!(f.forward.is_none());
        assert_eq!(f.replies.len(), 2);
    }

    #[test]
    fn lines_that_are_not_json_rpc_are_refused() {
        for line in [
            "not json",
            "[]",
            "5",
            "\"x\"",
            "{\"id\":1}",
            "{\"method\":5}",
        ] {
            assert!(filter_line("main", line).forward.is_none(), "{line}");
        }
        assert_eq!(filter_line("main", "[]").replies.len(), 1);
    }

    #[test]
    fn an_unknown_window_is_restricted() {
        assert!(
            filter_line("other", &call("ps_ping", json!({})))
                .forward
                .is_none()
        );
    }
}
