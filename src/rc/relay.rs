//! The outbound relay: what a linked session's state means for its Slack
//! thread. A pure state machine ([`next_step`]) decides; [`Daemon::relay`]
//! carries the effects out.

use anyhow::Result;

use super::daemon::Daemon;
use super::slack::{self, SessionStatus};
use super::store::{self, Link, Watch};
use super::transcript;
use crate::models::{Task, TaskStatus};

/// Polls an idle task may show no new reply before the turn is considered
/// over without one (the transcript can lag the idle report; and a message
/// that never started a turn must not wait forever).
const IDLE_GIVE_UP: u32 = 20;

impl Daemon {
    pub(super) fn relay(&mut self, mut link: Link) -> Result<()> {
        let Some(task) = self.db.get_task_by_id(&link.task_id)? else {
            return self.close_link(&link.task_id, "The session is gone from nibble.");
        };
        // An agent killed without its exit report leaves a Running row;
        // its dead process means the session is over.
        let observed = if task.pid.is_some_and(|pid| !crate::status::pid_alive(pid)) {
            Watch::Exited
        } else {
            observe(&task)
        };
        let prompt = prompt_key(&task);
        // A running turn is re-read only when its transcript grew; a change
        // of state (above all, the turn going idle) always reads it.
        let len = crate::session::files::session_file_for(&task)
            .and_then(|p| std::fs::metadata(p).ok())
            .map(|m| m.len());
        let fresh = needs_read(
            observed,
            link.watch,
            len,
            self.transcript_lens.get(&task.task_id).copied(),
        );
        let step = next_step(&link, observed, prompt.as_deref(), &|| {
            if fresh {
                self.current_turn(&task)
            } else {
                transcript::Turn::default()
            }
        });
        if step.effects.contains(&Effect::Close) {
            return self.close_link(&link.task_id, "The agent exited.");
        }
        let reason = task.attention_reason.as_deref();
        let deliveries: Vec<_> = step
            .effects
            .iter()
            .flat_map(|e| effect_deliveries(&link, e, reason, self.sessions_api))
            .collect();
        // Discovery advances only in the same transaction that retains every
        // outbound effect. Delivery acknowledgements are tracked separately.
        if step.changed(&link) {
            link.watch = step.watch;
            link.idle_checks = step.idle_checks;
            if let Some(id) = &step.reply_id {
                link.last_reply_id = Some(id.clone());
            }
            link.blocked_reason = step.blocked_reason.clone();
            link.posted_prompts = step.posted_prompts.clone();
            // Re-read before writing: a reply may have closed the link meanwhile.
            if store::link(&self.state, &link.task_id)?.is_some_and(|l| !l.closed) {
                store::save_relay(&self.state, &link, &deliveries)?;
                self.wake_delivery();
            }
        }
        // Only once the state is saved: a failed save reads the turn again.
        if let Some(len) = len {
            self.transcript_lens.insert(task.task_id.clone(), len);
        }
        Ok(())
    }
}

/// The Slack calls one effect queues. [`Effect::Close`] queues none: the
/// relay closes the link instead.
fn effect_deliveries(
    link: &Link,
    effect: &Effect,
    reason: Option<&str>,
    sessions_api: bool,
) -> Vec<store::Delivery> {
    let note = |text: &str| {
        vec![Daemon::message(
            &link.channel,
            Some(&link.thread_ts),
            text,
            &slack::note_blocks(text),
        )]
    };
    match effect {
        Effect::Status(s) if sessions_api => {
            vec![Daemon::status_delivery(&link.channel, &link.thread_ts, *s)]
        }
        Effect::Status(_) | Effect::Close => Vec::new(),
        Effect::Blocked => note(&blocked_note(reason.unwrap_or("Needs input"))),
        Effect::Progress(text) => Daemon::reply_deliveries(link, &text.text, true),
        Effect::Reply(text) => Daemon::reply_deliveries(link, &text.text, false),
        Effect::NoReply => {
            note("The turn ended without a text reply (check the pane for details).")
        }
    }
}

/// The note for a prompt. Only a permission dialog (the Claude hook's
/// `Permission required: <tool>`) is a numbered menu a reply can pick from;
/// a question or a plan carries no options here, so it is answered at the
/// terminal.
fn blocked_note(reason: &str) -> String {
    let how = if reason.starts_with("Permission required") {
        "Reply here to answer (a number picks a menu option), or answer at the terminal."
    } else {
        "Answer it at the terminal."
    };
    format!(":raised_hand: *{}*. {how}", slack::escape(reason))
}

/// Identifies the prompt a blocked task waits on: its reason, the stamp of
/// when it was raised (`completed_at`, stored in whole seconds) and the
/// agent whose block shows. The reason alone repeats (Claude reports
/// `Permission required: Bash` for every Bash prompt), and the agent keeps
/// two agents' identical prompts raised in one second apart. A prompt
/// shown again once a newer one clears keeps its stamp, so its key.
pub(super) fn prompt_key(task: &Task) -> Option<String> {
    let reason = task.attention_reason.as_deref()?;
    let at = task
        .completed_at
        .map(|t| t.timestamp_millis())
        .unwrap_or_default();
    let by = crate::status::shown_block_agent(task).unwrap_or_default();
    Some(format!("{reason} @{at} #{by}"))
}

/// Whether prompt `key` is among those `posted`. A link saved before keys
/// named the agent holds `reason @at`: the same prompt without ` #agent`.
fn was_posted(posted: &[String], key: &str) -> bool {
    let legacy = key.rsplit_once(" #").map(|(k, _)| k);
    posted
        .iter()
        .any(|p| p == key || Some(p.as_str()) == legacy)
}

/// The task's state as the relay sees it.
pub(super) fn observe(task: &Task) -> Watch {
    // The reported status as is: the sidebar's "stale running looks idle"
    // display rule would make a long tool run look finished and lose the
    // reply that follows it.
    match task.status {
        TaskStatus::Exited => Watch::Exited,
        _ if task.attention_reason.is_some() => Watch::Blocked,
        TaskStatus::Running => Watch::Working,
        TaskStatus::Completed => Watch::Idle,
    }
}

#[derive(Debug, PartialEq)]
enum Effect {
    Status(SessionStatus),
    Blocked,
    /// A text the turn went on from.
    Progress(transcript::Reply),
    Reply(transcript::Reply),
    /// The turn ended without any text to relay.
    NoReply,
    Close,
}

#[derive(Debug, PartialEq)]
struct Step {
    watch: Watch,
    idle_checks: u32,
    /// The newest text posted in this step.
    reply_id: Option<String>,
    /// The permission prompt the thread shows after this step.
    blocked_reason: Option<String>,
    /// The prompts posted in this blocked spell, after this step.
    posted_prompts: Vec<String>,
    effects: Vec<Effect>,
}

impl Step {
    fn changed(&self, link: &Link) -> bool {
        link.watch != self.watch
            || link.idle_checks != self.idle_checks
            || self.reply_id.is_some()
            || link.blocked_reason != self.blocked_reason
            || link.posted_prompts != self.posted_prompts
    }
}

/// What to relay for a link whose task is now `observed` (`reason`: the
/// task's attention reason when blocked). While a turn runs, each text it
/// moves on from is posted as progress; once it is idle, the rest and its
/// reply. `turn` is only called when a turn is running or may have just
/// finished; the caller may answer an empty turn when it skipped the read
/// this poll (the transcript did not grow), which posts nothing.
fn next_step(
    link: &Link,
    observed: Watch,
    reason: Option<&str>,
    turn: &dyn Fn() -> transcript::Turn,
) -> Step {
    let prev = link.watch;
    let shown = (observed == Watch::Blocked).then(|| reason.unwrap_or_default().to_string());
    if observed == Watch::Exited {
        return Step {
            watch: observed,
            idle_checks: 0,
            reply_id: None,
            blocked_reason: None,
            posted_prompts: vec![],
            effects: vec![Effect::Close],
        };
    }
    let new = turn().since(link.last_reply_id.as_deref());
    let nothing_new = new.progress.is_empty() && new.reply.is_none();
    // A prompt that went away with no new text: a block raised after the
    // turn ended (a background subagent's) was answered or dropped, or the
    // turn was cancelled at the prompt. There is no turn end to wait for, so
    // show idle now; a reply that lands later is still posted.
    if observed == Watch::Idle && prev == Watch::Blocked && nothing_new {
        return Step {
            watch: observed,
            idle_checks: 0,
            reply_id: None,
            blocked_reason: None,
            posted_prompts: vec![],
            effects: vec![Effect::Status(status_of(Watch::Idle))],
        };
    }
    if observed == Watch::Idle && prev == Watch::Idle && nothing_new {
        return Step {
            watch: observed,
            idle_checks: 0,
            reply_id: None,
            blocked_reason: None,
            posted_prompts: vec![],
            effects: vec![],
        };
    }
    let mut reply_id = new.progress.last().map(|r| r.id.clone());
    let mut effects: Vec<Effect> = new.progress.into_iter().map(Effect::Progress).collect();
    // The prompts the thread already has in this blocked spell; a link
    // saved before they were kept has only the last one.
    let mut posted: Vec<String> = match prev {
        Watch::Blocked if link.posted_prompts.is_empty() => {
            link.blocked_reason.iter().cloned().collect()
        }
        Watch::Blocked => link.posted_prompts.clone(),
        _ => vec![],
    };
    match observed {
        Watch::Working if prev != Watch::Working => {
            effects.push(Effect::Status(status_of(Watch::Working)));
            Step {
                watch: observed,
                idle_checks: 0,
                reply_id,
                blocked_reason: shown,
                posted_prompts: vec![],
                effects,
            }
        }
        // A prompt not yet posted in this blocked spell is posted: a
        // different one, but not one shown again once a newer one cleared.
        Watch::Blocked if !shown.as_deref().is_some_and(|s| was_posted(&posted, s)) => {
            effects.extend([Effect::Blocked, Effect::Status(status_of(Watch::Blocked))]);
            posted.extend(shown.clone());
            Step {
                watch: observed,
                idle_checks: 0,
                reply_id,
                blocked_reason: shown,
                posted_prompts: posted,
                effects,
            }
        }
        Watch::Working | Watch::Blocked => Step {
            watch: observed,
            idle_checks: 0,
            reply_id,
            posted_prompts: if observed == Watch::Blocked {
                posted
            } else {
                vec![]
            },
            blocked_reason: shown,
            effects,
        },
        _ => match new.reply {
            Some(r) => {
                reply_id = Some(r.id.clone());
                effects.extend([Effect::Reply(r), Effect::Status(status_of(Watch::Idle))]);
                Step {
                    watch: Watch::Idle,
                    idle_checks: 0,
                    reply_id,
                    blocked_reason: None,
                    posted_prompts: vec![],
                    effects,
                }
            }
            None if link.idle_checks + 1 >= IDLE_GIVE_UP => {
                effects.extend([Effect::NoReply, Effect::Status(status_of(Watch::Idle))]);
                Step {
                    watch: Watch::Idle,
                    idle_checks: 0,
                    reply_id,
                    blocked_reason: None,
                    posted_prompts: vec![],
                    effects,
                }
            }
            // Not yet: keep the previous state and count the miss.
            None => Step {
                watch: prev,
                idle_checks: link.idle_checks + 1,
                reply_id,
                blocked_reason: link.blocked_reason.clone(),
                posted_prompts: link.posted_prompts.clone(),
                effects,
            },
        },
    }
}

/// Whether the relay reads the transcript (`len`: its size now, `seen`: at
/// the last read): a running turn only when it grew, a change of state (above
/// all, the turn going idle) always, and always when the size is unknown.
fn needs_read(observed: Watch, shown: Watch, len: Option<u64>, seen: Option<u64>) -> bool {
    observed != shown || len.is_none() || len != seen
}

/// Where a new link starts: its cursor, and the last reply its card shows.
/// Between turns that is the reply, and the cursor is on it. Mid-turn no
/// reply is shown (the newest text may still become progress), and the
/// cursor is on the newest progress text: the turn's earlier progress is
/// skipped, but a reply still in flight is relayed when the turn ends.
pub(super) fn start_point(
    turn: transcript::Turn,
    watch: Watch,
) -> (Option<String>, Option<transcript::Reply>) {
    let shown = turn.reply.filter(|_| watch == Watch::Idle);
    let cursor = shown
        .as_ref()
        .or(turn.progress.last())
        .map(|r| r.id.clone());
    (cursor, shown)
}

/// The link state right after a thread reply was typed into the pane: a
/// turn is expected (a fast one may finish between two polls), except that
/// an answer to a permission prompt stays `Blocked` until the agent reports
/// again, so the prompt is not posted a second time.
pub(super) fn after_reply(watch: Watch) -> Watch {
    match watch {
        Watch::Blocked => Watch::Blocked,
        _ => Watch::Working,
    }
}

/// The Slack session status that matches a relay state.
pub(super) fn status_of(watch: Watch) -> SessionStatus {
    match watch {
        Watch::Working => SessionStatus::Processing,
        Watch::Blocked => SessionStatus::Suspended,
        Watch::Idle | Watch::Exited => SessionStatus::Active,
    }
}

#[cfg(test)]
mod tests {
    use super::super::test_support::task;
    use super::*;
    use chrono::Utc;

    fn link(watch: Watch, last: Option<&str>, idle_checks: u32) -> Link {
        let mut l = crate::rc::test_support::link("t", "1.1");
        l.watch = watch;
        l.last_reply_id = last.map(str::to_string);
        l.idle_checks = idle_checks;
        l
    }

    fn reply(id: &str) -> Option<transcript::Reply> {
        Some(transcript::Reply {
            id: id.into(),
            text: format!("text {id}"),
        })
    }

    fn param<'a>(d: &'a store::Delivery, key: &str) -> Option<&'a str> {
        d.params
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_str())
    }

    #[test]
    fn a_finished_reply_becomes_a_threaded_markdown_post() {
        let l = link(Watch::Working, None, 0);
        let out = effect_deliveries(&l, &Effect::Reply(reply("r1").unwrap()), None, true);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].method, "chat.postMessage");
        assert_eq!(out[0].channel, l.channel);
        assert_eq!(param(&out[0], "thread_ts"), Some(l.thread_ts.as_str()));
        let blocks = param(&out[0], "blocks").unwrap();
        assert_eq!(blocks, slack::markdown_blocks("text r1").to_string());
    }

    #[test]
    fn each_effect_queues_its_own_slack_calls() {
        let l = link(Watch::Working, None, 0);
        let status = Effect::Status(SessionStatus::Processing);
        assert_eq!(effect_deliveries(&l, &status, None, true).len(), 1);
        assert!(effect_deliveries(&l, &status, None, false).is_empty());
        assert!(effect_deliveries(&l, &Effect::Close, None, true).is_empty());
        let blocked = effect_deliveries(
            &l,
            &Effect::Blocked,
            Some("Permission required: Bash"),
            true,
        );
        assert!(param(&blocked[0], "text")
            .unwrap()
            .contains("Permission required: Bash"));
        let default = effect_deliveries(&l, &Effect::Blocked, None, true);
        assert!(param(&default[0], "text").unwrap().contains("Needs input"));
        let none = effect_deliveries(&l, &Effect::NoReply, None, true);
        assert!(param(&none[0], "text")
            .unwrap()
            .contains("without a text reply"));
        let long = transcript::Reply {
            id: "p".into(),
            text: "x".repeat(slack::MARKDOWN_LIMIT + 10),
        };
        assert!(effect_deliveries(&l, &Effect::Reply(long), None, true).len() > 1);
    }

    /// A turn with these progress texts and, if not empty, this reply.
    fn done(progress: &[&str], last: &str) -> transcript::Turn {
        transcript::Turn {
            progress: progress.iter().filter_map(|id| reply(id)).collect(),
            reply: Some(last).filter(|id| !id.is_empty()).and_then(reply),
        }
    }

    #[test]
    fn local_turn_finished_between_polls_is_relayed() {
        let l = link(Watch::Idle, Some("old"), 0);
        let step = next_step(&l, Watch::Idle, None, &|| done(&[], "new"));
        assert_eq!(step.reply_id.as_deref(), Some("new"));
        assert_eq!(step.effects[0], Effect::Reply(reply("new").unwrap()));
    }

    #[test]
    fn a_running_turn_streams_each_text_it_moves_on_from_once() {
        // The turn posts "a" while working; the reply candidate "b" waits.
        let l = link(Watch::Working, Some("old"), 0);
        let s = next_step(&l, Watch::Working, None, &|| done(&["a"], "b"));
        assert_eq!(s.effects, vec![Effect::Progress(reply("a").unwrap())]);
        assert_eq!(
            (s.watch, s.reply_id.as_deref()),
            (Watch::Working, Some("a"))
        );
        assert!(s.changed(&l));
        // Read again with nothing new: nothing posted, nothing changed.
        let l = link(Watch::Working, Some("a"), 0);
        let s = next_step(&l, Watch::Working, None, &|| done(&["a"], "b"));
        assert!(s.effects.is_empty());
        assert!(!s.changed(&l));
        // A permission prompt: the text before it, then the prompt.
        let s = next_step(&l, Watch::Blocked, Some("Bash"), &|| done(&["a", "c"], ""));
        assert_eq!(
            s.effects,
            vec![
                Effect::Progress(reply("c").unwrap()),
                Effect::Blocked,
                Effect::Status(SessionStatus::Suspended)
            ]
        );
        // The turn ends: only what was not posted yet, then the reply.
        let l = link(Watch::Working, Some("c"), 0);
        let s = next_step(&l, Watch::Idle, None, &|| done(&["a", "c", "d"], "e"));
        assert_eq!(
            s.effects,
            vec![
                Effect::Progress(reply("d").unwrap()),
                Effect::Reply(reply("e").unwrap()),
                Effect::Status(SessionStatus::Active)
            ]
        );
        assert_eq!(s.reply_id.as_deref(), Some("e"));
    }

    #[test]
    fn an_idle_report_before_the_final_message_waits_for_it() {
        // The race: idle is reported, the final message isn't on disk yet.
        let l = link(Watch::Working, Some("old"), 0);
        let s = next_step(&l, Watch::Idle, None, &|| done(&["a"], ""));
        assert_eq!(s.effects, vec![Effect::Progress(reply("a").unwrap())]);
        assert_eq!((s.watch, s.idle_checks), (Watch::Working, 1));
        assert_eq!(s.reply_id.as_deref(), Some("a"));
        // Next poll: it landed and is posted as the reply.
        let l = link(Watch::Working, Some("a"), 1);
        let s = next_step(&l, Watch::Idle, None, &|| done(&["a"], "z"));
        assert_eq!(
            s.effects,
            vec![
                Effect::Reply(reply("z").unwrap()),
                Effect::Status(SessionStatus::Active)
            ]
        );
    }

    #[test]
    fn the_transcript_is_read_when_it_grew_or_the_state_changed() {
        let (w, i) = (Watch::Working, Watch::Idle);
        assert!(!needs_read(w, w, Some(10), Some(10)));
        assert!(needs_read(w, w, Some(11), Some(10)));
        assert!(needs_read(w, w, Some(10), None));
        assert!(needs_read(w, w, None, None));
        // The idle retry keeps the link Working: every poll reads.
        assert!(needs_read(i, w, Some(10), Some(10)));
    }

    #[test]
    fn a_new_link_shows_a_reply_only_between_turns() {
        let at = |turn, watch| start_point(turn, watch);
        assert_eq!(
            at(done(&["a"], "b"), Watch::Idle),
            (Some("b".into()), reply("b"))
        );
        assert_eq!(
            at(done(&["a"], "b"), Watch::Working),
            (Some("a".into()), None)
        );
        assert_eq!(
            at(done(&["a"], "b"), Watch::Blocked),
            (Some("a".into()), None)
        );
        assert_eq!(at(done(&["a"], ""), Watch::Idle), (Some("a".into()), None));
        assert_eq!(at(done(&[], "b"), Watch::Working), (None, None));
    }

    #[test]
    fn linking_mid_turn_still_relays_that_turn_s_reply() {
        // Linked while "b" is the newest text and the turn is still running.
        let (cursor, shown) = start_point(done(&["a"], "b"), Watch::Working);
        assert_eq!(shown, None);
        let l = link(Watch::Working, cursor.as_deref(), 0);
        // The turn ends with "b" as its reply: posted, not skipped.
        let s = next_step(&l, Watch::Idle, None, &|| done(&["a"], "b"));
        assert_eq!(
            s.effects,
            vec![
                Effect::Reply(reply("b").unwrap()),
                Effect::Status(SessionStatus::Active)
            ]
        );
        // Or the turn goes on and "b" becomes progress: streamed.
        let s = next_step(&l, Watch::Working, None, &|| done(&["a", "b"], ""));
        assert_eq!(s.effects, vec![Effect::Progress(reply("b").unwrap())]);
    }

    #[test]
    fn progress_between_idle_retries_is_posted_while_waiting() {
        let l = link(Watch::Working, Some("a"), 3);
        let s = next_step(&l, Watch::Idle, None, &|| done(&["a", "b"], ""));
        assert_eq!(s.effects, vec![Effect::Progress(reply("b").unwrap())]);
        assert_eq!((s.watch, s.idle_checks), (Watch::Working, 4));
        assert_eq!(s.reply_id.as_deref(), Some("b"));
    }

    #[test]
    fn finished_turn_posts_the_new_reply_once() {
        let l = link(Watch::Working, Some("old"), 0);
        let s = next_step(&l, Watch::Idle, None, &|| done(&[], "new"));
        assert_eq!(s.watch, Watch::Idle);
        assert_eq!(s.reply_id.as_deref(), Some("new"));
        assert_eq!(s.effects[0], Effect::Reply(reply("new").unwrap()));
        assert_eq!(s.effects[1], Effect::Status(SessionStatus::Active));

        // Already idle with no new transcript text: nothing to post.
        let l = link(Watch::Idle, Some("new"), 0);
        let s = next_step(&l, Watch::Idle, None, &|| done(&[], "new"));
        assert!(s.effects.is_empty());
        assert!(!s.changed(&l));
    }

    #[test]
    fn idle_without_a_new_reply_waits_then_gives_up() {
        let l = link(Watch::Working, Some("same"), 0);
        let s = next_step(&l, Watch::Idle, None, &|| done(&[], "same"));
        assert_eq!((s.watch, s.idle_checks), (Watch::Working, 1));
        assert!(s.effects.is_empty());
        let l = link(Watch::Working, Some("same"), IDLE_GIVE_UP - 1);
        let s = next_step(&l, Watch::Idle, None, &transcript::Turn::default);
        assert_eq!((s.watch, s.idle_checks), (Watch::Idle, 0));
        assert_eq!(
            s.effects,
            vec![Effect::NoReply, Effect::Status(SessionStatus::Active)]
        );
    }

    #[test]
    fn long_running_turns_stay_working() {
        // An hour without reports is still a working turn for the relay.
        let mut t = task(
            "t",
            1,
            "main",
            Utc::now() - chrono::Duration::hours(1),
            false,
        );
        t.status = TaskStatus::Running;
        assert_eq!(observe(&t), Watch::Working);
        t.attention_reason = Some("Permission required: Bash".into());
        assert_eq!(observe(&t), Watch::Blocked);
        t.attention_reason = None;
        t.status = TaskStatus::Completed;
        assert_eq!(observe(&t), Watch::Idle);
        t.status = TaskStatus::Exited;
        assert_eq!(observe(&t), Watch::Exited);
    }

    #[test]
    fn working_blocked_and_exit_transitions() {
        let s = next_step(
            &link(Watch::Idle, None, 0),
            Watch::Working,
            None,
            &transcript::Turn::default,
        );
        assert_eq!(s.effects, vec![Effect::Status(SessionStatus::Processing)]);
        let s = next_step(
            &link(Watch::Working, None, 3),
            Watch::Working,
            None,
            &transcript::Turn::default,
        );
        assert!(s.effects.is_empty());
        assert_eq!(s.idle_checks, 0);

        let s = next_step(
            &link(Watch::Working, None, 0),
            Watch::Blocked,
            None,
            &transcript::Turn::default,
        );
        assert_eq!(
            s.effects,
            vec![Effect::Blocked, Effect::Status(SessionStatus::Suspended)]
        );
        let mut shown = link(Watch::Blocked, None, 0);
        shown.blocked_reason = Some("Needs input".into());
        let s = next_step(
            &shown,
            Watch::Blocked,
            Some("Needs input"),
            &transcript::Turn::default,
        );
        assert!(s.effects.is_empty());
        // Approved, then finished: the reply is posted.
        let s = next_step(&link(Watch::Blocked, None, 0), Watch::Idle, None, &|| {
            done(&[], "r")
        });
        assert!(matches!(s.effects[0], Effect::Reply(_)));

        let s = next_step(
            &link(Watch::Working, None, 0),
            Watch::Exited,
            None,
            &transcript::Turn::default,
        );
        assert_eq!(s.effects, vec![Effect::Close]);
    }

    #[test]
    fn answering_a_permission_prompt_does_not_repost_it() {
        let watch = after_reply(Watch::Blocked);
        // The agent has not reported yet: still blocked, nothing to post.
        let mut l = link(watch, None, 0);
        l.blocked_reason = Some("Permission required: Bash".into());
        let s = next_step(
            &l,
            Watch::Blocked,
            Some("Permission required: Bash"),
            &transcript::Turn::default,
        );
        assert!(s.effects.is_empty());
        // Ordinary replies expect a turn.
        assert_eq!(after_reply(Watch::Idle), Watch::Working);
    }

    #[test]
    fn a_new_permission_prompt_while_blocked_is_posted() {
        let mut l = link(Watch::Blocked, None, 0);
        l.blocked_reason = Some("Permission required: Bash".into());
        let same = next_step(
            &l,
            Watch::Blocked,
            Some("Permission required: Bash"),
            &transcript::Turn::default,
        );
        assert!(same.effects.is_empty());
        let next = next_step(
            &l,
            Watch::Blocked,
            Some("Permission required: Edit"),
            &transcript::Turn::default,
        );
        assert_eq!(next.effects[0], Effect::Blocked);
        assert_eq!(
            next.blocked_reason.as_deref(),
            Some("Permission required: Edit")
        );
        // Leaving the blocked state forgets the prompt.
        let working = next_step(&l, Watch::Working, None, &transcript::Turn::default);
        assert_eq!(working.blocked_reason, None);
        assert!(working.changed(&l));
    }

    #[test]
    fn repeated_prompts_for_one_tool_get_distinct_keys() {
        let mut t = task("t", 1, "main", Utc::now(), false);
        assert_eq!(prompt_key(&t), None);
        t.attention_reason = Some("Permission required: Bash".into());
        t.completed_at = Some(Utc::now());
        let first = prompt_key(&t);
        t.completed_at = Some(Utc::now() + chrono::Duration::seconds(3));
        let second = prompt_key(&t);
        assert_ne!(first, second);
        // The second prompt is posted although the reason text is the same.
        let mut l = link(Watch::Blocked, None, 0);
        l.blocked_reason = first;
        let s = next_step(
            &l,
            Watch::Blocked,
            second.as_deref(),
            &transcript::Turn::default,
        );
        assert_eq!(s.effects[0], Effect::Blocked);
    }

    #[test]
    fn a_prompt_gone_without_new_text_is_not_a_turn_without_reply() {
        let mut l = link(Watch::Blocked, Some("r"), 0);
        l.blocked_reason = Some("Permission required: Bash".into());
        let s = next_step(&l, Watch::Idle, None, &|| done(&[], "r"));
        assert_eq!(s.effects, vec![Effect::Status(SessionStatus::Active)]);
        assert_eq!((s.watch, s.idle_checks), (Watch::Idle, 0));
        assert_eq!(s.blocked_reason, None);
    }

    #[test]
    fn two_agents_same_prompt_in_one_second_get_distinct_keys() {
        use crate::status::{apply_report, StatusReport};
        let tmp = tempfile::TempDir::new().unwrap();
        let db = crate::db::Database::open(tmp.path().join("t.db")).unwrap();
        let say = |state, by| {
            let reason = Some("Permission required: Bash");
            apply_report(&db, "t", StatusReport { state, reason, by }).unwrap();
            prompt_key(&db.get_task_by_id("t").unwrap().unwrap())
        };
        say("working", None);
        let main = say("blocked", Some("main"));
        let sub = say("blocked", Some("a1"));
        assert!(main.is_some());
        assert_ne!(main, sub, "a1's prompt is posted");
    }

    #[test]
    fn a_prompt_shown_again_keeps_its_key() {
        use crate::status::{apply_report, StatusReport};
        let tmp = tempfile::TempDir::new().unwrap();
        let db = crate::db::Database::open(tmp.path().join("t.db")).unwrap();
        let say = |state, reason, by| {
            apply_report(&db, "t", StatusReport { state, reason, by }).unwrap();
            prompt_key(&db.get_task_by_id("t").unwrap().unwrap())
        };
        // The relay polls after every report, as it would.
        let mut l = link(Watch::Working, None, 0);
        let mut poll = |key: Option<String>| {
            let s = next_step(
                &l,
                Watch::Blocked,
                key.as_deref(),
                &transcript::Turn::default,
            );
            l.watch = s.watch;
            l.blocked_reason = s.blocked_reason;
            l.posted_prompts = s.posted_prompts;
            s.effects.contains(&Effect::Blocked)
        };
        say("working", None, None);
        let question = say("blocked", Some("Question for you"), Some("main"));
        assert!(poll(question.clone()), "main's question is posted");
        // a1's dialog spans a second boundary: the stamps differ.
        std::thread::sleep(std::time::Duration::from_millis(1100));
        let perm = say("blocked", Some("Permission required: Bash"), Some("a1"));
        assert_ne!(perm, question);
        assert!(poll(perm), "a1's prompt is posted");
        let again = say("released", None, Some("a1"));
        assert_eq!(again, question, "the same prompt");
        assert!(!poll(again), "main's question is not posted again");
        // A new prompt in the same spell still is.
        let next = say("blocked", Some("Permission required: Edit"), Some("a2"));
        assert!(poll(next));
    }

    #[test]
    fn leaving_the_blocked_state_forgets_the_posted_prompts() {
        let mut l = link(Watch::Blocked, None, 0);
        l.blocked_reason = Some("B".into());
        l.posted_prompts = vec!["A".into(), "B".into()];
        let s = next_step(&l, Watch::Working, None, &transcript::Turn::default);
        assert!(s.posted_prompts.is_empty() && s.changed(&l));
        // A link saved before the list was kept: its last prompt counts.
        l.posted_prompts.clear();
        let s = next_step(&l, Watch::Blocked, Some("B"), &transcript::Turn::default);
        assert!(s.effects.is_empty());
        assert_eq!(s.posted_prompts, vec!["B".to_string()]);
        // ... also from before keys named the agent.
        l.blocked_reason = Some("Q @1000".into());
        let s = next_step(
            &l,
            Watch::Blocked,
            Some("Q @1000 #main"),
            &transcript::Turn::default,
        );
        assert!(s.effects.is_empty());
        let s = next_step(
            &l,
            Watch::Blocked,
            Some("Q @2000 #main"),
            &transcript::Turn::default,
        );
        assert_eq!(s.effects[0], Effect::Blocked);
    }

    #[test]
    fn only_a_permission_prompt_offers_a_menu_reply() {
        assert!(blocked_note("Permission required: Bash").contains("a number picks"));
        for reason in ["Question for you", "Plan ready for review", "Needs input"] {
            let n = blocked_note(reason);
            assert!(
                n.contains(reason) && n.ends_with("Answer it at the terminal."),
                "{n}"
            );
        }
    }

    #[test]
    fn status_mapping_is_shared() {
        assert_eq!(status_of(Watch::Working), SessionStatus::Processing);
        assert_eq!(status_of(Watch::Blocked), SessionStatus::Suspended);
        assert_eq!(status_of(Watch::Idle), SessionStatus::Active);
    }
}
