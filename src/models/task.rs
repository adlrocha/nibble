use chrono::{DateTime, Utc};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::collections::HashMap;
use std::fmt;
use std::str::FromStr;

/// The agent that owns / is running a task.
///
/// New variants should be added here as new agent integrations land.
/// `Unknown` is an open-world fallback so existing DB rows with unrecognised
/// values deserialize without error and round-trip losslessly.
#[derive(Debug, Clone, PartialEq, Default)]
pub enum AgentType {
    /// Claude Code (Anthropic) — the default agent.
    #[default]
    ClaudeCode,
    /// Hermes Agent (NousResearch) — open-source coding agent with gateway support.
    Hermes,
    /// Pi (pi.dev) — coding agent with multi-provider LLM support.
    Pi,
    /// omp (oh-my-pi). Same session format as pi, tracked as its own agent.
    Omp,
    /// Any agent type not yet known to this binary.  Stores the raw string so
    /// `as_str()` / serialization round-trips perfectly.
    Unknown(String),
}

impl AgentType {
    /// Canonical wire/DB string for this agent type.
    pub fn as_str(&self) -> &str {
        match self {
            AgentType::ClaudeCode => "claude_code",
            AgentType::Hermes => "hermes",
            AgentType::Pi => "pi",
            AgentType::Omp => "omp",
            AgentType::Unknown(s) => s.as_str(),
        }
    }
}

impl FromStr for AgentType {
    type Err = std::convert::Infallible;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Ok(match s {
            "claude_code" => AgentType::ClaudeCode,
            "hermes" => AgentType::Hermes,
            "pi" => AgentType::Pi,
            "omp" => AgentType::Omp,
            other => AgentType::Unknown(other.to_string()),
        })
    }
}

impl fmt::Display for AgentType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

// Manual serde impls so the wire format goes through as_str / from_str,
// matching the same pattern used by TaskStatus and SandboxType.
impl Serialize for AgentType {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(self.as_str())
    }
}

impl<'de> Deserialize<'de> for AgentType {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let s = String::deserialize(d)?;
        Ok(AgentType::from_str(&s).unwrap()) // infallible
    }
}

/// Type of sandbox environment
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "snake_case")]
pub enum SandboxType {
    /// No sandbox - runs directly on host
    #[default]
    None,
    /// Rootless Podman container
    Podman,
}

impl SandboxType {
    pub fn as_str(&self) -> &str {
        match self {
            SandboxType::None => "none",
            SandboxType::Podman => "podman",
        }
    }
}

impl std::str::FromStr for SandboxType {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "none" => Ok(SandboxType::None),
            "podman" => Ok(SandboxType::Podman),
            _ => Err(format!("Invalid sandbox type: {}", s)),
        }
    }
}

/// Configuration for sandbox environment
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SandboxConfig {
    /// Container image to use
    pub image: String,
    /// Port ranges to expose (e.g., "3000-3100,8000-8100")
    pub port_ranges: Vec<String>,
    /// Environment variables to pass to container
    pub env_vars: HashMap<String, String>,
    /// Whether to run in privileged mode (more flexible, less isolated)
    pub privileged: bool,
    /// CPU limit (e.g., "2" for 2 cores)
    pub cpu_limit: Option<String>,
    /// Memory limit (e.g., "4g" for 4GB)
    pub memory_limit: Option<String>,
    /// Additional volume mounts (host_path:container_path)
    pub extra_volumes: Vec<String>,
    /// Custom PID 1 command (default: ["sleep", "infinity"])
    #[serde(default)]
    pub entrypoint: Vec<String>,
}

impl Default for SandboxConfig {
    fn default() -> Self {
        Self {
            image: "nibble-sandbox:latest".to_string(),
            port_ranges: vec!["3000-3100".to_string(), "8000-8100".to_string()],
            env_vars: HashMap::new(),
            privileged: true, // Default to privileged for flexibility
            cpu_limit: None,
            memory_limit: None,
            extra_volumes: vec![],
            entrypoint: vec![],
        }
    }
}

/// Task status - simplified to 3 states for reliability
/// - Running: Agent is actively generating output
/// - Completed: Agent finished generating, waiting for user input
/// - Exited: Agent/tab closed or process terminated
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum TaskStatus {
    Running,
    Completed,
    Exited,
}

impl TaskStatus {
    pub fn as_str(&self) -> &str {
        match self {
            TaskStatus::Running => "running",
            TaskStatus::Completed => "completed",
            TaskStatus::Exited => "exited",
        }
    }
}

impl FromStr for TaskStatus {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "running" => Ok(TaskStatus::Running),
            "completed" => Ok(TaskStatus::Completed),
            "exited" => Ok(TaskStatus::Exited),
            // Legacy support
            "needs_attention" => Ok(TaskStatus::Completed),
            "failed" => Ok(TaskStatus::Exited),
            _ => Err(format!("Invalid task status: {}", s)),
        }
    }
}

/// `TaskContext::extra` key: zellij pane id hosting the agent.
pub const ZELLIJ_PANE_KEY: &str = "zellij_pane_id";
/// `TaskContext::extra` key: on a sandbox window's task, the sandbox
/// (container) task it belongs to.
pub const PARENT_TASK_KEY: &str = "parent_task_id";
/// `TaskContext::extra` key: zellij session hosting the agent. Pane ids are
/// only unique within one session, so the pair locates the agent.
pub const ZELLIJ_SESSION_KEY: &str = "zellij_session_name";

/// Record the zellij pane and session an agent runs in (the single write
/// path for both keys). `None` leaves a key as it is; callers decide
/// precedence before calling, e.g. `flag.or(env)`. `nibble mux` needs both
/// to map a session's panes back to their agents.
pub fn stamp_zellij(
    extra: &mut HashMap<String, serde_json::Value>,
    pane: Option<u32>,
    session: Option<&str>,
) {
    if let Some(pane) = pane {
        extra.insert(
            ZELLIJ_PANE_KEY.to_string(),
            serde_json::Value::Number(pane.into()),
        );
    }
    if let Some(session) = session.filter(|s| !s.is_empty()) {
        extra.insert(
            ZELLIJ_SESSION_KEY.to_string(),
            serde_json::Value::String(session.to_string()),
        );
    }
}

/// The zellij pane and session of the current process, from the variables
/// zellij sets in every pane. `(None, None)` outside zellij.
pub fn zellij_env() -> (Option<u32>, Option<String>) {
    if std::env::var_os("ZELLIJ").is_none() {
        return (None, None);
    }
    let pane = std::env::var("ZELLIJ_PANE_ID")
        .ok()
        .and_then(|p| p.parse::<u32>().ok());
    let session = std::env::var("ZELLIJ_SESSION_NAME")
        .ok()
        .filter(|s| !s.is_empty());
    (pane, session)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TaskContext {
    pub url: Option<String>,
    pub project_path: Option<String>,
    /// Deprecated — kept for reading legacy rows only; new code writes the typed
    /// fields below. Omitted from serialization when `None` so new rows stay clean.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// Session ID for Claude Code (UUID format, used with `--resume` / `--session-id`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub claude_session_id: Option<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Task {
    pub id: Option<i64>,
    pub task_id: String,
    pub agent_type: AgentType,
    pub title: String,
    pub status: TaskStatus,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub completed_at: Option<DateTime<Utc>>,
    pub pid: Option<i32>,
    pub ppid: Option<i32>,
    pub monitor_pid: Option<i32>,
    pub attention_reason: Option<String>,
    pub exit_code: Option<i32>,
    pub context: Option<TaskContext>,
    pub metadata: Option<HashMap<String, serde_json::Value>>,
    // Sandbox fields (new in schema v3)
    pub container_id: Option<String>,
    /// Podman container name (e.g. "nibble-20260525-1234-abc123").
    /// Distinct from `container_id` which stores the SHA.
    #[serde(default)]
    pub container_name: Option<String>,
    /// Canonical absolute host path of the repo mounted into the sandbox.
    /// For Hermes sandboxes this is the sentinel `"__hermes__"`.
    /// Replaces the old `container_state.repo_path` column.
    #[serde(default)]
    pub repo_path: Option<String>,
    /// Git worktree path (set when the sandbox was spawned from a worktree branch).
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default)]
    pub sandbox_type: SandboxType,
    pub sandbox_config: Option<SandboxConfig>,
}

impl Task {
    pub fn new(
        task_id: String,
        agent_type: AgentType,
        title: String,
        pid: Option<i32>,
        ppid: Option<i32>,
    ) -> Self {
        let now = Utc::now();
        Self {
            id: None,
            task_id,
            agent_type,
            title: Self::truncate_title(&title, 100),
            status: TaskStatus::Running,
            created_at: now,
            updated_at: now,
            completed_at: None,
            pid,
            ppid,
            monitor_pid: None,
            attention_reason: None,
            exit_code: None,
            context: None,
            metadata: None,
            // Sandbox fields default to None/none
            container_id: None,
            container_name: None,
            repo_path: None,
            worktree_path: None,
            sandbox_type: SandboxType::None,
            sandbox_config: None,
        }
    }

    fn truncate_title(title: &str, max_len: usize) -> String {
        if title.len() <= max_len {
            title.to_string()
        } else {
            // Back off to a char boundary so multibyte UTF-8 never gets split.
            let mut cut = max_len.saturating_sub(3);
            while !title.is_char_boundary(cut) {
                cut -= 1;
            }
            format!("{}...", &title[..cut])
        }
    }

    /// Mark task as completed (finished generating, waiting for user)
    #[cfg(test)]
    pub fn complete(&mut self) {
        self.status = TaskStatus::Completed;
        self.completed_at = Some(Utc::now());
        self.updated_at = Utc::now();
    }

    /// Mark task as running (actively generating)
    #[allow(dead_code)]
    pub fn set_running(&mut self) {
        self.status = TaskStatus::Running;
        self.completed_at = None;
        self.attention_reason = None;
        self.updated_at = Utc::now();
    }

    /// Mark task as exited (closed/terminated)
    pub fn set_exited(&mut self, exit_code: Option<i32>) {
        self.status = TaskStatus::Exited;
        self.exit_code = exit_code;
        self.completed_at = Some(Utc::now());
        self.updated_at = Utc::now();
    }
}

/// Cron job for scheduled prompts to sandboxes
#[derive(Debug, Clone)]
#[allow(dead_code)] // legacy rows: read once, when cron exports them to job files
pub struct CronJob {
    pub id: Option<i64>,
    /// Canonical absolute path of the repo this job targets.
    /// At trigger time nibble finds or spawns a sandbox for this path.
    pub repo_path: String,
    pub label: Option<String>,
    pub schedule: String,
    pub prompt: String,
    pub enabled: bool,
    pub skip_if_running: bool,
    /// True while a background injection thread is running for this job.
    /// Prevents overlap when skip_if_running is set.
    pub running: bool,
    pub last_run: Option<DateTime<Utc>>,
    pub next_run: DateTime<Utc>,
    /// Optional expiry: job is auto-disabled after this datetime.
    pub expires_at: Option<DateTime<Utc>>,
    #[allow(dead_code)]
    pub created_at: DateTime<Utc>,
}

impl CronJob {
    #[cfg(test)]
    pub fn new(
        repo_path: String,
        schedule: String,
        prompt: String,
        label: Option<String>,
        next_run: DateTime<Utc>,
    ) -> Self {
        Self {
            id: None,
            repo_path,
            label,
            schedule,
            prompt,
            enabled: true,
            skip_if_running: true,
            running: false,
            last_run: None,
            next_run,
            expires_at: None,
            created_at: Utc::now(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stamp_zellij_writes_given_values_and_keeps_the_rest() {
        let mut extra = HashMap::new();
        stamp_zellij(&mut extra, Some(4), Some("main"));
        assert_eq!(extra[ZELLIJ_PANE_KEY], serde_json::json!(4));
        assert_eq!(extra[ZELLIJ_SESSION_KEY], serde_json::json!("main"));

        // New values replace old ones (an agent re-reporting its pane)...
        stamp_zellij(&mut extra, Some(9), Some("work"));
        assert_eq!(extra[ZELLIJ_PANE_KEY], serde_json::json!(9));
        assert_eq!(extra[ZELLIJ_SESSION_KEY], serde_json::json!("work"));
        // ...while None and empty sessions leave the stored ones alone.
        stamp_zellij(&mut extra, None, Some(""));
        assert_eq!(extra[ZELLIJ_PANE_KEY], serde_json::json!(9));
        assert_eq!(extra[ZELLIJ_SESSION_KEY], serde_json::json!("work"));
        let mut empty = HashMap::new();
        stamp_zellij(&mut empty, None, None);
        assert!(empty.is_empty());
    }

    #[test]
    fn test_task_creation() {
        let task = Task::new(
            "test-id".to_string(),
            AgentType::ClaudeCode,
            "Test task".to_string(),
            Some(1234),
            Some(1233),
        );

        assert_eq!(task.task_id, "test-id");
        assert_eq!(task.agent_type, AgentType::ClaudeCode);
        assert_eq!(task.status, TaskStatus::Running);
        assert_eq!(task.pid, Some(1234));
    }

    #[test]
    fn test_title_truncation() {
        let long_title = "a".repeat(150);
        let task = Task::new(
            "test-id".to_string(),
            AgentType::ClaudeCode,
            long_title,
            None,
            None,
        );

        assert_eq!(task.title.len(), 100);
        assert!(task.title.ends_with("..."));
    }

    #[test]
    fn test_task_complete() {
        let mut task = Task::new(
            "test-id".to_string(),
            AgentType::ClaudeCode,
            "Test task".to_string(),
            None,
            None,
        );

        task.complete();
        assert_eq!(task.status, TaskStatus::Completed);
        assert!(task.completed_at.is_some());
    }

    #[test]
    fn test_task_exited() {
        let mut task = Task::new(
            "test-id".to_string(),
            AgentType::ClaudeCode,
            "Test task".to_string(),
            None,
            None,
        );

        task.set_exited(Some(1));
        assert_eq!(task.status, TaskStatus::Exited);
        assert_eq!(task.exit_code, Some(1));
    }

    #[test]
    fn test_task_resume() {
        let mut task = Task::new(
            "test-id".to_string(),
            AgentType::ClaudeCode,
            "Test task".to_string(),
            None,
            None,
        );

        task.complete();
        assert_eq!(task.status, TaskStatus::Completed);

        task.set_running();
        assert_eq!(task.status, TaskStatus::Running);
        assert!(task.completed_at.is_none());
    }

    #[test]
    fn test_status_serialization() {
        assert_eq!(TaskStatus::Running.as_str(), "running");
        assert_eq!(TaskStatus::Completed.as_str(), "completed");
        assert_eq!(TaskStatus::Exited.as_str(), "exited");
    }

    #[test]
    fn test_status_deserialization() {
        assert_eq!(
            TaskStatus::from_str("running").unwrap(),
            TaskStatus::Running
        );
        assert_eq!(
            TaskStatus::from_str("completed").unwrap(),
            TaskStatus::Completed
        );
        assert_eq!(TaskStatus::from_str("exited").unwrap(), TaskStatus::Exited);
        // Legacy support
        assert_eq!(
            TaskStatus::from_str("needs_attention").unwrap(),
            TaskStatus::Completed
        );
        assert_eq!(TaskStatus::from_str("failed").unwrap(), TaskStatus::Exited);
        assert!(TaskStatus::from_str("invalid").is_err());
    }

    // ── AgentType tests ────────────────────────────────────────────────────────

    /// AC-1: known string "claude_code" parses to ClaudeCode
    #[test]
    fn test_ac1_agent_type_from_str_claude() {
        assert_eq!(
            AgentType::from_str("claude_code").unwrap(),
            AgentType::ClaudeCode
        );
    }

    /// AC-2: known string "hermes" parses to Hermes
    #[test]
    fn test_ac2_agent_type_from_str_hermes() {
        assert_eq!(AgentType::from_str("hermes").unwrap(), AgentType::Hermes);
    }

    /// AC-3: unknown string becomes Unknown variant (infallible)
    #[test]
    fn test_ac3_agent_type_from_str_unknown() {
        assert_eq!(
            AgentType::from_str("my_new_agent").unwrap(),
            AgentType::Unknown("my_new_agent".to_string())
        );
    }

    /// AC-4: as_str round-trips for all known variants
    #[test]
    fn test_ac4_agent_type_as_str() {
        assert_eq!(AgentType::ClaudeCode.as_str(), "claude_code");
        assert_eq!(AgentType::Hermes.as_str(), "hermes");
        assert_eq!(AgentType::Pi.as_str(), "pi");
        assert_eq!(AgentType::Omp.as_str(), "omp");
    }

    /// INV-1: from_str(as_str()) round-trips for all variants
    #[test]
    fn test_inv1_agent_type_round_trip() {
        let variants = [
            AgentType::ClaudeCode,
            AgentType::Hermes,
            AgentType::Pi,
            AgentType::Omp,
            AgentType::Unknown("future_agent".to_string()),
        ];
        for v in &variants {
            assert_eq!(
                AgentType::from_str(v.as_str()).unwrap(),
                *v,
                "round-trip failed for {:?}",
                v
            );
        }
    }

    /// INV-2: from_str is infallible — any string produces Ok(Unknown(_))
    #[test]
    fn test_inv2_agent_type_from_str_infallible() {
        for s in &["", "   ", "CLAUDE_CODE", "futureAgent", "🤖", "a/b"] {
            let result = AgentType::from_str(s);
            assert!(
                result.is_ok(),
                "from_str should never Err, got Err for {:?}",
                s
            );
        }
    }

    // ── Hermes AgentType tests (from hermes-agent-sandbox blueprint) ───────────

    /// AC-1 (hermes): "hermes" string parses to AgentType::Hermes
    #[test]
    fn test_hermes_ac1_agent_type_from_str() {
        assert_eq!(AgentType::from_str("hermes").unwrap(), AgentType::Hermes);
    }

    /// AC-1 (hermes): as_str returns "hermes"
    #[test]
    fn test_hermes_ac1_agent_type_as_str() {
        assert_eq!(AgentType::Hermes.as_str(), "hermes");
    }

    /// INV-1 (hermes): from_str(as_str()) round-trips for Hermes
    #[test]
    fn test_hermes_inv1_agent_type_round_trip() {
        let h = AgentType::Hermes;
        assert_eq!(AgentType::from_str(h.as_str()).unwrap(), h);
    }

    /// INV-1 (hermes): SandboxConfig with custom entrypoint preserves it
    #[test]
    fn test_hermes_inv1_sandbox_config_entrypoint() {
        let cfg = SandboxConfig {
            entrypoint: vec!["hermes".into(), "gateway".into()],
            ..Default::default()
        };
        assert_eq!(cfg.entrypoint, vec!["hermes", "gateway"]);
    }

    /// Boundary: SandboxConfig default has empty entrypoint
    #[test]
    fn test_sandbox_config_default_entrypoint_empty() {
        let cfg = SandboxConfig::default();
        assert!(cfg.entrypoint.is_empty());
    }

    // ── Pi AgentType tests (from pi-agent-sandbox blueprint) ───────────────────

    /// AC-1 (pi): "pi" string parses to AgentType::Pi
    #[test]
    fn test_pi_ac1_agent_type_from_str() {
        assert_eq!(AgentType::from_str("pi").unwrap(), AgentType::Pi);
    }

    /// AC-1 (pi): as_str returns "pi"
    #[test]
    fn test_pi_ac1_agent_type_as_str() {
        assert_eq!(AgentType::Pi.as_str(), "pi");
    }

    /// INV-5 (pi): from_str(as_str()) round-trips for Pi
    #[test]
    fn test_pi_inv5_agent_type_round_trip() {
        let p = AgentType::Pi;
        assert_eq!(AgentType::from_str(p.as_str()).unwrap(), p);
    }

    /// AC-2 (pi): Pi round-trips through JSON serialization/deserialization.
    #[test]
    fn test_pi_ac2_json_round_trip() {
        let json = serde_json::to_string(&AgentType::Pi).unwrap();
        assert_eq!(json, "\"pi\"");
        let back: AgentType = serde_json::from_str(&json).unwrap();
        assert_eq!(back, AgentType::Pi);
    }

    #[test]
    fn test_omp_is_not_an_alias_of_pi() {
        assert_eq!(AgentType::from_str("omp").unwrap(), AgentType::Omp);
        assert_ne!(AgentType::from_str("omp").unwrap(), AgentType::Pi);
        let json = serde_json::to_string(&AgentType::Omp).unwrap();
        assert_eq!(json, "\"omp\"");
        let back: AgentType = serde_json::from_str(&json).unwrap();
        assert_eq!(back, AgentType::Omp);
    }
}
