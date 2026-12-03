//! Agent status: `nibble status`, the `nibble agents` view, and the
//! `nibble report status` verb that agent hooks/extensions call.
//!
//! Producers (claude hooks, pi/omp extension events, wrappers) report status
//! transitions; this module validates and persists them, renders a compact
//! two-line-per-task table (plus a dim topic line — the task's first prompt
//! reported via `nibble report topic`, else the agent's zellij pane title) for
//! narrow panes, and lists the agents of the current zellij session
//! (`nibble agents`) from its live panes.

use anyhow::{Context, Result};

use crate::db::Database;
use crate::format::agent_display;
use crate::models::{Task, TaskStatus};

/// Apply a hook-reported status transition to a task.
/// Returns `false` for an unknown state string (caller reports and fails);
/// unknown *task IDs* are handled by the caller before this runs.
pub(crate) fn apply_status_transition(task: &mut Task, state: &str, message: Option<&str>) -> bool {
    let now = chrono::Utc::now();
    match state {
        "running" => {
            task.status = TaskStatus::Running;
            task.completed_at = None;
            task.attention_reason = None;
        }
        "blocked" => {
            task.status = TaskStatus::Completed;
            task.completed_at = Some(now);
            task.attention_reason = message
                .map(|m| m.chars().take(200).collect::<String>())
                .filter(|m| !m.is_empty())
                .or_else(|| Some("Needs input".to_string()));
        }
        "completed" => {
            task.status = TaskStatus::Completed;
            task.completed_at = Some(now);
            task.attention_reason = None;
        }
        "exited" => {
            task.set_exited(None);
            return true; // set_exited already stamps updated_at
        }
        _ => return false,
    }
    task.updated_at = now;
    true
}

/// `TaskContext::extra` key: the blocks standing on a task, oldest first
/// (see [`Block`]).
const BLOCKS_KEY: &str = "blocks";

/// One agent's standing block.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
struct Block {
    /// `main` or a subagent id, from `report status blocked --by`.
    agent: String,
    /// Why it waits, shown on the row.
    reason: String,
    /// When it was raised: the row's stamp whenever this block shows, so a
    /// block that shows again after a newer one clears is the same prompt.
    /// `None` for blocks stored before stamps were kept (`[agent, reason]`).
    #[serde(default)]
    at: Option<chrono::DateTime<chrono::Utc>>,
}

/// `TaskContext::extra` key, kept while a block stands: the main
/// conversation's own state (`running` or `completed`), which the row shows
/// again once the last block is gone. With no block the row's status is
/// that state.
const MAIN_STATE_KEY: &str = "main_state";

/// The agent `--by` names for the main conversation.
const MAIN_AGENT: &str = "main";

/// The agent of a block raised without `--by`.
const ANONYMOUS: &str = "";

/// Every state `apply_attributed_transition` accepts (the hook vocabulary
/// `working`/`idle` is mapped by `apply_report` first).
const STATES: &[&str] = &["running", "blocked", "completed", "exited", "released"];

/// The agent whose block the row shows (`main`, a subagent id, or empty for
/// a block raised without `--by`); `None` when no attributed block stands.
pub(crate) fn shown_block_agent(task: &Task) -> Option<String> {
    blocks_of(task).pop().map(|b| b.agent)
}

fn blocks_of(task: &Task) -> Vec<Block> {
    task.context
        .as_ref()
        .and_then(|c| c.extra.get(BLOCKS_KEY))
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default()
}

/// The main conversation's state: recorded while blocks stand, otherwise
/// the row's own status.
fn main_state_of(task: &Task) -> &'static str {
    let stored = task
        .context
        .as_ref()
        .and_then(|c| c.extra.get(MAIN_STATE_KEY))
        .and_then(|v| v.as_str());
    match stored {
        Some("completed") => "completed",
        Some(_) => "running",
        // A blocked row from before blocks were attributed: mid-turn.
        None if task.attention_reason.is_some() || task.status == TaskStatus::Running => "running",
        None => "completed",
    }
}

fn clear_blocks(task: &mut Task) {
    if let Some(ctx) = task.context.as_mut() {
        ctx.extra.remove(BLOCKS_KEY);
        ctx.extra.remove(MAIN_STATE_KEY);
    }
}

/// Record the blocks standing and the main conversation's state; with no
/// block left the row's status says it all.
fn store_blocks(task: &mut Task, blocks: &[Block], main_state: &str) {
    if blocks.is_empty() {
        return clear_blocks(task);
    }
    let extra = &mut task.context.get_or_insert_default().extra;
    extra.insert(BLOCKS_KEY.to_string(), serde_json::json!(blocks));
    extra.insert(MAIN_STATE_KEY.to_string(), serde_json::json!(main_state));
}

/// [`apply_status_transition`] for a report sent on behalf of agent `by`
/// (`--by`: `main`, or a subagent id). The row is derived from two things
/// kept apart: the blocks standing (one per agent) and the main
/// conversation's own state. While any block stands the row is blocked on
/// the newest one's reason; otherwise it shows the main conversation's
/// state. So one agent's activity can't hide what another waits on, and a
/// subagent ending can't make an idle session look busy:
///
/// - `blocked --by A` adds A's block.
/// - `running --by main` clears main's block; the main conversation runs.
/// - `running --by <subagent>` clears that subagent's block. Otherwise it
///   only keeps a running row fresh: a subagent never moves an idle main
///   conversation (a background one after the turn's Stop) to working.
/// - `released --by <subagent>` (it ended) clears its block, if any.
/// - Reports without `--by` (Stop, a new prompt, quota-watch), and
///   `completed`/`exited`, apply as before and drop every block; `released`
///   needs `--by` and changes nothing without it. A block raised without
///   `--by` is cleared by the next `running` from anyone.
///
/// A block keeps the timestamp it was raised with, whether it still shows
/// or shows again once a newer block clears, so the Slack relay sees the
/// same prompt. `Ok(false)`: the task was left unchanged.
pub(crate) fn apply_attributed_transition(
    task: &mut Task,
    state: &str,
    message: Option<&str>,
    by: Option<&str>,
) -> Result<bool> {
    if !STATES.contains(&state) {
        anyhow::bail!(
            "Invalid status state: '{state}' (expected {})",
            STATES.join("|")
        );
    }
    // An empty --by (an unset variable in a hook) counts as none, so the
    // anonymous block's agent can't come from input.
    let by = by.filter(|b| !b.is_empty());
    let agent = match by.filter(|_| !matches!(state, "completed" | "exited")) {
        Some(agent) => agent,
        // Nobody in particular ended: nothing to release.
        None if state == "released" => return Ok(false),
        None => {
            clear_blocks(task);
            if !apply_status_transition(task, state, message) {
                anyhow::bail!("Invalid status state: '{state}'");
            }
            return Ok(true);
        }
    };
    let mut blocks = blocks_of(task);
    // The block showing was stamped on the row, also before blocks kept
    // their own stamp.
    if let Some(shown) = blocks.last_mut() {
        shown.at = shown.at.or(task.completed_at);
    }
    let mut main_state = main_state_of(task);
    // A block raised without --by (quota-watch, or a prompt from before an
    // upgrade) joins the list as an anonymous one, so no agent's release
    // hides it; any agent's `running` clears it, as before.
    if let (true, Some(reason)) = (blocks.is_empty(), task.attention_reason.as_ref()) {
        blocks.push(Block {
            agent: ANONYMOUS.to_string(),
            reason: reason.clone(),
            at: task.completed_at,
        });
    }
    let shown_before = blocks.last().cloned();
    let before = blocks.len();
    let reason = message.filter(|m| !m.is_empty()).unwrap_or("Needs input");
    // A repeat of the agent's own standing block is the same prompt.
    let repeat = blocks
        .iter()
        .find(|b| state == "blocked" && b.agent == agent && b.reason == reason)
        .and_then(|b| b.at);
    blocks.retain(|b| b.agent != agent && !(state == "running" && b.agent == ANONYMOUS));
    let had_block = blocks.len() < before;
    match state {
        "blocked" => {
            blocks.push(Block {
                agent: agent.to_string(),
                reason: reason.to_string(),
                at: repeat.or_else(|| Some(chrono::Utc::now())),
            });
            if agent == MAIN_AGENT {
                main_state = "running";
            }
        }
        "running" if agent == MAIN_AGENT => main_state = "running",
        // Its block is gone, or nothing blocks a running row: keep it fresh.
        "running" if had_block || (main_state == "running" && blocks.is_empty()) => {}
        // A subagent with no block: nothing it does changes the row.
        "running" => return Ok(false),
        // It ended: its block goes, the row shows what is left.
        "released" if had_block => {}
        "released" => return Ok(false),
        other => unreachable!("state {other} is applied without --by"),
    }
    match blocks.last() {
        // The same block still shows: leave the row as it is.
        Some(shown) if shown_before.as_ref() == Some(shown) => {}
        // Another block shows: stamped with when it was raised, so another
        // agent's prompt is a new one even with the same reason, and one
        // shown before is the same one again.
        Some(Block { reason, at, .. }) => {
            let (reason, at) = (reason.clone(), *at);
            apply_status_transition(task, "blocked", Some(&reason));
            if at.is_some() {
                task.completed_at = at;
            }
        }
        None => {
            apply_status_transition(task, main_state, None);
        }
    }
    store_blocks(task, &blocks, main_state);
    Ok(true)
}

/// Change task `task_id`'s row the way every `nibble report` writer must:
/// read, change and write in one immediate transaction, creating the row if
/// it is unknown, so a concurrent hook's write (a block, say) is never
/// overwritten by a stale copy. `change` returns whether to write.
pub(crate) fn update_row(
    db: &Database,
    task_id: &str,
    change: impl FnOnce(&mut Task) -> bool,
) -> Result<()> {
    db.with_immediate_write_tx(|db| {
        let mut task = db.ensure_task_or_create(task_id)?;
        if change(&mut task) {
            db.update_task(&task)?;
        }
        Ok(())
    })
}

/// A `report status` as hooks, extensions and quota-watch send it.
pub(crate) struct StatusReport<'a> {
    /// `running`/`working`, `blocked`, `completed`/`idle`, `exited` or
    /// `released`.
    pub state: &'a str,
    /// Why the agent is blocked, shown on the row.
    pub reason: Option<&'a str>,
    /// The reporting agent (`--by`): `main` or a subagent id.
    pub by: Option<&'a str>,
}

/// `context.extra` key holding the task's topic (what the agent is doing).
const TOPIC_KEY: &str = "topic";
/// Longest topic stored; the sidebar truncates further to the pane width.
const TOPIC_MAX_CHARS: usize = 120;

/// Reduce a prompt to a one-line topic: first non-empty line, whitespace
/// collapsed, capped. `None` for empty text and slash commands (`/clear`,
/// `/model …`), which say nothing about the task.
fn normalize_topic(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
    if line.starts_with('/') {
        return None;
    }
    let collapsed = line.split_whitespace().collect::<Vec<_>>().join(" ");
    Some(truncate_chars(&collapsed, TOPIC_MAX_CHARS))
}

/// Record a reported topic on the task. Keeps the first substantive prompt
/// unless `replace`; `replace` with empty text clears it (e.g. `/clear`).
/// Returns whether the task changed. `updated_at` is left alone: the age in
/// the sidebar tracks agent activity, not topic edits.
pub(crate) fn apply_topic(task: &mut Task, text: &str, replace: bool) -> bool {
    let has_topic = topic_of(task).is_some();
    if has_topic && !replace {
        return false;
    }
    let ctx = task.context.get_or_insert_default();
    match normalize_topic(text) {
        Some(topic) => {
            ctx.extra
                .insert(TOPIC_KEY.to_string(), serde_json::Value::String(topic));
            true
        }
        None if replace && text.trim().is_empty() => ctx.extra.remove(TOPIC_KEY).is_some(),
        None => false,
    }
}

/// The topic recorded via `nibble report topic`, if any.
pub(crate) fn topic_of(task: &Task) -> Option<&str> {
    task.context
        .as_ref()?
        .extra
        .get(TOPIC_KEY)?
        .as_str()
        .filter(|s| !s.trim().is_empty())
}

/// Apply a `report status` — the one path for hooks, extensions
/// (`nibble report status`) and quota-watch. Resolves the task (self-healing
/// an unknown ID so wrapper-less sessions — derived `claude-<session_id>` /
/// `omp-<session_id>` — get a row on first report; `exited` or `released` on
/// an unknown ID never creates one), normalises the reporting vocabulary
/// (`working` → `running`, `idle` → `completed`) and applies it through
/// [`apply_attributed_transition`]. Read, decision and write run in one
/// immediate transaction: hooks of parallel subagents report concurrently,
/// and a decision made on a stale read would drop another agent's block.
pub(crate) fn apply_report(db: &Database, task_id: &str, report: StatusReport) -> Result<()> {
    let StatusReport { state, reason, by } = report;
    let state = match state {
        "working" => "running",
        "idle" => "completed",
        other => other,
    };
    db.with_immediate_write_tx(|db| {
        let mut task = match db.get_task_by_id(task_id)? {
            Some(t) => t,
            None if state == "exited" || state == "released" => {
                eprintln!(
                    "report status: unknown task {} ({state} — ignored)",
                    &task_id[..8.min(task_id.len())]
                );
                return Ok(());
            }
            None => db.ensure_task_or_create(task_id)?,
        };
        if apply_attributed_transition(&mut task, state, reason, by)? {
            db.update_task(&task)?;
        }
        Ok(())
    })
}

/// Coarse display state for a task, ordered by urgency for sorting.
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum AttentionState {
    Blocked,
    Running,
    Idle,
    Exited,
}

/// A Running row whose last report is older than this renders as idle: a
/// working agent reports every few seconds, so long silence means the
/// process died without a shutdown report (killed, crashed) — especially
/// self-healed rows, which carry no pid for the liveness reconcile to
/// check and would otherwise glow "working" forever. Display-only: the
/// DB keeps the last reported status.
const STALE_RUNNING_SECS: i64 = 30 * 60;

pub(crate) fn attention_state(task: &Task) -> AttentionState {
    match task.status {
        TaskStatus::Exited => AttentionState::Exited,
        _ if task.attention_reason.is_some() => AttentionState::Blocked,
        TaskStatus::Running
            if (chrono::Utc::now() - task.updated_at).num_seconds() > STALE_RUNNING_SECS =>
        {
            AttentionState::Idle
        }
        TaskStatus::Running => AttentionState::Running,
        TaskStatus::Completed => AttentionState::Idle,
    }
}

/// Traffic-light activity mark (restored from the pre-merge renderer of
/// 757585c/ebbbfb3): red `!` needs input, orange `●` working, green `●`
/// ready for input, dim `·` exited.
fn state_mark(state: &AttentionState, color: bool) -> String {
    let (glyph, code) = match state {
        AttentionState::Blocked => ("!", "1;31"),
        AttentionState::Running => ("●", "38;5;208"),
        AttentionState::Idle => ("●", "32"),
        AttentionState::Exited => ("·", "2"),
    };
    if color {
        format!("\x1b[{code}m{glyph}\x1b[0m")
    } else {
        glyph.to_string()
    }
}

/// Host-process liveness (sandbox tasks have no meaningful host pid).
pub(crate) fn pid_alive(pid: i32) -> bool {
    #[cfg(target_os = "linux")]
    {
        std::path::Path::new(&format!("/proc/{pid}")).exists()
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = pid;
        true
    }
}

fn relative_age(ts: chrono::DateTime<chrono::Utc>) -> String {
    let secs = (chrono::Utc::now() - ts).num_seconds().max(0) as u64;
    if secs < 60 {
        format!("{secs}s ago")
    } else if secs < 3600 {
        format!("{}m ago", secs / 60)
    } else if secs < 86400 {
        format!("{}h ago", secs / 3600)
    } else {
        format!("{}d ago", secs / 86400)
    }
}

fn truncate_chars(s: &str, max: usize) -> String {
    let mut chars = s.chars();
    let taken: String = chars.by_ref().take(max).collect();
    if chars.next().is_some() {
        format!("{taken}…")
    } else {
        taken
    }
}

/// Topics reported by agent pane titles, keyed by task id (via
/// `AGENT_TASK_ID` in the pane command) and by pane id — the live
/// "what is this agent doing" line under each row.
pub(crate) type PaneTopics = (HashMap<String, String>, HashMap<u32, String>);

/// Render the status list for a terminal `width` columns wide.
/// Two lines per task so narrow (sidebar) panes stay readable, plus a dim
/// topic line when the agent's pane title reports one. `numbered` prefixes
/// `N)` keys for the interactive watch mode (`1`–`9`, then letters; see
/// [`row_key`]) and appends the legend.
pub(crate) fn render_status(
    tasks: &[&Task],
    width: usize,
    numbered: bool,
    color: bool,
    topics: Option<&PaneTopics>,
) -> String {
    if tasks.is_empty() {
        let mut out = "  no active agents\n".to_string();
        if numbered {
            if let Some(legend) = legend_line(width, color) {
                out.push('\n');
                out.push_str(&legend);
                out.push('\n');
            }
        }
        return out;
    }
    let mut out = String::new();
    for (i, task) in tasks.iter().enumerate() {
        let state = attention_state(task);
        let icon = state_mark(&state, color);
        let (_emoji, agent_label) = agent_display(&task.agent_type);
        let location = task
            .container_name
            .as_deref()
            .map(|c| format!("sandbox {}", &c[..12.min(c.len())]))
            .unwrap_or_else(|| {
                if parent_task_of(task).is_some() {
                    "sandbox window".to_string()
                } else {
                    "host".to_string()
                }
            });

        let key = match row_key(i).filter(|_| numbered) {
            Some(k) => format!("{k}\u{1b}[2m)\u{1b}[0m"),
            None => " ".to_string(),
        };
        let title_width = width.saturating_sub(4).max(10);
        out.push_str(&format!(
            "{icon}{key} {}\n",
            truncate_chars(task.title.trim(), title_width)
        ));

        let detail = match &state {
            AttentionState::Blocked => format!(
                "{} · {} · {}",
                agent_label,
                location,
                truncate_chars(
                    task.attention_reason.as_deref().unwrap_or("needs input"),
                    width.saturating_sub(14).max(10)
                )
            ),
            _ => format!(
                "{} · {} · {}",
                agent_label,
                location,
                relative_age(task.updated_at)
            ),
        };
        if state == AttentionState::Exited {
            out.push_str(&format!("\x1b[2m   {detail}\x1b[0m\n"));
        } else {
            out.push_str(&format!("   {detail}\n"));
        }
        // Dim topic line: the reported topic (first prompt), else the agent's
        // pane title when it says more than the repo name.
        let pane_topic = topics.and_then(|(by_task, by_pane)| {
            by_task
                .get(&task.task_id)
                .or_else(|| pane_id_of(task).and_then(|id| by_pane.get(&id)))
                .map(|s| s.trim())
                .filter(|s| !s.is_empty() && !echoes_title(s, &task.title))
        });
        if let Some(topic) = topic_of(task).or(pane_topic) {
            let text = truncate_chars(topic, width.saturating_sub(3).max(10));
            if color {
                out.push_str(&format!("\x1b[2m   {text}\x1b[0m\n"));
            } else {
                out.push_str(&format!("   {text}\n"));
            }
        }
    }
    if numbered {
        if let Some(legend) = legend_line(width, color) {
            out.push('\n');
            out.push_str(&legend);
            out.push('\n');
        }
    }
    out
}

/// Whether a pane title only repeats the task's repo label — nibble names
/// agent panes `[repo:branch]` and pi titles itself `π - repo`, which would
/// duplicate the row's title instead of saying what the agent is doing.
fn echoes_title(pane_title: &str, task_title: &str) -> bool {
    let strip = |s: &str| {
        s.trim_matches(|c: char| c.is_whitespace() || matches!(c, '[' | ']' | '-'))
            .to_string()
    };
    let pane = strip(pane_title);
    let title = strip(task_title);
    let repo = title.split(':').next().unwrap_or_default();
    pane == title || pane == repo
}

/// Selection key for the `idx`-th row in watch mode: `1`–`9`, then `a`–`z`
/// skipping `q` (quit) — one keystroke per agent for up to 34 rows.
fn row_key(idx: usize) -> Option<char> {
    ROW_KEYS.chars().nth(idx)
}

/// Inverse of [`row_key`]: the row a pressed key selects.
fn key_row(key: u8) -> Option<usize> {
    ROW_KEYS.bytes().position(|k| k == key)
}

const ROW_KEYS: &str = "123456789abcdefghijklmnoprstuvwxyz";

/// Explains the activity marks so the sidebar pane is self-describing.
/// Dropped when the pane is too narrow to fit even the compact form.
fn legend_line(width: usize, color: bool) -> Option<String> {
    let (needs, working, ready) = if width >= 36 {
        ("! needs input", "● working", "● ready")
    } else if width >= 27 {
        ("! input", "● busy", "● ready")
    } else {
        return None;
    };
    let paint = |code: &str, text: &str| {
        if color {
            format!("\x1b[{code}m{text}\x1b[0m")
        } else {
            text.to_string()
        }
    };
    let sep = if color { "\x1b[2m · \x1b[0m" } else { " · " };
    Some(format!(
        " {}{sep}{}{sep}{}",
        paint("1;31", needs),
        paint("38;5;208", working),
        paint("32", ready),
    ))
}

/// Collect tasks for display: reconcile dead host pids, drop stale exited
/// tasks (unless `include_exited` and fresh), sort by urgency then recency.
pub(crate) fn collect_status_tasks(db: &Database, include_exited: bool) -> Result<Vec<Task>> {
    let mut tasks = db.list_tasks()?;
    for task in &mut tasks {
        if task.status != TaskStatus::Exited && task.container_name.is_none() {
            if let Some(pid) = task.pid {
                if !pid_alive(pid) {
                    task.set_exited(None);
                    let _ = db.update_task(task);
                }
            }
        }
    }
    let cutoff = chrono::Utc::now() - chrono::Duration::hours(1);
    tasks.retain(|t| t.status != TaskStatus::Exited || (include_exited && t.updated_at > cutoff));
    tasks.sort_by(|a, b| {
        attention_state(a)
            .cmp(&attention_state(b))
            .then(b.updated_at.cmp(&a.updated_at))
    });
    Ok(tasks)
}

fn status_json(tasks: &[Task]) -> Result<String> {
    let rows: Vec<serde_json::Value> = tasks
        .iter()
        .map(|t| {
            serde_json::json!({
                "task_id": t.task_id,
                "title": t.title,
                "agent": t.agent_type.as_str(),
                "state": match attention_state(t) {
                    AttentionState::Blocked => "blocked",
                    AttentionState::Running => "running",
                    AttentionState::Idle => "idle",
                    AttentionState::Exited => "exited",
                },
                "attention_reason": t.attention_reason,
                "sandbox": t.container_name.is_some(),
                "container_name": t.container_name,
                "updated_at": t.updated_at,
            })
        })
        .collect();
    Ok(serde_json::to_string_pretty(&rows)?)
}

/// The zellij pane id recorded for this task — written by the wrappers at
/// agent start (`report start --zellij-pane-id`) and by sandbox attach.
pub(crate) fn pane_id_of(task: &Task) -> Option<u32> {
    task.context
        .as_ref()?
        .extra
        .get(crate::models::ZELLIJ_PANE_KEY)?
        .as_u64()
        .and_then(|v| u32::try_from(v).ok())
}

/// The sandbox (container) task a sandbox window's task belongs to.
pub(crate) fn parent_task_of(task: &Task) -> Option<&str> {
    task.context
        .as_ref()?
        .extra
        .get(crate::models::PARENT_TASK_KEY)?
        .as_str()
}

/// The zellij session the task's pane belongs to (pane ids are only unique
/// within a session).
pub(crate) fn session_of(task: &Task) -> Option<&str> {
    task.context
        .as_ref()?
        .extra
        .get(crate::models::ZELLIJ_SESSION_KEY)?
        .as_str()
}

/// Rename the zellij pane the caller is running in to the given title, so
/// agent panes are recognisable in the frame border. Best-effort: silently
/// no-ops outside zellij and never fails the caller (hooks must not break
/// agents). Runs from inside the pane being renamed (focused by definition).
pub(crate) fn rename_current_pane(title: &str) {
    if std::env::var_os("ZELLIJ").is_none() {
        return;
    }
    let title = title.trim();
    if title.is_empty() {
        return;
    }
    let _ = std::process::Command::new("zellij")
        .args(["action", "rename-pane"])
        .arg(title)
        .status();
}

/// Resolve a task by full ID or unique ID prefix.
fn resolve_task(db: &Database, target: &str) -> Result<Task> {
    if let Some(t) = db.get_task_by_id(target)? {
        return Ok(t);
    }
    let tasks = collect_status_tasks(db, true)?;
    let matches: Vec<&Task> = tasks
        .iter()
        .filter(|t| t.task_id.starts_with(target))
        .collect();
    match matches.as_slice() {
        [t] => Ok((*t).clone()),
        [] => anyhow::bail!("no task matches '{target}'"),
        many => anyhow::bail!(
            "'{target}' is ambiguous ({}): {}",
            many.len(),
            many.iter()
                .map(|t| &t.task_id[..8.min(t.task_id.len())])
                .collect::<Vec<_>>()
                .join(", ")
        ),
    }
}

/// `nibble goto <task>` — jump to the zellij pane hosting the agent, in
/// another tab when needed. The pane comes from zellij's live pane list
/// joined with the task's recorded session and pane (see
/// [`crate::mux::pane_agents`]), so a jump never lands on a pane of another
/// session that happens to share the id.
pub(crate) fn cmd_goto(db: &Database, target: &str) -> Result<()> {
    let session = current_session()?;
    if std::env::var_os(GOTO_DETACHED_ENV).is_some() {
        // Spawned by `nibble agents` as it exits: let zellij close the
        // floating view and restore focus before moving it.
        std::thread::sleep(std::time::Duration::from_millis(150));
    }
    let jump = resolve_task(db, target).and_then(|task| focus_task_pane(db, &session, &task));
    if let (Err(e), Some(_)) = (&jump, std::env::var_os(GOTO_DETACHED_ENV)) {
        // stderr is goto.log here: say when and which jump failed.
        eprintln!("{} goto {target}: {e:#}", chrono::Utc::now().to_rfc3339());
    }
    jump
}

/// Probe whether our own zellij pane still exists. zellij 0.45 can leak
/// the process of a closed pane (pty left open, no signal), so stdin EOF
/// never arrives; `rename-pane` is the one action that validates the pane
/// id — "not found" (pane gone, or the whole session) means this pane is
/// dead and the watcher should exit instead of rendering forever into a
/// pane nobody sees. Renaming to the sidebar name is idempotent for
/// nibble-managed panes; any other failure is assumed transient.
fn pane_alive(pane_id: u32) -> bool {
    pane_alive_via("zellij", pane_id, ZELLIJ_CALL_TIMEOUT)
}

/// [`pane_alive`] with the zellij binary and time budget passed in, so tests
/// can stand in a fake that hangs. A probe that times out is "assume alive":
/// the render loop keeps going and probes again on a later frame.
fn pane_alive_via(program: &str, pane_id: u32, timeout: std::time::Duration) -> bool {
    let mut cmd = std::process::Command::new(program);
    cmd.args([
        "action",
        "rename-pane",
        "--pane-id",
        &pane_ref(pane_id),
        SIDEBAR_PANE_NAME,
    ]);
    match output_within(&mut cmd, timeout) {
        Ok(o) => {
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&o.stdout),
                String::from_utf8_lossy(&o.stderr)
            );
            !text.contains("not found")
        }
        Err(_) => true, // zellij missing/busy: assume alive, probe again later
    }
}

pub(crate) fn cmd_status(db: &Database, watch: bool, json: bool, all: bool) -> Result<()> {
    if json {
        let tasks = collect_status_tasks(db, all)?;
        println!("{}", status_json(&tasks)?);
        return Ok(());
    }

    // COLUMNS is a shell-exported convenience; zellij panes run nibble
    // directly, so fall back to the real terminal size (TIOCGWINSZ): a
    // wrong width wraps lines.
    let env_width = std::env::var("COLUMNS")
        .ok()
        .and_then(|c| c.parse::<usize>().ok());

    // In watch mode grab single-key input so digits jump to the agent's pane.
    let mut raw = if watch { RawMode::enable() } else { None };
    let mut notice: Option<String> = None;
    use std::io::IsTerminal;
    let color = std::io::stdout().is_terminal();
    // Our own pane, to detect when zellij has closed it — see `pane_alive`.
    let my_pane = crate::models::zellij_env().0;
    let mut frame = 0u32;
    let session = current_session().ok();

    loop {
        frame += 1;
        // Every ~10s confirm the pane still exists; leaked watchers spin
        // on a dead pane forever otherwise (one zellij call + DB read per
        // second each).
        if let Some(id) = my_pane {
            if frame.is_multiple_of(10) && !pane_alive(id) {
                break;
            }
        }
        // Re-read each frame so pane resizes are picked up live.
        let width = env_width
            .or_else(|| terminal_size().map(|(cols, _)| cols as usize))
            .unwrap_or(40)
            .max(20);
        let tasks = collect_status_tasks(db, all)?;
        // Pane-title topics (fallback when no topic was reported) — sidebar
        // (watch) only, matching the pre-merge renderer; a no-op outside zellij.
        let topics = if watch {
            let panes = zellij_panes().unwrap_or_default();
            Some(pane_topics(&panes))
        } else {
            None
        };
        let body = render_status(
            &tasks.iter().collect::<Vec<_>>(),
            width,
            watch,
            color,
            topics.as_ref(),
        );

        if watch {
            // Clear screen, cursor home.
            print!("\x1b[2J\x1b[H");
            println!(
                "\x1b[1m🍪 nibble agents\x1b[0m  {}",
                chrono::Utc::now().format("%H:%M:%S")
            );
            println!();
        }
        print!("{body}");
        if let Some(n) = &notice {
            println!("\x1b[1;33m{n}\x1b[0m");
        }
        use std::io::Write;
        std::io::stdout().flush()?;

        if !watch {
            break;
        }

        notice = None;
        if raw.is_none() {
            std::thread::sleep(std::time::Duration::from_secs(1));
            continue;
        }
        match stdin_keys(1000) {
            Ok(keys) => match picker_key(&keys) {
                PickerKey::Quit => break,
                PickerKey::Pick(idx) => {
                    notice = Some(match (tasks.get(idx), session.as_deref()) {
                        (Some(t), Some(session)) => match focus_task_pane(db, session, t) {
                            Ok(()) => format!("→ {}", t.title.trim()),
                            Err(e) => e.to_string(),
                        },
                        (Some(_), None) => "not inside a zellij session".to_string(),
                        (None, _) => format!("no row {}", row_key(idx).unwrap_or('?')),
                    });
                }
                PickerKey::Unknown(_) | PickerKey::Nothing => {}
            },
            // stdin went away (pane closed, piped input) — stop polling
            Err(()) => raw = None,
        }
    }
    drop(raw);
    Ok(())
}

/// Put stdin in cbreak mode; restored on drop (also on panic/unwind).
struct RawMode {
    orig: libc::termios,
}

impl RawMode {
    fn enable() -> Option<Self> {
        // SAFETY: tcgetattr/tcsetattr on fd 0 with a valid termios pointer.
        unsafe {
            let mut orig = std::mem::zeroed();
            if libc::tcgetattr(0, &mut orig) != 0 {
                return None;
            }
            let mut raw = orig;
            raw.c_lflag &= !(libc::ICANON | libc::ECHO);
            raw.c_cc[libc::VMIN] = 0;
            raw.c_cc[libc::VTIME] = 0;
            if libc::tcsetattr(0, libc::TCSANOW, &raw) != 0 {
                return None;
            }
            Some(RawMode { orig })
        }
    }
}

impl Drop for RawMode {
    fn drop(&mut self) {
        // SAFETY: restoring the previously-saved termios on fd 0.
        unsafe {
            libc::tcsetattr(0, libc::TCSANOW, &self.orig);
        }
    }
}
/// Terminal size of stdout, from the kernel (TIOCGWINSZ) — the source of
/// truth in zellij panes, where no shell has exported COLUMNS.
fn terminal_size() -> Option<(u16, u16)> {
    // SAFETY: ioctl(2) on fd 1 with a valid winsize pointer.
    let mut ws = libc::winsize {
        ws_row: 0,
        ws_col: 0,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    if unsafe { libc::ioctl(libc::STDOUT_FILENO, libc::TIOCGWINSZ, &mut ws) } != 0 || ws.ws_col == 0
    {
        return None;
    }
    Some((ws.ws_col, ws.ws_row))
}

/// Keys pressed during the refresh window, read as one batch. Callers drop
/// batches that start with ESC and carry more bytes (arrows, function keys
/// — CSI sequences carry digits like `ESC [ 1 ; 2 C`), so embedded digits
/// never trigger a jump. `Err(())` means stdin is closed (EOF, or a hung-up
/// terminal) — the caller should stop polling.
fn stdin_keys(timeout_ms: i32) -> Result<Vec<u8>, ()> {
    let mut pfd = libc::pollfd {
        fd: 0,
        events: libc::POLLIN,
        revents: 0,
    };
    // SAFETY: poll(2) on a single stack pollfd.
    let ready = unsafe { libc::poll(&mut pfd, 1, timeout_ms) };
    if ready <= 0 {
        return Ok(Vec::new());
    }
    let mut buf = [0u8; 32];
    // SAFETY: read(2) up to 32 bytes from fd 0.
    let n = unsafe { libc::read(0, buf.as_mut_ptr() as *mut libc::c_void, buf.len()) };
    match n {
        0 => Err(()), // EOF — pane closed / piped input exhausted
        n if n > 0 => Ok(buf[..n as usize].to_vec()),
        // EINTR: no keys this time. Any other error (EIO on a hung-up pty)
        // won't clear, and poll would return at once forever after.
        _ if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted => {
            Ok(Vec::new())
        }
        _ => Err(()),
    }
}

/// First line of every layout `nibble sidebar --install` used to write.
const MANAGED_MARKER: &str = "// managed by nibble";

/// Zellij's platform config dir name under `dirs::config_dir()` (its
/// `ProjectDirs` for "org", "Zellij Contributors", "Zellij").
#[cfg(target_os = "macos")]
const ZELLIJ_PROJECT_DIR: &str = "org.Zellij-Contributors.Zellij";
#[cfg(not(target_os = "macos"))]
const ZELLIJ_PROJECT_DIR: &str = "zellij";

/// The config dir zellij reads: `$ZELLIJ_CONFIG_DIR`, else the first that
/// exists of `~/.config/zellij` and the platform dir (`$XDG_CONFIG_HOME/zellij`
/// on Linux, `~/Library/Application Support/org.Zellij-Contributors.Zellij`
/// on macOS). With neither present, `~/.config/zellij`, which zellij checks
/// first once it exists.
pub(crate) fn zellij_config_dir() -> PathBuf {
    pick_zellij_config_dir(
        std::env::var_os("ZELLIJ_CONFIG_DIR"),
        dirs::home_dir(),
        dirs::config_dir().map(|d| d.join(ZELLIJ_PROJECT_DIR)),
        |p| p.is_dir(),
    )
}

/// The config file zellij loads: `ZELLIJ_CONFIG_FILE` when set, otherwise
/// `config.kdl` in the config dir.
pub(crate) fn resolve_config_path(file: Option<std::ffi::OsString>, dir: PathBuf) -> PathBuf {
    file.filter(|f| !f.is_empty())
        .map_or_else(|| dir.join("config.kdl"), PathBuf::from)
}

fn pick_zellij_config_dir(
    env_dir: Option<std::ffi::OsString>,
    home: Option<PathBuf>,
    platform_dir: Option<PathBuf>,
    exists: impl Fn(&std::path::Path) -> bool,
) -> PathBuf {
    if let Some(dir) = env_dir.filter(|d| !d.is_empty()) {
        return PathBuf::from(dir);
    }
    let home_dir = home.map_or_else(
        || PathBuf::from(".config/zellij"),
        |h| h.join(".config/zellij"),
    );
    if exists(&home_dir) {
        return home_dir;
    }
    platform_dir.filter(|d| exists(d)).unwrap_or(home_dir)
}

/// Retire the sidebar layouts older versions installed (`default.kdl`, or
/// `nibble.kdl` beside a custom default).
fn sidebar_uninstall() -> Result<()> {
    let layouts_dir = zellij_config_dir().join("layouts");
    for name in ["default.kdl", "nibble.kdl"] {
        retire_sidebar_layout(&layouts_dir.join(name))?;
    }
    Ok(())
}

/// Retire one sidebar layout. Only a file nibble wrote (the marker is its
/// first line) is changed: it is backed up to `<name>.kdl.nibble-bak` and
/// replaced with zellij's stock bars rather than deleted, so a
/// `default_layout` naming it still resolves. A layout the template was
/// merged into is the user's: it is left alone, with a note. Re-running is a
/// no-op.
fn retire_sidebar_layout(path: &std::path::Path) -> Result<()> {
    let body = match std::fs::read_to_string(path) {
        Ok(body) => body,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e).with_context(|| format!("could not read {}", path.display())),
    };
    if body.starts_with(MANAGED_MARKER) {
        let backup = path.with_extension("kdl.nibble-bak");
        std::fs::write(&backup, &body)
            .with_context(|| format!("could not back up {}", path.display()))?;
        std::fs::write(path, stock_layout())
            .with_context(|| format!("could not rewrite {}", path.display()))?;
        println!(
            "Replaced the nibble sidebar layout {} with zellij's stock bars (backup: {})",
            path.display(),
            backup.display()
        );
    } else if body.contains(MANAGED_MARKER) {
        println!(
            "{} has the nibble sidebar merged in: remove its `nibble status --watch` pane by hand",
            path.display()
        );
    }
    Ok(())
}

/// What a retired sidebar layout becomes: zellij's tab bar and status bar.
fn stock_layout() -> String {
    format!(
        "// Was the nibble sidebar layout; now zellij's stock bars.\nlayout {{\n{}}}\n",
        crate::mux::BARS_TAB_TEMPLATE
    )
}

/// `nibble sidebar`: the always-on sidebar was replaced by the on-demand
/// `nibble agents` view. `--uninstall` still removes the layouts older
/// versions installed, `--install` says what replaced it, and anything else
/// opens the view, so keybindings from older installs keep working.
pub(crate) fn cmd_sidebar(
    db: &Database,
    install: bool,
    uninstall: bool,
    close: bool,
) -> Result<()> {
    if uninstall {
        return sidebar_uninstall();
    }
    if close {
        println!("There is no sidebar pane any more: Alt a opens `nibble agents`, q closes it.");
        return Ok(());
    }
    if install {
        anyhow::bail!(
            "the always-on sidebar was removed. Press Alt a (or run `nibble agents`) \
             in zellij for the agents in this session; `nibble keybinds --install` \
             sets up Alt a."
        );
    }
    cmd_agents(db)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An executable `zellij` stand-in running `body` under `sh`.
    fn fake_zellij(dir: &tempfile::TempDir, body: &str) -> String {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.path().join("zellij");
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path.to_string_lossy().into_owned()
    }

    /// Budget for fakes that hang: short, so the tests stay fast.
    const SHORT: std::time::Duration = std::time::Duration::from_millis(300);
    /// Budget for fakes that answer: generous, so a loaded CI box never
    /// mistakes a slow `sh` start-up for a hang.
    const AMPLE: std::time::Duration = std::time::Duration::from_secs(10);

    #[test]
    fn output_within_returns_output_of_a_child_that_finishes() {
        let out = output_within(
            std::process::Command::new("sh").args(["-c", "echo out; echo err >&2; exit 3"]),
            AMPLE,
        )
        .unwrap();
        assert_eq!(out.stdout, b"out\n");
        assert_eq!(out.stderr, b"err\n");
        assert_eq!(out.status.code(), Some(3));
    }

    #[test]
    fn output_within_kills_a_child_that_hangs() {
        let started = std::time::Instant::now();
        let err = output_within(
            std::process::Command::new("sh").args(["-c", "exec sleep 30"]),
            SHORT,
        )
        .unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::TimedOut);
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
    }

    #[test]
    fn output_within_is_bounded_when_a_descendant_holds_the_pipe() {
        let started = std::time::Instant::now();
        let err = output_within(
            std::process::Command::new("sh").args(["-c", "sleep 30 & echo '[]'"]),
            SHORT,
        )
        .unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::TimedOut);
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
    }

    #[test]
    fn output_within_reports_a_missing_program() {
        let err = output_within(
            &mut std::process::Command::new("/nonexistent/zellij"),
            AMPLE,
        )
        .unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::NotFound);
    }

    #[test]
    fn hung_list_panes_is_a_failed_sample_not_a_wedged_watcher() {
        let dir = tempfile::tempdir().unwrap();
        let zellij = fake_zellij(&dir, "exec sleep 30");
        let started = std::time::Instant::now();
        let err = list_zellij_panes_via(&zellij, Some("main"), SHORT).unwrap_err();
        assert!(
            matches!(&err, PaneListError::Failed(d) if d.contains("hung")),
            "{err:?}"
        );
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
    }

    #[test]
    fn list_panes_via_parses_and_classifies_answers() {
        let dir = tempfile::tempdir().unwrap();
        let ok = fake_zellij(&dir, "echo '[]'");
        assert!(list_zellij_panes_via(&ok, None, AMPLE).is_ok_and(|p| p.is_empty()));

        let dir = tempfile::tempdir().unwrap();
        let gone = fake_zellij(&dir, "echo 'Session main not found' >&2; exit 1");
        assert!(matches!(
            list_zellij_panes_via(&gone, Some("main"), AMPLE),
            Err(PaneListError::Gone(_))
        ));

        let missing = list_zellij_panes_via("/nonexistent/zellij", None, AMPLE).unwrap_err();
        assert!(
            matches!(&missing, PaneListError::Failed(d) if d.contains("not available")),
            "{missing:?}"
        );
    }

    #[test]
    fn hung_pane_probe_assumes_alive_and_returns() {
        let dir = tempfile::tempdir().unwrap();
        let zellij = fake_zellij(&dir, "exec sleep 30");
        let started = std::time::Instant::now();
        assert!(pane_alive_via(&zellij, 7, SHORT));
        assert!(started.elapsed() < std::time::Duration::from_secs(5));

        let dir = tempfile::tempdir().unwrap();
        let gone = fake_zellij(&dir, "echo 'Pane not found' >&2; exit 1");
        assert!(!pane_alive_via(&gone, 7, AMPLE));
    }

    #[test]
    fn zellij_config_dir_follows_zellij_lookup_order() {
        let home = Some(PathBuf::from("/h"));
        let platform = Some(PathBuf::from("/xdg/zellij"));
        let pick = |env: Option<&str>, existing: &[&str]| {
            let existing: Vec<PathBuf> = existing.iter().map(PathBuf::from).collect();
            pick_zellij_config_dir(env.map(Into::into), home.clone(), platform.clone(), |p| {
                existing.iter().any(|e| e == p)
            })
        };
        assert_eq!(pick(Some("/env"), &[]), PathBuf::from("/env"));
        assert_eq!(pick(Some(""), &[]), PathBuf::from("/h/.config/zellij"));
        assert_eq!(
            pick(None, &["/h/.config/zellij", "/xdg/zellij"]),
            PathBuf::from("/h/.config/zellij")
        );
        assert_eq!(pick(None, &["/xdg/zellij"]), PathBuf::from("/xdg/zellij"));
        assert_eq!(pick(None, &[]), PathBuf::from("/h/.config/zellij"));
        assert_eq!(
            pick_zellij_config_dir(None, None, None, |_| false),
            PathBuf::from(".config/zellij")
        );
    }
    use crate::models::AgentType;
    use crate::models::TaskContext;
    use std::collections::HashMap;
    use std::str::FromStr;

    fn task() -> Task {
        Task::new(
            "t1".to_string(),
            AgentType::from_str("pi").unwrap(),
            "Test task".to_string(),
            None,
            None,
        )
    }

    #[test]
    fn status_transition_running_clears_attention() {
        let mut t = task();
        t.attention_reason = Some("stale".into());
        assert!(apply_status_transition(&mut t, "running", None));
        assert_eq!(t.status, TaskStatus::Running);
        assert!(t.attention_reason.is_none());
        assert!(t.completed_at.is_none());
    }

    #[test]
    fn status_transition_blocked_sets_reason() {
        let mut t = task();
        assert!(apply_status_transition(
            &mut t,
            "blocked",
            Some("permission prompt: rm -rf")
        ));
        assert!(t.attention_reason.is_some());
        assert_eq!(
            t.attention_reason.as_deref(),
            Some("permission prompt: rm -rf")
        );
        // blocked sorts first
        assert_eq!(attention_state(&t), AttentionState::Blocked);
    }

    #[test]
    fn status_transition_blocked_default_reason() {
        let mut t = task();
        assert!(apply_status_transition(&mut t, "blocked", None));
        assert_eq!(t.attention_reason.as_deref(), Some("Needs input"));
        // empty message falls back too
        assert!(apply_status_transition(&mut t, "blocked", Some("")));
        assert_eq!(t.attention_reason.as_deref(), Some("Needs input"));
    }

    #[test]
    fn a_block_is_cleared_only_by_the_agent_that_raised_it() {
        let mut t = task();
        let report = |t: &mut Task, state: &str, by: Option<&str>| {
            apply_attributed_transition(t, state, Some("Question for you"), by).unwrap()
        };
        assert!(report(&mut t, "blocked", Some("main")));
        assert!(
            !report(&mut t, "running", Some("sub1")),
            "a subagent's work"
        );
        assert!(t.attention_reason.is_some(), "main's question still shows");
        assert!(report(&mut t, "running", Some("main")), "main moves on");
        assert!(t.attention_reason.is_none());

        assert!(report(&mut t, "blocked", Some("sub1")));
        report(&mut t, "running", Some("main"));
        assert!(
            t.attention_reason.is_some(),
            "main's work leaves sub1's block"
        );
        assert!(
            report(&mut t, "running", Some("sub1")),
            "answered: sub1 goes on"
        );
        assert!(t.attention_reason.is_none());

        assert!(report(&mut t, "blocked", Some("sub1")));
        assert!(report(&mut t, "completed", None), "Stop clears any block");
        assert!(
            !report(&mut t, "running", Some("sub1")),
            "a subagent doesn't wake an ended turn"
        );
        let extra = &t.context.as_ref().unwrap().extra;
        assert!(!extra.contains_key(BLOCKS_KEY), "forgotten once cleared");
    }

    #[test]
    fn two_agents_blocked_at_once_each_clear_only_their_own() {
        let mut t = task();
        let say = |t: &mut Task, state: &str, msg: &str, by: &str| {
            apply_attributed_transition(t, state, Some(msg), Some(by)).unwrap()
        };
        assert!(say(&mut t, "blocked", "Question for you", "main"));
        assert!(say(&mut t, "blocked", "Permission required: Bash", "a1"));
        assert_eq!(
            t.attention_reason.as_deref(),
            Some("Permission required: Bash")
        );

        // The subagent ends: its block goes, main's question still shows.
        assert!(say(&mut t, "released", "", "a1"));
        assert_eq!(t.attention_reason.as_deref(), Some("Question for you"));
        assert_eq!(attention_state(&t), AttentionState::Blocked);

        // Again, the other way round: main answers first.
        assert!(say(&mut t, "blocked", "Permission required: Edit", "a2"));
        assert!(say(&mut t, "running", "", "main"));
        assert_eq!(
            t.attention_reason.as_deref(),
            Some("Permission required: Edit")
        );
        assert!(!say(&mut t, "running", "", "a9"), "an agent with no block");
        assert!(say(&mut t, "running", "", "a2"));
        assert!(t.attention_reason.is_none());
        assert_eq!(t.status, TaskStatus::Running);
    }

    /// Reports in the order Claude Code sends them: `(state, reason, by)`.
    fn replay(t: &mut Task, reports: &[(&str, Option<&str>, Option<&str>)]) {
        for (state, reason, by) in reports {
            apply_attributed_transition(t, state, *reason, *by).unwrap();
        }
    }

    #[test]
    fn a_subagent_never_leaves_an_ended_turn_looking_busy() {
        let perm = Some("Permission required: Bash");
        let ended_turn = [("running", None, None), ("completed", None, None)];
        // A background subagent, after the main turn's Stop: blocked, then
        // denied and ended; approved, working, then ended; never blocked.
        for tail in [
            vec![
                ("blocked", perm, Some("a1")),
                ("released", None, Some("a1")),
            ],
            vec![
                ("blocked", perm, Some("a1")),
                ("running", None, Some("a1")),
                ("released", None, Some("a1")),
            ],
            vec![
                ("running", None, Some("a1")),
                ("released", None, Some("a1")),
            ],
        ] {
            let mut t = task();
            replay(&mut t, &ended_turn);
            replay(&mut t, &tail);
            assert_eq!(t.status, TaskStatus::Completed, "{tail:?}");
            assert!(t.attention_reason.is_none(), "{tail:?}");
            let left = t.context.as_ref().map(|c| &c.extra);
            assert!(
                left.is_none_or(|e| !e.contains_key(MAIN_STATE_KEY) && !e.contains_key(BLOCKS_KEY))
            );
        }

        // Mid-turn, the row goes back to working once the block is gone.
        let mut t = task();
        replay(
            &mut t,
            &[
                ("running", None, None),
                ("blocked", Some("Q"), Some("a2")),
                ("released", None, Some("a2")),
            ],
        );
        assert_eq!(t.status, TaskStatus::Running);
    }

    #[test]
    fn a_block_that_still_shows_keeps_its_timestamp() {
        let mut t = task();
        replay(
            &mut t,
            &[
                ("running", None, None),
                ("blocked", Some("Question for you"), Some("main")),
                ("blocked", Some("Permission required: Bash"), Some("a1")),
            ],
        );
        let shown = t.completed_at;
        // Main's block was not the one showing: a1's prompt stays as it was.
        apply_attributed_transition(&mut t, "running", None, Some("main")).unwrap();
        assert_eq!(
            t.attention_reason.as_deref(),
            Some("Permission required: Bash")
        );
        assert_eq!(t.completed_at, shown);
        apply_attributed_transition(&mut t, "running", None, Some("a1")).unwrap();
        assert_eq!(t.status, TaskStatus::Running, "main was answered first");
    }

    #[test]
    fn a_block_shown_again_keeps_the_stamp_it_was_raised_with() {
        let question = Some("Question for you");
        let mut t = task();
        replay(
            &mut t,
            &[("running", None, None), ("blocked", question, Some("main"))],
        );
        let raised = t.completed_at;
        std::thread::sleep(std::time::Duration::from_millis(5));
        replay(
            &mut t,
            &[("blocked", Some("Permission required: Bash"), Some("a1"))],
        );
        assert_ne!(t.completed_at, raised, "a1's prompt is new");
        std::thread::sleep(std::time::Duration::from_millis(5));
        // a1 is answered, or ends: main's question is the one posted before.
        for end in ["running", "released"] {
            let mut t = t.clone();
            replay(&mut t, &[(end, None, Some("a1"))]);
            assert_eq!(t.attention_reason.as_deref(), question, "{end}");
            assert_eq!(t.completed_at, raised, "{end}");
        }
    }

    #[test]
    fn an_agent_repeating_its_block_is_the_same_prompt() {
        let mut t = task();
        replay(
            &mut t,
            &[("running", None, None), ("blocked", None, Some("main"))],
        );
        let raised = t.completed_at;
        std::thread::sleep(std::time::Duration::from_millis(5));
        replay(&mut t, &[("blocked", Some(""), Some("main"))]);
        assert_eq!(t.attention_reason.as_deref(), Some("Needs input"));
        assert_eq!(t.completed_at, raised);
    }

    #[test]
    fn blocks_stored_without_stamps_still_read() {
        let mut t = task();
        replay(
            &mut t,
            &[
                ("running", None, None),
                ("blocked", Some("Q"), Some("main")),
            ],
        );
        let extra = &mut t.context.as_mut().unwrap().extra;
        extra.insert(BLOCKS_KEY.to_string(), serde_json::json!([["main", "Q"]]));
        assert_eq!(shown_block_agent(&t).as_deref(), Some("main"));
        let raised = t.completed_at;
        std::thread::sleep(std::time::Duration::from_millis(5));
        replay(&mut t, &[("blocked", Some("Q"), Some("main"))]);
        assert_eq!(t.completed_at, raised, "a repeat is the same prompt");
        replay(&mut t, &[("blocked", Some("P"), Some("a1"))]);
        replay(&mut t, &[("released", None, Some("a1"))]);
        assert_eq!(t.attention_reason.as_deref(), Some("Q"));
        replay(&mut t, &[("running", None, Some("main"))]);
        assert_eq!(t.status, TaskStatus::Running);
    }

    #[test]
    fn the_same_prompt_from_another_agent_is_a_new_prompt() {
        let perm = Some("Permission required: Bash");
        let mut t = task();
        replay(
            &mut t,
            &[("running", None, None), ("blocked", perm, Some("a1"))],
        );
        let first = t.completed_at;
        std::thread::sleep(std::time::Duration::from_millis(5));
        replay(&mut t, &[("blocked", perm, Some("a2"))]);
        let second = t.completed_at;
        assert_ne!(second, first, "a2's prompt is posted");
        std::thread::sleep(std::time::Duration::from_millis(5));
        // a1 is answered: a2's prompt, already showing, keeps its stamp.
        replay(&mut t, &[("running", None, Some("a1"))]);
        assert_eq!(t.completed_at, second);
        assert_eq!(t.attention_reason.as_deref(), perm);
    }

    #[test]
    fn an_empty_by_is_no_by() {
        let mut t = task();
        replay(
            &mut t,
            &[("running", None, None), ("blocked", Some("Q"), Some("a1"))],
        );
        assert!(!apply_attributed_transition(&mut t, "released", None, Some("")).unwrap());
        assert_eq!(t.attention_reason.as_deref(), Some("Q"));
    }

    #[test]
    fn a_block_without_by_outlasts_a_subagents_release() {
        let mut t = task();
        replay(
            &mut t,
            &[
                ("running", None, None),
                ("blocked", Some("Rate limited"), None),
                ("blocked", Some("Q"), Some("a1")),
                ("released", None, Some("a1")),
            ],
        );
        assert_eq!(t.attention_reason.as_deref(), Some("Rate limited"));
        replay(&mut t, &[("running", None, Some("a2"))]);
        assert!(t.attention_reason.is_none(), "anyone's work clears it");
        assert_eq!(t.status, TaskStatus::Running);
    }

    #[test]
    fn report_runs_through_one_path_and_never_creates_rows_to_release() {
        let tmp = tempfile::TempDir::new().unwrap();
        let db = Database::open(tmp.path().join("t.db")).unwrap();
        apply_report(
            &db,
            "ghost",
            StatusReport {
                state: "released",
                reason: None,
                by: Some("a1"),
            },
        )
        .unwrap();
        apply_report(
            &db,
            "ghost",
            StatusReport {
                state: "exited",
                reason: None,
                by: None,
            },
        )
        .unwrap();
        assert!(db.get_task_by_id("ghost").unwrap().is_none());

        apply_report(
            &db,
            "t",
            StatusReport {
                state: "blocked",
                reason: Some("Question for you"),
                by: Some("main"),
            },
        )
        .unwrap();
        apply_report(
            &db,
            "t",
            StatusReport {
                state: "working",
                reason: None,
                by: Some("a1"),
            },
        )
        .unwrap();
        let t = db.get_task_by_id("t").unwrap().unwrap();
        assert_eq!(t.attention_reason.as_deref(), Some("Question for you"));
        // quota-watch reports without --by: applies and drops every block.
        apply_report(
            &db,
            "t",
            StatusReport {
                state: "working",
                reason: None,
                by: None,
            },
        )
        .unwrap();
        let t = db.get_task_by_id("t").unwrap().unwrap();
        assert!(t.attention_reason.is_none());
        assert!(apply_report(
            &db,
            "t",
            StatusReport {
                state: "bogus",
                reason: None,
                by: None
            }
        )
        .is_err());
    }

    #[test]
    fn an_unattributed_block_is_cleared_by_anyone() {
        let mut t = task();
        assert!(apply_attributed_transition(&mut t, "blocked", None, None).unwrap());
        assert!(apply_attributed_transition(&mut t, "running", None, Some("sub1")).unwrap());
        assert!(t.attention_reason.is_none());
        assert!(apply_attributed_transition(&mut t, "bogus", None, None).is_err());
    }

    #[test]
    fn an_ending_subagent_releases_only_its_own_block() {
        let mut t = task();
        let report = |t: &mut Task, state: &str, by: Option<&str>| {
            apply_attributed_transition(t, state, Some("Permission required: Bash"), by).unwrap()
        };
        assert!(report(&mut t, "blocked", Some("sub1")));
        assert!(
            !report(&mut t, "released", Some("sub2")),
            "another subagent"
        );
        assert!(!report(&mut t, "released", None), "nobody in particular");
        assert!(t.attention_reason.is_some());
        assert!(report(&mut t, "released", Some("sub1")));
        assert!(t.attention_reason.is_none());
        assert_eq!(t.status, TaskStatus::Running);
        assert!(
            !report(&mut t, "released", Some("sub1")),
            "nothing left to release"
        );

        assert!(report(&mut t, "blocked", Some("main")));
        assert!(
            !report(&mut t, "released", Some("sub1")),
            "main's question stays"
        );
        assert!(t.attention_reason.is_some());
    }

    #[test]
    fn status_transition_unknown_state_rejected() {
        let mut t = task();
        assert!(!apply_status_transition(&mut t, "bogus", None));
        assert!(!apply_status_transition(&mut t, "RUNNING", None));
    }

    #[test]
    fn stale_running_row_renders_idle() {
        let mut stale = task();
        apply_status_transition(&mut stale, "running", None);
        stale.updated_at = chrono::Utc::now() - chrono::Duration::seconds(STALE_RUNNING_SECS + 60);
        assert_eq!(
            attention_state(&stale),
            AttentionState::Idle,
            "silent running row demotes to idle"
        );

        let mut fresh = task();
        apply_status_transition(&mut fresh, "running", None);
        assert_eq!(attention_state(&fresh), AttentionState::Running);

        // Blocked never demotes — a live blocked agent is silent by nature.
        let mut blocked = task();
        apply_status_transition(&mut blocked, "blocked", Some("approve bash"));
        blocked.updated_at =
            chrono::Utc::now() - chrono::Duration::seconds(STALE_RUNNING_SECS + 60);
        assert_eq!(attention_state(&blocked), AttentionState::Blocked);
    }

    #[test]
    fn render_two_lines_and_multibyte_safe() {
        let mut t = task();
        t.title = "🚧 emoji 标题 that is quite long indeed".to_string();
        let out = render_status(&[&t], 30, false, false, None);
        let lines: Vec<&str> = out.lines().collect();
        assert_eq!(lines.len(), 2, "two lines per task: {out}");
        assert!(out.contains("Pi"), "agent label present");
        // truncation must not split a multibyte char (would panic or garble)
        assert!(lines[0].chars().count() <= 30 + 4, "respects width");
    }

    #[test]
    fn render_window_task_shows_sandbox_location() {
        let mut t = task();
        let ctx = t.context.get_or_insert_default();
        ctx.extra.insert(
            "parent_task_id".to_string(),
            serde_json::Value::String("parent-1".to_string()),
        );
        let out = render_status(&[&t], 40, false, false, None);
        assert!(
            out.contains("sandbox window"),
            "window rows locate in the sandbox: {out}"
        );
        assert!(
            !out.contains("host"),
            "window rows must not claim host: {out}"
        );
    }

    #[test]
    fn render_plain_task_shows_host_location() {
        let t = task();
        let out = render_status(&[&t], 40, false, false, None);
        assert!(
            out.contains("host"),
            "plain rows keep the host location: {out}"
        );
    }

    #[test]
    fn render_numbered_shows_keys() {
        let t = task();
        let out = render_status(&[&t], 30, true, false, None);
        assert!(out.contains("1\x1b[2m)\x1b[0m"), "numbered key prefix");
        let plain = render_status(&[&t], 30, false, false, None);
        assert!(!plain.contains("1\u{1b}[2m)"), "plain render has no keys");
    }

    #[test]
    fn render_marks_match_traffic_light_semantics() {
        let mut blocked = task();
        apply_status_transition(&mut blocked, "blocked", Some("approve bash"));
        let mut working = task();
        apply_status_transition(&mut working, "running", None);
        let mut idle = task();
        apply_status_transition(&mut idle, "completed", None);
        let mut gone = task();
        apply_status_transition(&mut gone, "exited", None);

        let out = render_status(&[&blocked, &working, &idle, &gone], 40, false, false, None);
        let first_lines: Vec<&str> = out.lines().step_by(2).collect();
        assert!(first_lines[0].starts_with('!'), "blocked shows ! : {out}");
        assert!(first_lines[1].starts_with('●'), "working shows ● : {out}");
        assert!(first_lines[2].starts_with('●'), "idle shows ● : {out}");
        assert!(first_lines[3].starts_with('·'), "exited shows · : {out}");

        let colored = render_status(&[&working], 40, false, true, None);
        assert!(
            colored.contains("\x1b[38;5;208m●\x1b[0m"),
            "working mark is orange: {colored}"
        );
    }

    #[test]
    fn render_topic_line_from_pane_title() {
        let t = task(); // task_id "t1"
        let by_task: PaneTopics = (
            [("t1".to_string(), "fixing sidebar legend".to_string())].into(),
            [].into(),
        );
        let out = render_status(&[&t], 40, false, false, Some(&by_task));
        assert!(
            out.contains("fixing sidebar legend"),
            "topic by task id: {out}"
        );
        assert_eq!(out.lines().count(), 3, "topic line added under the row");

        // Fallback: topic keyed by the recorded zellij pane id.
        let mut t2 = task();
        t2.context = Some(TaskContext {
            url: None,
            project_path: None,
            session_id: None,
            claude_session_id: None,
            extra: HashMap::from([(
                "zellij_pane_id".to_string(),
                serde_json::Value::Number(7u32.into()),
            )]),
        });
        let by_pane: PaneTopics = ([].into(), [(7u32, "by pane".to_string())].into());
        let out = render_status(&[&t2], 40, false, false, Some(&by_pane));
        assert!(out.contains("by pane"), "topic by pane id: {out}");

        // No topic reported → plain two-line row, no stray line.
        let out = render_status(&[&t], 40, false, false, None);
        assert_eq!(out.lines().count(), 2, "no topic, no extra line: {out}");
    }

    #[test]
    fn topic_keeps_first_substantive_prompt() {
        let mut t = task();
        assert!(
            !apply_topic(&mut t, "/clear", false),
            "slash commands skipped"
        );
        assert!(!apply_topic(&mut t, "  \n ", false), "blank text skipped");
        assert!(topic_of(&t).is_none());

        assert!(apply_topic(&mut t, "\n  Add a   topic\nline two", false));
        assert_eq!(topic_of(&t), Some("Add a topic"), "first line, collapsed");
        assert!(
            !apply_topic(&mut t, "yes", false),
            "follow-ups keep the first"
        );
        assert_eq!(topic_of(&t), Some("Add a topic"));

        assert!(apply_topic(&mut t, "new direction", true));
        assert_eq!(topic_of(&t), Some("new direction"));
        assert!(apply_topic(&mut t, "", true), "replace with empty clears");
        assert!(topic_of(&t).is_none());
        assert!(!apply_topic(&mut t, "", true), "clearing twice is a no-op");
    }

    #[test]
    fn topic_is_capped() {
        let mut t = task();
        apply_topic(&mut t, &"x".repeat(500), false);
        assert_eq!(
            topic_of(&t).map(|s| s.chars().count()),
            Some(TOPIC_MAX_CHARS + 1)
        );
    }

    #[test]
    fn reported_topic_wins_over_pane_title() {
        let mut t = task();
        apply_topic(&mut t, "fix the sidebar", false);
        let panes: PaneTopics = (
            [("t1".to_string(), "pane says".to_string())].into(),
            [].into(),
        );
        let out = render_status(&[&t], 40, false, false, Some(&panes));
        assert!(
            out.contains("fix the sidebar") && !out.contains("pane says"),
            "{out}"
        );
        // Reported topic shows even outside zellij (no pane topics).
        let out = render_status(&[&t], 40, false, false, None);
        assert!(out.contains("fix the sidebar"), "{out}");
    }

    #[test]
    fn pane_title_echoing_repo_is_not_a_topic() {
        assert!(echoes_title("[nibble:main]", "[nibble:main]"));
        assert!(echoes_title("- shellment-platform", "[shellment-platform]"));
        assert!(echoes_title("nibble", "[nibble:main]"));
        assert!(!echoes_title("fixing sidebar legend", "[nibble:main]"));

        let mut t = task();
        t.title = "[nibble:main]".into();
        let panes: PaneTopics = (
            [("t1".to_string(), "[nibble:main]".to_string())].into(),
            [].into(),
        );
        let out = render_status(&[&t], 40, false, false, Some(&panes));
        assert_eq!(out.lines().count(), 2, "echoed title adds no line: {out}");
    }

    #[test]
    fn row_keys_extend_past_nine_without_quit() {
        assert_eq!(row_key(0), Some('1'));
        assert_eq!(row_key(8), Some('9'));
        assert_eq!(row_key(9), Some('a'));
        assert_eq!(row_key(33), Some('z'));
        assert_eq!(row_key(34), None);
        assert!((0..34).all(|i| row_key(i) != Some('q')), "q stays quit");
        assert!((0..34).all(|i| key_row(row_key(i).unwrap() as u8) == Some(i)));
        assert_eq!(key_row(b'q'), None);
        assert_eq!(key_row(b'0'), None);

        let tasks: Vec<Task> = (0..12).map(|_| task()).collect();
        let refs: Vec<&Task> = tasks.iter().collect();
        let out = render_status(&refs, 40, true, false, None);
        assert!(
            out.contains("9\u{1b}[2m)") && out.contains("c\u{1b}[2m)"),
            "{out}"
        );
    }

    #[test]
    fn legend_shown_in_watch_mode_wide_panes_only() {
        let t = task();
        let wide = render_status(&[&t], 40, true, false, None);
        assert!(
            wide.contains("! needs input · ● working · ● ready"),
            "full legend in wide sidebar: {wide}"
        );
        let compact = render_status(&[&t], 30, true, false, None);
        assert!(
            compact.contains("! input · ● busy · ● ready"),
            "compact legend in narrow sidebar: {compact}"
        );
        let narrow = render_status(&[&t], 20, true, false, None);
        assert!(
            !narrow.contains("needs input"),
            "too narrow drops legend: {narrow}"
        );
        let oneshot = render_status(&[&t], 40, false, false, None);
        assert!(
            !oneshot.contains("needs input"),
            "legend is watch-only: {oneshot}"
        );
    }

    #[test]
    fn config_file_env_wins_over_the_config_dir() {
        let dir = PathBuf::from("/cfg");
        assert_eq!(
            resolve_config_path(Some("/other.kdl".into()), dir.clone()),
            PathBuf::from("/other.kdl")
        );
        assert_eq!(
            resolve_config_path(Some(std::ffi::OsString::new()), dir.clone()),
            dir.join("config.kdl")
        );
        assert_eq!(
            resolve_config_path(None, dir.clone()),
            dir.join("config.kdl")
        );
    }

    #[test]
    fn session_read_from_context_extra() {
        let mut t = task();
        assert_eq!(session_of(&t), None);
        let mut ctx = crate::models::TaskContext::default();
        crate::models::stamp_zellij(&mut ctx.extra, Some(3), Some("work"));
        t.context = Some(ctx);
        assert_eq!(session_of(&t), Some("work"));
        assert_eq!(pane_id_of(&t), Some(3));
    }

    #[test]
    fn pane_id_read_from_context_extra() {
        let mut t = task();
        assert_eq!(pane_id_of(&t), None, "no context → no pane");
        let mut ctx = crate::models::TaskContext::default();
        ctx.extra.insert(
            "zellij_pane_id".to_string(),
            serde_json::Value::Number(42u32.into()),
        );
        t.context = Some(ctx);
        assert_eq!(pane_id_of(&t), Some(42));
    }

    #[test]
    fn terminal_pane_tab_skips_plugin_pane_ids() {
        // Zellij reuses pane ids across plugin and terminal panes; the
        // plugin (tab-bar) pane 6 sits in an earlier tab than the terminal
        // pane 6 hosting the agent.
        let pane = |id: u32, tab_id: u32, is_plugin: bool| ZellijPane {
            id,
            is_plugin,
            title: if is_plugin {
                "zellij:tab-bar"
            } else {
                "[malone-suite:main]"
            }
            .into(),
            tab_id,
            ..Default::default()
        };
        let panes = [pane(6, 2, true), pane(6, 3, false)];
        assert_eq!(terminal_pane_tab(&panes, 6), Some(3), "terminal pane's tab");
        assert_eq!(terminal_pane_tab(&panes, 99), None, "unknown pane");
    }

    #[test]
    fn picker_keys_pick_rows_and_close() {
        assert_eq!(picker_key(b"1"), PickerKey::Pick(0));
        assert_eq!(picker_key(b"a"), PickerKey::Pick(9));
        assert_eq!(picker_key(b"q"), PickerKey::Quit);
        assert_eq!(picker_key(&[0x1b]), PickerKey::Quit, "lone Esc");
        assert_eq!(picker_key(&[0x03]), PickerKey::Quit, "Ctrl-C");
        assert_eq!(picker_key(b"\x1b[A"), PickerKey::Nothing, "arrow key");
        assert_eq!(picker_key(b""), PickerKey::Nothing);
        assert_eq!(picker_key(b"!"), PickerKey::Unknown('!'));
        assert_eq!(picker_key(b"2q"), PickerKey::Pick(1), "first key counts");
    }

    fn agent_in(id: &str, pane: u32, status: TaskStatus) -> Task {
        let mut t = task();
        t.task_id = id.to_string();
        t.status = status;
        let mut ctx = TaskContext::default();
        crate::models::stamp_zellij(&mut ctx.extra, Some(pane), Some("main"));
        t.context = Some(ctx);
        t
    }

    #[test]
    fn session_agents_put_blocked_first_then_tab_order() {
        let mut blocked = agent_in("blocked", 3, TaskStatus::Running);
        blocked.attention_reason = Some("Permission required".into());
        let tasks = vec![
            agent_in("idle", 1, TaskStatus::Completed),
            agent_in("working", 2, TaskStatus::Running),
            blocked,
        ];
        let pane = |id: u32, tab: u32| ZellijPane {
            id,
            tab_position: tab,
            pane_command: Some("claude".into()),
            ..Default::default()
        };
        let panes = [pane(1, 0), pane(2, 1), pane(3, 2)];
        let rows = session_agents(&panes, &tasks, "main", None, &|_| true);
        let ids: Vec<&str> = rows.iter().map(|(_, t)| t.task_id.as_str()).collect();
        assert_eq!(ids, vec!["blocked", "working", "idle"]);
    }

    #[test]
    fn session_agents_leave_out_exited_tasks_of_restoring_panes() {
        let old = agent_in("old", 9, TaskStatus::Exited);
        let restoring = ZellijPane {
            id: 5,
            terminal_command: Some("nibble mux --resume 'old'".into()),
            pane_command: Some("nibble mux --resume 'old'".into()),
            ..Default::default()
        };
        assert!(session_agents(&[restoring], &[old], "main", None, &|_| true).is_empty());
    }

    #[test]
    fn a_sandbox_jumps_to_its_newest_window() {
        let window = |id: &str, created: i64| {
            let mut t = agent_in(id, 0, TaskStatus::Running);
            t.created_at = chrono::DateTime::from_timestamp(created, 0).unwrap();
            t.context.as_mut().unwrap().extra.insert(
                crate::models::PARENT_TASK_KEY.into(),
                serde_json::json!("box"),
            );
            t
        };
        let pane = |id: u32| ZellijPane {
            id,
            ..Default::default()
        };
        let rows = vec![
            (pane(3), window("w-new", 200)),
            (pane(2), window("w-old", 100)),
        ];
        assert_eq!(pane_for_task(&rows, "w-old"), Some(2), "a window itself");
        assert_eq!(pane_for_task(&rows, "box"), Some(3), "container → newest");
        assert_eq!(pane_for_task(&rows, "nope"), None);
    }

    #[test]
    fn sidebar_install_says_what_replaced_it() {
        let tmp = tempfile::TempDir::new().unwrap();
        let db = Database::open(tmp.path().join("t.db")).unwrap();
        let err = cmd_sidebar(&db, true, false, false)
            .unwrap_err()
            .to_string();
        assert!(err.contains("Alt a"), "{err}");
        assert!(
            cmd_sidebar(&db, false, false, true).is_ok(),
            "--close is a no-op"
        );
    }

    #[test]
    fn retiring_a_sidebar_layout_keeps_a_backup_and_a_valid_layout() {
        let tmp = tempfile::TempDir::new().unwrap();
        let ours = tmp.path().join("nibble.kdl");
        let theirs = tmp.path().join("default.kdl");
        let written = "// managed by nibble — sidebar on every tab.\nlayout {}\n";
        let merged = "layout {\n// managed by nibble — sidebar on every tab.\n}\n";
        std::fs::write(&ours, written).unwrap();
        std::fs::write(&theirs, merged).unwrap();

        retire_sidebar_layout(&ours).unwrap();
        retire_sidebar_layout(&theirs).unwrap();
        retire_sidebar_layout(&tmp.path().join("missing.kdl")).unwrap();

        let replaced = std::fs::read_to_string(&ours).unwrap();
        assert!(replaced.contains("zellij:tab-bar"), "{replaced}");
        assert!(!replaced.contains("--watch"));
        let backup = tmp.path().join("nibble.kdl.nibble-bak");
        assert_eq!(std::fs::read_to_string(&backup).unwrap(), written);
        assert_eq!(
            std::fs::read_to_string(&theirs).unwrap(),
            merged,
            "user's own"
        );

        retire_sidebar_layout(&ours).unwrap();
        assert_eq!(
            std::fs::read_to_string(&ours).unwrap(),
            replaced,
            "idempotent"
        );
        assert_eq!(std::fs::read_to_string(&backup).unwrap(), written);
    }

    #[test]
    fn goto_refuses_an_agent_of_another_session() {
        let tmp = tempfile::TempDir::new().unwrap();
        let db = Database::open(tmp.path().join("t.db")).unwrap();
        let mut t = agent_in("elsewhere", 7, TaskStatus::Running);
        crate::models::stamp_zellij(&mut t.context.as_mut().unwrap().extra, None, Some("work"));
        let err = focus_task_pane(&db, "main", &t).unwrap_err().to_string();
        assert!(err.contains("'work'"), "{err}");
    }

    #[test]
    fn resolve_task_by_prefix() {
        let tmp = tempfile::TempDir::new().unwrap();
        let db = Database::open(tmp.path().join("t.db")).unwrap();
        let mut a = task();
        a.task_id = "aaaa1111-0000-0000-0000-000000000000".to_string();
        let mut b = task();
        b.task_id = "bbbb2222-0000-0000-0000-000000000000".to_string();
        db.insert_task(&a).unwrap();
        db.insert_task(&b).unwrap();

        let hit = resolve_task(&db, "aaaa").unwrap();
        assert_eq!(hit.task_id, a.task_id);
        assert!(resolve_task(&db, "zzzz").is_err(), "unknown prefix errors");
        assert!(resolve_task(&db, "0").is_err(), "ambiguous/unknown errors");
    }
}

// ── Pane management (ported from the pre-split main.rs during the
// origin/main integration) ────────────────────────────────────────────────────
use std::collections::HashMap;
use std::path::PathBuf;

const SIDEBAR_PANE_NAME: &str = "nibble";

/// One pane from `zellij action list-panes --all --json`: the single typed
/// view of that output, shared by `nibble agents`, `nibble goto`, quota-watch
/// and the `nibble mux` watcher.
#[derive(Debug, Clone, Default, serde::Deserialize)]
pub(crate) struct ZellijPane {
    pub(crate) id: u32,
    #[serde(default)]
    pub(crate) is_plugin: bool,
    /// The pane's process has exited (zellij keeps the pane open).
    #[serde(default)]
    pub(crate) exited: bool,
    #[serde(default)]
    pub(crate) title: String,
    #[serde(default)]
    pub(crate) pane_x: u16,
    #[serde(default)]
    pub(crate) pane_y: u16,
    #[serde(default)]
    pub(crate) tab_id: u32,
    #[serde(default)]
    pub(crate) tab_position: u32,
    #[serde(default)]
    pub(crate) tab_name: String,
    /// Command the pane was created with (e.g. a layout's command pane);
    /// `None` for a plain shell pane.
    #[serde(default)]
    pub(crate) terminal_command: Option<String>,
    /// The pane's foreground process for shell panes. For command panes
    /// zellij keeps reporting `terminal_command` here.
    #[serde(default)]
    pub(crate) pane_command: Option<String>,
    #[serde(default)]
    pub(crate) pane_cwd: Option<String>,
}

/// Shells whose presence as a pane's foreground process means no agent runs
/// there (the agent exited back to the prompt, or never started).
const SHELLS: &[&str] = &[
    "sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "csh", "nu", "elvish", "xonsh",
];

/// Whether a pane's foreground command is a plain shell.
pub(crate) fn is_shell(command: &str) -> bool {
    let Some(program) = command.split_whitespace().next() else {
        return false;
    };
    let base = program.rsplit('/').next().unwrap_or(program);
    SHELLS.contains(&base.trim_start_matches('-'))
}

/// Whether a pane is back at a plain shell prompt (no agent in it). For a
/// command pane zellij reports the launch command as `pane_command` too, so
/// only a reading that differs from the launch command says what runs in
/// the foreground.
pub(crate) fn pane_at_shell(pane: &ZellijPane) -> bool {
    pane.pane_command != pane.terminal_command && pane.pane_command.as_deref().is_some_and(is_shell)
}

/// Why listing a session's panes failed.
#[derive(Debug, PartialEq)]
pub(crate) enum PaneListError {
    /// The session does not exist (or is dead).
    Gone(String),
    /// zellij could not be run, failed otherwise, or printed unparseable JSON.
    Failed(String),
}

/// List the panes of `session`, or of the session this process runs in
/// when `None`.
pub(crate) fn list_zellij_panes(
    session: Option<&str>,
) -> std::result::Result<Vec<ZellijPane>, PaneListError> {
    list_zellij_panes_via("zellij", session, ZELLIJ_CALL_TIMEOUT)
}

/// How long one zellij query may run before we give up on it. A healthy
/// `list-panes` or `rename-pane` answers in milliseconds; zellij has been
/// seen to hang on one forever at 100% CPU (sampled as a session was being
/// created), which wedged the mux watcher — and its session lock — for days.
pub(crate) const ZELLIJ_CALL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// Run `cmd` to completion like [`std::process::Command::output`], but give
/// up with an [`std::io::ErrorKind::TimedOut`] error if it has not exited
/// and closed its output within `timeout`. stdin is closed. The child runs in
/// its own process group, so on timeout the whole group is killed: a
/// descendant still holding stdout/stderr dies with it, and the pipe-drain
/// threads end instead of leaking.
pub(crate) fn output_within(
    cmd: &mut std::process::Command,
    timeout: std::time::Duration,
) -> std::io::Result<std::process::Output> {
    use std::io::Read;
    use std::os::unix::process::CommandExt;
    use std::process::Stdio;
    use std::thread::JoinHandle;

    // Drain both pipes concurrently so a chatty child never blocks on a
    // full pipe while we wait for it to exit.
    fn drain<R: Read + Send + 'static>(pipe: Option<R>) -> JoinHandle<Vec<u8>> {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut p) = pipe {
                let _ = p.read_to_end(&mut buf);
            }
            buf
        })
    }

    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0)
        .spawn()?;
    let pgid = child.id() as libc::pid_t;
    let out = drain(child.stdout.take());
    let err = drain(child.stderr.take());

    let deadline = std::time::Instant::now() + timeout;
    let mut status = None;
    // Done once the child has exited *and* both pipes hit EOF; a descendant
    // that inherited a pipe keeps it open past the child's exit.
    let outcome = loop {
        if status.is_none() {
            match child.try_wait() {
                Ok(s) => status = s,
                Err(e) => break Err(e),
            }
        }
        if let Some(s) = status.filter(|_| out.is_finished() && err.is_finished()) {
            break Ok(s);
        }
        if std::time::Instant::now() >= deadline {
            break Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                format!("no answer after {}s, killed it", timeout.as_secs_f32()),
            ));
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    };
    match outcome {
        Ok(status) => Ok(std::process::Output {
            status,
            stdout: out.join().unwrap_or_default(),
            stderr: err.join().unwrap_or_default(),
        }),
        Err(e) => {
            // SAFETY: plain kill(2) on the group we created; the group id
            // cannot be reused while any member (the unreaped child or a
            // descendant) is alive, and ESRCH when none is left is harmless.
            unsafe { libc::kill(-pgid, libc::SIGKILL) };
            let _ = child.wait(); // reap it if it was still running
            Err(e)
        }
    }
}

/// [`list_zellij_panes`] with the zellij binary and time budget passed in,
/// so tests can stand in a fake that hangs.
fn list_zellij_panes_via(
    program: &str,
    session: Option<&str>,
    timeout: std::time::Duration,
) -> std::result::Result<Vec<ZellijPane>, PaneListError> {
    let mut cmd = std::process::Command::new(program);
    if let Some(name) = session {
        cmd.args(["--session", name]);
    }
    cmd.args(["action", "list-panes", "--all", "--json"]);
    let output = output_within(&mut cmd, timeout).map_err(|e| {
        PaneListError::Failed(if e.kind() == std::io::ErrorKind::TimedOut {
            format!("zellij list-panes hung ({e})")
        } else {
            format!("zellij not available ({e})")
        })
    })?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(
            if detail.contains("not found") || detail.contains("No active") {
                PaneListError::Gone(detail)
            } else {
                PaneListError::Failed(detail)
            },
        );
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|e| PaneListError::Failed(format!("could not parse zellij pane list: {e}")))
}

fn zellij_panes() -> Result<Vec<ZellijPane>> {
    list_zellij_panes(None).map_err(|e| {
        let detail = match e {
            PaneListError::Gone(d) | PaneListError::Failed(d) => d,
        };
        anyhow::anyhow!(
            "Not inside zellij{}. Run `nibble status --watch` in a pane you size yourself.",
            if detail.is_empty() {
                String::new()
            } else {
                format!(" ({detail})")
            }
        )
    })
}

fn current_tab_id(panes: &[ZellijPane]) -> Option<u32> {
    // The attached client's focused pane is the authoritative "current
    // tab": goto may run from any pane (a shell, not just the sidebar),
    // and focusing works relative to what the client sees. Fall back to
    // this process's own pane when no client is attached.
    if let Some(id) = focused_pane_id() {
        if let Some(pane) = panes.iter().find(|p| !p.is_plugin && p.id == id) {
            return Some(pane.tab_id);
        }
    }
    if let Ok(raw) = std::env::var("ZELLIJ_PANE_ID") {
        if let Ok(id) = raw.parse::<u32>() {
            if let Some(pane) = panes.iter().find(|p| !p.is_plugin && p.id == id) {
                return Some(pane.tab_id);
            }
        }
    }
    None
}

/// The pane the attached client is looking at. `list-clients` is the only
/// reliable focus probe in zellij 0.45: `is_focused` in the pane JSON and
/// `action focus-pane-id` both misbehave when driven from outside a client.
fn focused_pane_id() -> Option<u32> {
    let output = std::process::Command::new("zellij")
        .args(["action", "list-clients"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    for line in text.lines().skip(1) {
        let mut fields = line.split_whitespace();
        let _client = fields.next()?;
        let pane = fields.next()?;
        if let Some(id) = pane.strip_prefix("terminal_") {
            return id.parse::<u32>().ok();
        }
    }
    None
}

/// Focus a pane by cycling: the fallback for zellij versions where
/// `action focus-pane-id` from outside a client is a silent no-op.
fn focus_pane_by_id(panes: &[ZellijPane], target: u32) -> Result<()> {
    let steps = panes.iter().filter(|p| !p.is_plugin).count() + 2;
    for _ in 0..steps {
        if focused_pane_id() == Some(target) {
            return Ok(());
        }
        zellij_action(&["focus-next-pane".into()])?;
        std::thread::sleep(std::time::Duration::from_millis(30));
    }
    anyhow::bail!("Could not focus pane {}", pane_ref(target))
}

fn pane_ref(id: u32) -> String {
    format!("terminal_{id}")
}

/// Strip the agent's logo/spinner glyphs from a zellij pane title, leaving
/// the reported topic. `None` for generic or nibble-owned panes. Only known
/// prefix glyphs are removed, so non-ASCII topic text survives.
fn clean_pane_title(title: &str) -> Option<String> {
    let cleaned = title
        .trim()
        .trim_start_matches(|c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    '\u{2800}'
                        ..='\u{28FF}' // braille spinner frames
                    | 'π' | '✳' | '✻' | '✱' | '⚡'
                    | '◐' | '◑' | '◒' | '◓' | '○' | '●' | '·'
                )
        })
        .trim();
    if cleaned.is_empty()
        || cleaned.starts_with("Pane #")
        || cleaned == SIDEBAR_PANE_NAME
        || cleaned == "agents"
    {
        None
    } else {
        Some(cleaned.to_string())
    }
}

/// Topics reported by agent pane titles, keyed two ways: by task id through
/// `AGENT_TASK_ID` in the pane command (attach panes), and by pane id (host
/// agents, matched through the task's recorded pane). Best-effort: empty
/// outside zellij.
fn pane_topics(panes: &[ZellijPane]) -> (HashMap<String, String>, HashMap<u32, String>) {
    let mut by_task = HashMap::new();
    let mut by_pane = HashMap::new();
    for pane in panes.iter().filter(|p| !p.is_plugin) {
        let Some(title) = clean_pane_title(&pane.title) else {
            continue;
        };
        if let Some(cmd) = pane.pane_command.as_deref() {
            if let Some(task_id) = extract_task_id(cmd) {
                by_task.insert(task_id, title.clone());
            }
        }
        by_pane.insert(pane.id, title);
    }
    (by_task, by_pane)
}

/// Run a zellij action, surfacing failures instead of swallowing them.
fn zellij_action(args: &[String]) -> Result<()> {
    let status = std::process::Command::new("zellij")
        .arg("action")
        .args(args)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .context("zellij not available")?;
    if !status.success() {
        anyhow::bail!("zellij action {} failed", args.join(" "));
    }
    Ok(())
}

/// The tab a terminal pane lives in. Plugin panes (tab/status bars) share
/// the id namespace with terminal panes, so id lookups must skip them: a
/// bare `find(|p| p.id == id)` resolves a tab-bar in some other tab and
/// sends the jump to the wrong place.
fn terminal_pane_tab(panes: &[ZellijPane], id: u32) -> Option<u32> {
    panes
        .iter()
        .find(|p| !p.is_plugin && p.id == id)
        .map(|p| p.tab_id)
}

// ── Agents in this session (`nibble agents`, `nibble goto`) ────────────────

/// Set on the `nibble goto` that `nibble agents` leaves behind when it exits.
const GOTO_DETACHED_ENV: &str = "NIBBLE_GOTO_DETACHED";

/// The zellij session this process runs in.
pub(crate) fn current_session() -> Result<String> {
    crate::models::zellij_env()
        .1
        .context("not inside a zellij session")
}

/// The agents whose panes are live in `session`, most urgent first and in
/// tab order within each state.
fn session_agents(
    panes: &[ZellijPane],
    tasks: &[Task],
    session: &str,
    epoch: Option<chrono::DateTime<chrono::Utc>>,
    pid_alive: &dyn Fn(i32) -> bool,
) -> Vec<(ZellijPane, Task)> {
    let mut rows: Vec<(ZellijPane, Task)> =
        crate::mux::pane_agents(panes, tasks, session, epoch, pid_alive)
            .into_iter()
            // A restored pane maps to its old, exited task until the resumed
            // agent registers: it shows once that agent is up.
            .filter(|(_, t)| t.status != TaskStatus::Exited)
            .map(|(p, t)| (p.clone(), t.clone()))
            .collect();
    // Stable: pane_agents already returns tab order.
    rows.sort_by_key(|(_, t)| attention_state(t));
    rows
}

/// Focus the pane `task` runs in, within `session`.
fn focus_task_pane(db: &Database, session: &str, task: &Task) -> Result<()> {
    if let Some(other) = session_of(task).filter(|s| *s != session) {
        anyhow::bail!("that agent runs in zellij session '{other}', not '{session}'");
    }
    let panes = zellij_panes()?;
    let tasks = db.list_tasks()?;
    let rows = session_agents(
        &panes,
        &tasks,
        session,
        crate::mux::session_epoch(session),
        &pid_alive,
    );
    let id = pane_for_task(&rows, &task.task_id).with_context(|| {
        format!(
            "no live pane for agent {} in this session",
            &task.task_id[..8.min(task.task_id.len())]
        )
    })?;
    focus_pane(&panes, id)
}

/// The pane of `task_id` among a session's agent rows. A sandbox container
/// has no pane of its own: its most recently created window stands in.
fn pane_for_task(rows: &[(ZellijPane, Task)], task_id: &str) -> Option<u32> {
    rows.iter()
        .find(|(_, t)| t.task_id == task_id)
        .or_else(|| {
            rows.iter()
                .filter(|(_, t)| parent_task_of(t) == Some(task_id))
                .max_by_key(|(_, t)| t.created_at)
        })
        .map(|(p, _)| p.id)
}

/// Focus terminal pane `id`. `focus-pane-id` crosses tabs and hides
/// floating panes covering a tiled target; where it doesn't take (older
/// zellij), switch to the pane's tab and cycle focus to it. The tab switch
/// is skipped only when the current tab is known to be that tab: with a
/// plugin focused (a bar, a wizard) the current tab can't be read.
fn focus_pane(panes: &[ZellijPane], id: u32) -> Result<()> {
    if zellij_action(&["focus-pane-id".into(), pane_ref(id)]).is_ok()
        && focused_pane_id() == Some(id)
    {
        return Ok(());
    }
    if let Some(target_tab) = terminal_pane_tab(panes, id) {
        if current_tab_id(panes) != Some(target_tab) {
            zellij_action(&["go-to-tab-by-id".into(), target_tab.to_string()])?;
        }
    }
    focus_pane_by_id(panes, id)
}

/// What one read of keys asks the agents view to do.
#[derive(Debug, PartialEq, Eq)]
enum PickerKey {
    Quit,
    Pick(usize),
    Unknown(char),
    Nothing,
}

/// Read the keys pressed in `nibble agents` or `status --watch` since the
/// last frame; the first
/// one counts. `q`, Esc, Ctrl-C or Ctrl-D close it, a row key picks that
/// row. A lone Esc is a key press, while Esc followed by more bytes is an
/// escape sequence (arrow keys), ignored.
fn picker_key(keys: &[u8]) -> PickerKey {
    match keys {
        [] | [0x1b, _, ..] => PickerKey::Nothing,
        [0x1b] | [b'q' | b'Q' | 0x03 | 0x04, ..] => PickerKey::Quit,
        [k, ..] => key_row(*k).map_or(PickerKey::Unknown(*k as char), PickerKey::Pick),
    }
}

/// Leave a detached `nibble goto <task>` behind to do the jump once this
/// view has closed: zellij 0.45 scopes focus actions issued from a floating
/// pane to its own focus group, and restores the earlier focus when that
/// pane closes. Its errors go to `~/.nibble/logs/goto.log`.
fn goto_detached(task_id: &str) -> Result<()> {
    use std::os::unix::process::CommandExt;
    let exe = std::env::current_exe().context("cannot locate nibble binary")?;
    let log_dir = crate::db::ensure_data_dir()?.join("logs");
    std::fs::create_dir_all(&log_dir)?;
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_dir.join("goto.log"))
        .context("could not open goto.log")?;
    let mut cmd = std::process::Command::new(exe);
    cmd.args(["goto", task_id])
        .env(GOTO_DETACHED_ENV, "1")
        .env_remove("ZELLIJ_PANE_ID")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(log);
    // SAFETY: setsid is async-signal-safe and takes no pointers.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    cmd.spawn().context("could not start nibble goto")?;
    Ok(())
}

/// `nibble agents` (zellij `Alt a`): the agents running in this zellij
/// session, read from zellij's live panes, refreshed every second. A row
/// key jumps to that agent's pane and closes the view; `q` or Esc closes it.
pub(crate) fn cmd_agents(db: &Database) -> Result<()> {
    let session = current_session().context(
        "`nibble agents` lists the agents of the zellij session it runs in \
         (Alt a); outside zellij, use `nibble status`",
    )?;
    let epoch = crate::mux::session_epoch(&session);
    let raw = RawMode::enable();
    use std::io::{IsTerminal, Write};
    let color = std::io::stdout().is_terminal();
    let mut notice: Option<String> = None;
    let my_pane = crate::models::zellij_env().0;
    for frame in 1u32.. {
        // A pane closed from zellij can leak its process without EOF on
        // stdin: confirm every ~10s that ours still exists (see `pane_alive`).
        if my_pane.is_some_and(|id| frame.is_multiple_of(10) && !pane_alive(id)) {
            return Ok(());
        }
        let width = terminal_size()
            .map(|(cols, _)| cols as usize)
            .unwrap_or(60)
            .max(20);
        let (rows, topics) = match zellij_panes() {
            Ok(panes) => {
                let tasks = db.list_tasks()?;
                let rows = session_agents(&panes, &tasks, &session, epoch, &pid_alive);
                (rows, Some(pane_topics(&panes)))
            }
            Err(e) => {
                notice = Some(format!("zellij did not answer: {e:#}"));
                (Vec::new(), None)
            }
        };
        let tasks: Vec<&Task> = rows.iter().map(|(_, t)| t).collect();
        if raw.is_some() {
            print!("\x1b[2J\x1b[H");
        }
        println!("\x1b[1m🍪 agents in {session}\x1b[0m  q closes\n");
        print!(
            "{}",
            render_status(&tasks, width, raw.is_some(), color, topics.as_ref())
        );
        if let Some(n) = notice.take() {
            println!("\x1b[1;33m{n}\x1b[0m");
        }
        std::io::stdout().flush()?;
        if raw.is_none() {
            return Ok(());
        }
        let Ok(keys) = stdin_keys(1000) else {
            return Ok(()); // stdin gone: the pane was closed
        };
        match picker_key(&keys) {
            PickerKey::Quit => return Ok(()),
            PickerKey::Pick(idx) => match rows.get(idx) {
                Some((_, task)) => return goto_detached(&task.task_id),
                None => notice = Some(format!("no row {}", row_key(idx).unwrap_or('?'))),
            },
            PickerKey::Unknown(c) => notice = Some(format!("no row {c}")),
            PickerKey::Nothing => {}
        }
    }
    Ok(())
}

/// Pull an AGENT_TASK_ID value out of a pane's command line / environ blob.
pub(crate) fn extract_task_id(blob: &str) -> Option<String> {
    const KEY: &str = "AGENT_TASK_ID=";
    let start = blob.find(KEY)? + KEY.len();
    let rest = &blob[start..];
    let end = rest
        .find(|c: char| c.is_whitespace() || c == '\0')
        .unwrap_or(rest.len());
    let id = &rest[..end];
    if id.is_empty() {
        None
    } else {
        Some(id.to_string())
    }
}
