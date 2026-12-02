//! The transcript reader inside `nibble session search` (Enter on a
//! result): the whole session, scrollable, with the search terms
//! highlighted and n/N jumping between the lines that contain them.
//!
//! Lines are wrapped here rather than by ratatui so every screen row is
//! known: scrolling, paging and match jumps all count real rows.

use std::ops::Range;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Borders, Paragraph};
use ratatui::Frame;
use unicode_width::UnicodeWidthChar;

use super::search;
use super::search_tui::{ACCENT, HIGHLIGHT, MUTED};

/// Spaces a tab expands to.
const TAB: &str = "    ";
/// Rows kept above a match the reader jumps to, so it has some context.
const MATCH_CONTEXT: usize = 2;

/// What a key press in the reader asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReaderAction {
    None,
    /// Close the reader and go back to the results.
    Back,
    /// Quit the search and print this session's resume details.
    Resume,
    /// Open the transcript in `$PAGER`.
    Pager,
    /// Quit the search without choosing.
    Quit,
}

/// One screen row: a byte range of one transcript line.
#[derive(Debug, Clone, PartialEq)]
struct Row {
    line: usize,
    range: Range<usize>,
}

/// One session's transcript, wrapped to the screen width.
pub struct Reader {
    /// The search doc this transcript belongs to.
    pub doc: usize,
    /// Title shown in the frame.
    title: String,
    /// The transcript as loaded, handed to the pager on Ctrl-O.
    text: String,
    /// The transcript, one entry per line, tabs expanded and control
    /// characters dropped.
    lines: Vec<String>,
    terms: Vec<String>,
    rows: Vec<Row>,
    /// Width `rows` were wrapped to; 0 before the first wrap.
    width: usize,
    /// First row of every line that contains a search term.
    matches: Vec<usize>,
    /// Index into `matches` of the match n/N last moved to, while it is on
    /// screen.
    current: Option<usize>,
    /// First row on screen.
    top: usize,
    /// Rows on screen at the last render.
    height: usize,
    /// Jump to the first match once the text is wrapped.
    jump_to_first: bool,
}

impl Reader {
    /// A reader for `text`, opening at the first line that matches `terms`
    /// (or at the top when nothing does).
    pub fn new(doc: usize, title: &str, text: &str, terms: Vec<String>) -> Self {
        Self {
            doc,
            title: title.to_string(),
            text: text.to_string(),
            lines: text.lines().map(clean).collect(),
            terms,
            rows: Vec::new(),
            width: 0,
            matches: Vec::new(),
            current: None,
            top: 0,
            height: 1,
            jump_to_first: true,
        }
    }

    /// Wrap to `width` columns (a no-op when already wrapped to it),
    /// keeping the same transcript line at the top.
    fn wrap(&mut self, width: usize) {
        let width = width.max(1);
        if width == self.width {
            return;
        }
        let line_at_top = self.rows.get(self.top).map_or(0, |r| r.line);
        self.rows = self
            .lines
            .iter()
            .enumerate()
            .flat_map(|(line, l)| {
                wrap_line(l, width)
                    .into_iter()
                    .map(move |range| Row { line, range })
            })
            .collect();
        // One match per transcript line (its first row), however many rows
        // it wraps to, so n/N move from line to line. The match count does
        // not depend on the width, so `current` stays valid.
        let matched: Vec<bool> = self
            .lines
            .iter()
            .map(|l| !search::match_ranges(l, &self.terms).is_empty())
            .collect();
        self.matches = self
            .rows
            .iter()
            .enumerate()
            .filter(|&(i, r)| matched[r.line] && (i == 0 || self.rows[i - 1].line != r.line))
            .map(|(i, _)| i)
            .collect();
        self.width = width;
        self.top = self
            .rows
            .iter()
            .position(|r| r.line >= line_at_top)
            .unwrap_or(0);
        if std::mem::take(&mut self.jump_to_first) && !self.matches.is_empty() {
            self.show_match(0);
        }
        self.clamp();
    }

    /// Lay the reader out for an area of this size: wrap and remember the
    /// page height.
    fn fit(&mut self, width: usize, height: usize) {
        self.height = height.max(1);
        self.wrap(width);
        self.clamp();
    }

    fn last_top(&self) -> usize {
        self.rows.len().saturating_sub(self.height)
    }

    fn clamp(&mut self) {
        self.top = self.top.min(self.last_top());
    }

    /// Scroll by hand: the current match is forgotten once it leaves the
    /// screen.
    fn scroll_to(&mut self, top: usize) {
        self.top = top;
        self.clamp();
        let visible = self.top..self.top + self.height;
        if self
            .current
            .is_some_and(|i| !visible.contains(&self.matches[i]))
        {
            self.current = None;
        }
    }

    fn scroll(&mut self, delta: isize) {
        self.scroll_to(self.top.saturating_add_signed(delta));
    }

    fn page(&self) -> isize {
        isize::try_from(self.height.saturating_sub(1).max(1)).unwrap_or(isize::MAX)
    }

    /// Make match `i` the current one and scroll it into view, a little
    /// below the top when the text allows.
    fn show_match(&mut self, i: usize) {
        self.current = Some(i);
        self.top = self.matches[i].saturating_sub(MATCH_CONTEXT);
        self.clamp();
    }

    /// Move to the next (or previous) match: from the current one, or
    /// without one, the first match from the top of the screen down (or
    /// the last one above it).
    fn jump(&mut self, forward: bool) {
        let target = match (self.current, forward) {
            (Some(i), true) => Some(i + 1).filter(|&j| j < self.matches.len()),
            (Some(i), false) => i.checked_sub(1),
            (None, true) => self.matches.iter().position(|&m| m >= self.top),
            (None, false) => self.matches.iter().rposition(|&m| m < self.top),
        };
        if let Some(i) = target {
            self.show_match(i);
        }
    }

    /// The transcript as loaded, for the pager.
    pub fn text(&self) -> &str {
        &self.text
    }

    /// Handle a key press (not a release: the caller filters those).
    pub fn handle_key(&mut self, key: KeyEvent) -> ReaderAction {
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        match key.code {
            KeyCode::Char('c') if ctrl => return ReaderAction::Quit,
            KeyCode::Char('r') if ctrl => return ReaderAction::Resume,
            KeyCode::Char('o') if ctrl => return ReaderAction::Pager,
            KeyCode::Char('d') if ctrl => self.scroll(self.page() / 2),
            KeyCode::Char('u') if ctrl => self.scroll(-(self.page() / 2)),
            KeyCode::Char('f') if ctrl => self.scroll(self.page()),
            KeyCode::Char('b') if ctrl => self.scroll(-self.page()),
            _ if ctrl => {}
            KeyCode::Esc | KeyCode::Char('q') => return ReaderAction::Back,
            KeyCode::Char('r') => return ReaderAction::Resume,
            KeyCode::Up | KeyCode::Char('k') => self.scroll(-1),
            KeyCode::Down | KeyCode::Char('j') | KeyCode::Enter => self.scroll(1),
            KeyCode::PageUp => self.scroll(-self.page()),
            KeyCode::PageDown | KeyCode::Char(' ') => self.scroll(self.page()),
            KeyCode::Home | KeyCode::Char('g') => self.scroll_to(0),
            KeyCode::End | KeyCode::Char('G') => self.scroll_to(self.last_top()),
            KeyCode::Char('n') => self.jump(true),
            KeyCode::Char('N') => self.jump(false),
            _ => {}
        }
        ReaderAction::None
    }

    /// The line counter and match position for the bottom of the frame.
    fn status(&self) -> String {
        let mut status = format!(
            "line {}/{}",
            self.rows.get(self.top).map_or(0, |r| r.line + 1),
            self.lines.len()
        );
        if !self.terms.is_empty() {
            match (self.current, self.matches.len()) {
                (_, 0) => status.push_str(" · no matches"),
                (Some(i), n) => status.push_str(&format!(" · match {}/{n}", i + 1)),
                (None, n) => status.push_str(&format!(" · {n} matches")),
            }
        }
        status
    }
}

/// A transcript line ready to lay out: tabs expanded, ANSI escape
/// sequences (CSI such as colours, OSC such as titles and links) and other
/// control characters dropped.
fn clean(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        match c {
            '\t' => out.push_str(TAB),
            '\u{1b}' => match chars.next() {
                // CSI: parameters, then one final byte in @..~.
                Some('[') => {
                    for c in chars.by_ref() {
                        if ('@'..='~').contains(&c) {
                            break;
                        }
                    }
                }
                // OSC: up to BEL or ST (ESC \).
                Some(']') => {
                    while let Some(c) = chars.next() {
                        if c == '\u{7}' || (c == '\u{1b}' && chars.next().is_some()) {
                            break;
                        }
                    }
                }
                // Any other escape is ESC plus one character.
                _ => {}
            },
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

/// Split `line` into byte ranges of at most `width` columns, breaking
/// after the last space where possible. A space that would start a row is
/// left out instead. An empty line is one empty row.
fn wrap_line(line: &str, width: usize) -> Vec<Range<usize>> {
    let mut rows = Vec::new();
    let mut start = 0;
    let mut cols = 0;
    // Byte offset just after the row's last space, and the row's columns
    // up to it: where the row breaks when a later character overflows.
    let mut last_space: Option<(usize, usize)> = None;
    for (i, c) in line.char_indices() {
        let w = c.width().unwrap_or(0);
        if cols + w > width && cols > 0 {
            if c == ' ' {
                rows.push(start..i);
                start = i + 1;
                cols = 0;
                last_space = None;
                continue;
            }
            match last_space.take() {
                Some((at, at_cols)) => {
                    rows.push(start..at);
                    start = at;
                    cols -= at_cols;
                    // What follows the space can still be too wide with
                    // this character (a wide one, at a narrow width).
                    if cols + w > width && cols > 0 {
                        rows.push(start..i);
                        start = i;
                        cols = 0;
                    }
                }
                None => {
                    rows.push(start..i);
                    start = i;
                    cols = 0;
                }
            }
        }
        cols += w;
        if c == ' ' {
            last_space = Some((i + 1, cols));
        }
    }
    // A last space the wrap dropped leaves nothing more to show.
    if rows.is_empty() || start < line.len() {
        rows.push(start..line.len());
    }
    rows
}

/// Draw the reader over `area`: the transcript in a frame, and a help line.
pub fn render(f: &mut Frame, reader: &mut Reader, area: Rect) {
    let [body, help] = Layout::vertical([Constraint::Min(3), Constraint::Length(1)]).areas(area);
    let inner_width = usize::from(body.width.saturating_sub(2));
    let inner_height = usize::from(body.height.saturating_sub(2));
    reader.fit(inner_width, inner_height);

    let title = Span::styled(
        format!(" {} ", reader.title),
        Style::default().fg(ACCENT).add_modifier(Modifier::BOLD),
    );
    let block = Block::default()
        .borders(Borders::ALL)
        .border_style(Style::default().fg(ACCENT))
        .title(title)
        .title_bottom(
            Line::from(Span::styled(
                format!(" {} ", reader.status()),
                Style::default().fg(MUTED),
            ))
            .right_aligned(),
        );
    let lines: Vec<Line> = reader
        .rows
        .iter()
        .skip(reader.top)
        .take(reader.height)
        .map(|row| {
            Line::from(row_spans(
                &reader.lines[row.line],
                &row.range,
                &reader.terms,
            ))
        })
        .collect();
    f.render_widget(Paragraph::new(lines).block(block), body);
    f.render_widget(
        Paragraph::new(Line::from(Span::styled(
            " ↑↓ scroll · pgup/pgdn page · g/G top/end · n/N next/prev match · ctrl-r resume · ctrl-o pager · esc back",
            Style::default().fg(MUTED),
        ))),
        help,
    );
}

/// The `row` part of `line` as spans, with term occurrences highlighted.
/// Matches are found on the whole line, so a term split across two rows is
/// highlighted on both.
fn row_spans(line: &str, row: &Range<usize>, terms: &[String]) -> Vec<Span<'static>> {
    let mut spans = Vec::new();
    let mut at = row.start;
    for (start, end) in search::match_ranges(line, terms) {
        let (start, end) = (start.max(row.start), end.min(row.end));
        if start >= end {
            continue;
        }
        if start > at {
            spans.push(Span::raw(line[at..start].to_string()));
        }
        spans.push(Span::styled(
            line[start..end].to_string(),
            Style::default().fg(HIGHLIGHT).add_modifier(Modifier::BOLD),
        ));
        at = end;
    }
    if at < row.end {
        spans.push(Span::raw(line[at..row.end].to_string()));
    }
    spans
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::backend::TestBackend;
    use ratatui::Terminal;

    fn key(code: KeyCode) -> KeyEvent {
        KeyEvent::new(code, KeyModifiers::NONE)
    }

    fn ctrl(c: char) -> KeyEvent {
        KeyEvent::new(KeyCode::Char(c), KeyModifiers::CONTROL)
    }

    /// 100 numbered lines; lines 30, 60 and 90 mention zellij.
    fn transcript() -> String {
        numbered(100, &[30, 60, 90])
    }

    /// `n` numbered lines; those in `hits` mention zellij.
    fn numbered(n: usize, hits: &[usize]) -> String {
        (1..=n)
            .map(|i| {
                if hits.contains(&i) {
                    format!("line {i} about zellij")
                } else {
                    format!("line {i}")
                }
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn reader_of(text: &str, query: &str) -> Reader {
        let mut r = Reader::new(3, "cron runner", text, search::query_terms(query));
        r.fit(40, 10);
        r
    }

    fn reader(query: &str) -> Reader {
        reader_of(&transcript(), query)
    }

    fn top_line(r: &Reader) -> &str {
        let row = &r.rows[r.top];
        &r.lines[row.line][row.range.clone()]
    }

    fn press(r: &mut Reader, c: char) {
        assert_eq!(r.handle_key(key(KeyCode::Char(c))), ReaderAction::None);
    }

    fn draw(r: &mut Reader, width: u16, height: u16) -> String {
        let mut t = Terminal::new(TestBackend::new(width, height)).unwrap();
        t.draw(|f| render(f, r, f.area())).unwrap();
        let buf = t.backend().buffer().clone();
        (0..buf.area.height)
            .map(|y| {
                (0..buf.area.width)
                    .map(|x| buf[(x, y)].symbol().to_string())
                    .collect::<String>()
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn opens_at_the_first_match_or_the_top() {
        let r = reader("zellij");
        assert_eq!(r.matches, vec![29, 59, 89]);
        assert_eq!(top_line(&r), "line 28", "two rows of context above");
        assert_eq!(r.current, Some(0));
        assert_eq!(top_line(&reader("")), "line 1");
        assert_eq!(top_line(&reader("nomatch")), "line 1");
    }

    #[test]
    fn n_and_shift_n_walk_the_matches_and_stop_at_the_ends() {
        let mut r = reader("zellij");
        press(&mut r, 'n');
        assert_eq!(top_line(&r), "line 58");
        assert_eq!(r.current, Some(1));
        press(&mut r, 'n');
        assert_eq!(r.current, Some(2));
        press(&mut r, 'n');
        assert_eq!(r.current, Some(2), "no wrap past the last match");
        press(&mut r, 'N');
        press(&mut r, 'N');
        assert_eq!(top_line(&r), "line 28");
        press(&mut r, 'N');
        assert_eq!(top_line(&r), "line 28", "no wrap before the first match");
        // Scrolling the match off screen forgets it; n then starts from
        // the top of the screen, N from just above it.
        press(&mut r, 'g');
        assert_eq!(r.current, None);
        press(&mut r, 'n');
        assert_eq!(r.current, Some(0));
        press(&mut r, 'G');
        assert_eq!(r.current, None);
        press(&mut r, 'N');
        assert_eq!(r.current, Some(2), "the last match, just above the screen");
        // Scrolling while the match stays on screen keeps it.
        press(&mut r, 'j');
        assert_eq!(r.current, Some(2));
    }

    #[test]
    fn matches_near_the_ends_are_all_reachable() {
        // The last two lines match: the screen cannot scroll far enough to
        // put either below the context rows, n still steps through both.
        let mut r = reader_of(&numbered(100, &[99, 100]), "zellij");
        assert_eq!(r.current, Some(0));
        assert_eq!(r.top, 90);
        press(&mut r, 'n');
        assert_eq!(r.current, Some(1));
        assert!(draw(&mut r, 42, 12).contains("match 2/2"));
        press(&mut r, 'N');
        assert_eq!(r.current, Some(0));
        // Same at the start, and in a transcript shorter than the screen.
        for text in [numbered(100, &[1, 2]), numbered(8, &[6, 8])] {
            let mut r = reader_of(&text, "zellij");
            assert_eq!((r.current, r.top), (Some(0), 0));
            press(&mut r, 'n');
            assert_eq!((r.current, r.top), (Some(1), 0));
            press(&mut r, 'N');
            assert_eq!(r.current, Some(0));
        }
    }

    #[test]
    fn scrolling_and_paging_are_clamped() {
        let mut r = reader("");
        r.handle_key(key(KeyCode::Up));
        assert_eq!(r.top, 0);
        for k in [
            key(KeyCode::Down),
            key(KeyCode::Char('j')),
            key(KeyCode::Enter),
        ] {
            r.handle_key(k);
        }
        assert_eq!(r.top, 3);
        r.handle_key(key(KeyCode::Char('k')));
        assert_eq!(r.top, 2);
        r.handle_key(key(KeyCode::PageDown));
        assert_eq!(r.top, 11, "a page is the height minus one row");
        r.handle_key(key(KeyCode::Char(' ')));
        r.handle_key(key(KeyCode::PageUp));
        assert_eq!(r.top, 11);
        r.handle_key(ctrl('d'));
        assert_eq!(r.top, 15);
        r.handle_key(ctrl('u'));
        r.handle_key(ctrl('f'));
        r.handle_key(ctrl('b'));
        assert_eq!(r.top, 11);
        r.handle_key(key(KeyCode::End));
        assert_eq!(r.top, 90, "the last page fills the screen");
        r.handle_key(key(KeyCode::PageDown));
        assert_eq!(r.top, 90);
        r.handle_key(key(KeyCode::Char('G')));
        assert_eq!(r.top, 90);
        r.handle_key(key(KeyCode::Home));
        assert_eq!(r.top, 0);
        // Unbound keys, with or without Ctrl, do nothing.
        r.handle_key(ctrl('x'));
        r.handle_key(key(KeyCode::F(2)));
        assert_eq!(r.top, 0);
    }

    #[test]
    fn keys_that_leave_the_reader() {
        let mut r = reader("");
        assert_eq!(r.handle_key(key(KeyCode::Esc)), ReaderAction::Back);
        assert_eq!(r.handle_key(key(KeyCode::Char('q'))), ReaderAction::Back);
        assert_eq!(r.handle_key(key(KeyCode::Char('r'))), ReaderAction::Resume);
        assert_eq!(r.handle_key(ctrl('r')), ReaderAction::Resume);
        assert_eq!(r.handle_key(ctrl('o')), ReaderAction::Pager);
        assert_eq!(r.handle_key(ctrl('c')), ReaderAction::Quit);
    }

    #[test]
    fn a_wrapped_line_is_one_match() {
        let text = format!(
            "{} zellij {} zellij end\nplain\nzellij again",
            "x ".repeat(20),
            "y ".repeat(20)
        );
        let mut r = Reader::new(0, "t", &text, search::query_terms("zellij"));
        r.fit(20, 3);
        assert!(
            r.rows.iter().filter(|row| row.line == 0).count() > 2,
            "line 0 wraps"
        );
        let first_row_of =
            |r: &Reader, line| r.rows.iter().position(|row| row.line == line).unwrap();
        assert_eq!(r.matches, vec![0, first_row_of(&r, 2)]);
        press(&mut r, 'n');
        assert_eq!(r.current, Some(1), "n skips the rest of line 0");
    }

    #[test]
    fn a_short_transcript_does_not_scroll() {
        let mut r = Reader::new(0, "t", "one\ntwo", Vec::new());
        r.fit(40, 10);
        r.handle_key(key(KeyCode::PageDown));
        r.handle_key(key(KeyCode::End));
        assert_eq!(r.top, 0);
        let mut empty = Reader::new(0, "t", "", Vec::new());
        empty.fit(40, 10);
        empty.handle_key(key(KeyCode::Down));
        empty.handle_key(key(KeyCode::Char('n')));
        assert_eq!(empty.top, 0);
        assert!(draw(&mut empty, 40, 5).contains("line 0/0"));
    }

    #[test]
    fn resizing_keeps_the_same_line_at_the_top() {
        let long = format!("{}\nshort\n{}", "word ".repeat(30), "tail ".repeat(10));
        let mut r = Reader::new(0, "t", &long, Vec::new());
        r.fit(20, 2);
        r.top = r.rows.iter().position(|row| row.line == 1).unwrap();
        r.fit(80, 2);
        assert_eq!(top_line(&r), "short");
        // Same width again is a no-op.
        r.fit(80, 2);
        assert_eq!(top_line(&r), "short");
    }

    fn wrapped(line: &str, width: usize) -> Vec<&str> {
        wrap_line(line, width)
            .into_iter()
            .map(|r| &line[r])
            .collect()
    }

    #[test]
    fn wrap_line_breaks_at_spaces_and_splits_long_words() {
        assert_eq!(wrapped("", 10), vec![""]);
        assert_eq!(wrapped("hello world", 20), vec!["hello world"]);
        assert_eq!(wrapped("hello world", 8), vec!["hello ", "world"]);
        assert_eq!(wrapped("abcdefghij", 4), vec!["abcd", "efgh", "ij"]);
        assert_eq!(
            wrapped("ab cdefghij", 4),
            vec!["ab ", "cdef", "ghij"],
            "a word longer than the width is split"
        );
        // A space at the wrap column does not start a row.
        assert_eq!(wrapped("abcd efgh", 4), vec!["abcd", "efgh"]);
        assert_eq!(wrapped("ab  cd", 3), vec!["ab ", "cd"]);
        // Wide characters count two columns.
        assert_eq!(wrapped("日本語テキスト", 6), vec!["日本語", "テキス", "ト"]);
        // Width 1 with a wide char still makes progress.
        assert_eq!(wrapped("日a", 1), vec!["日", "a"]);
        // A wide character just past a space break gets its own row when
        // it does not fit after the word.
        assert_eq!(wrapped(" abc日", 4), vec![" ", "abc", "日"]);
        // A last space dropped by the wrap leaves no blank row.
        assert_eq!(wrapped("abc ", 3), vec!["abc"]);
    }

    #[test]
    fn clean_expands_tabs_and_drops_control_characters() {
        assert_eq!(clean("a\tb\r"), "a    b");
        assert_eq!(clean("\u{1b}[1;31mred\u{1b}[0m ok"), "red ok");
        assert_eq!(clean("\u{1b}]0;title\u{7}x"), "x", "OSC ended by BEL");
        assert_eq!(
            clean("\u{1b}]8;;https://x\u{1b}\\link\u{1b}]8;;\u{1b}\\"),
            "link",
            "OSC ended by ST"
        );
        assert_eq!(clean("a\u{1b}=b\u{1b}"), "ab", "other and cut-off escapes");
        assert_eq!(clean("\u{1b}[31"), "", "unterminated CSI");
    }

    #[test]
    fn row_spans_highlight_terms_split_across_rows() {
        let terms = search::query_terms("zellij");
        let texts = |spans: Vec<Span>| {
            spans
                .iter()
                .map(|s| (s.content.to_string(), s.style.fg == Some(HIGHLIGHT)))
                .collect::<Vec<_>>()
        };
        let line = "about Zellij now";
        assert_eq!(
            texts(row_spans(line, &(0..line.len()), &terms)),
            vec![
                ("about ".to_string(), false),
                ("Zellij".to_string(), true),
                (" now".to_string(), false)
            ]
        );
        // "zellij" cut after "zel": both halves are highlighted.
        let line = "xzellijy";
        assert_eq!(
            texts(row_spans(line, &(0..4), &terms)),
            vec![("x".to_string(), false), ("zel".to_string(), true)]
        );
        assert_eq!(
            texts(row_spans(line, &(4..8), &terms)),
            vec![("lij".to_string(), true), ("y".to_string(), false)]
        );
    }

    #[test]
    fn renders_title_status_and_help() {
        let mut r = Reader::new(
            0,
            "cron runner",
            &transcript(),
            search::query_terms("zellij"),
        );
        let screen = draw(&mut r, 120, 12);
        assert!(screen.contains(" cron runner "));
        assert!(screen.contains("line 30 about zellij"));
        assert!(screen.contains("line 28/100 · match 1/3"));
        assert!(screen.contains("esc back"));

        r.handle_key(key(KeyCode::Char('g')));
        assert!(draw(&mut r, 120, 12).contains("line 1/100 · 3 matches"));
        let mut none = Reader::new(0, "t", "abc", search::query_terms("zzz"));
        assert!(draw(&mut none, 120, 12).contains("line 1/1 · no matches"));
        let mut plain = Reader::new(0, "t", "abc", Vec::new());
        assert!(draw(&mut plain, 120, 12).contains(" line 1/1 ┘"));
        assert_eq!(plain.text(), "abc");
    }
}
