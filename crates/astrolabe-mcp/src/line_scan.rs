//! Whole-buffer candidate prefilter for per-line regex search.
//!
//! Calling `Regex::is_match` once per line pays the regex start-up cost and a
//! cache-pool round trip for every line (the dominant cost on large repos,
//! with pool contention across rayon threads). Instead the cached file text is
//! searched once with a multi-line (`(?m)` + CRLF) version of the pattern, and
//! the match byte offsets are mapped back to line numbers via `CachedLines`'s
//! precomputed line-start table (grep-searcher style, zero copy). Only those
//! candidate lines are then checked with the original per-line matcher, so
//! results are identical to a per-line scan.
//!
//! Why candidates are complete: with `(?m)` + CRLF the anchors `^`/`$` match
//! at line boundaries (`\n` and `\r\n`), and `\b`/`\B` treat `\n`/`\r` like
//! the end of a line, so every per-line match is also a match of the buffer
//! pattern at the same offsets. Leftmost-first iteration can only skip a
//! position by returning a match that starts earlier and runs over it, and
//! every line such a match touches is a candidate. Patterns that can only
//! match at the very start or end of the haystack (`\A`, `\z`, a disabled `m`
//! flag) would break that, so they fall back to the per-line scan.

#[cfg(test)]
use std::cell::RefCell;

use astrolabe_core::cache::CachedLines;

/// Buffer-level matcher; `None` means "scan every line".
pub(crate) struct LineScanner {
    buffer: Option<regex::Regex>,
}

impl LineScanner {
    /// `pattern` is the regex source the per-line matcher was built from
    /// (already escaped for literal queries) and `case_insensitive` its flag.
    pub(crate) fn new(pattern: &str, case_insensitive: bool) -> Self {
        let buffer = if buffer_safe(pattern) {
            regex::RegexBuilder::new(pattern)
                .multi_line(true)
                .crlf(true)
                .case_insensitive(case_insensitive)
                .build()
                .ok()
        } else {
            None
        };
        Self { buffer }
    }

    /// Per-line fallback (for tests and unsafe patterns).
    #[cfg(test)]
    pub(crate) fn per_line() -> Self {
        Self { buffer: None }
    }

    /// Visit candidate lines (0-based index, ascending, unique) directly over a
    /// [`CachedLines`] buffer with zero string copying or candidate-vec
    /// allocation. A superset of the lines the per-line matcher accepts.
    pub(crate) fn scan_cached_lines(
        &self,
        lines: &CachedLines,
        mut on_line: impl FnMut(usize, &str),
    ) {
        if lines.is_empty() {
            return;
        }
        // Synthetic `from_lines` buffers and mixed `\r`+`\n` files may retain
        // bare `\r` inside line content, which `crlf(true)` excludes from `.`.
        let Some(re) = self
            .buffer
            .as_ref()
            .filter(|_| !lines.is_owned_lines() && !lines.has_bare_cr())
        else {
            for (idx, line) in lines.iter().enumerate() {
                on_line(idx, line);
            }
            return;
        };
        let text = lines.as_text();
        let line_count = lines.len();
        let starts = &lines.line_starts()[..line_count];
        let line_of = |offset: usize| {
            starts
                .partition_point(|&s| (s as usize) <= offset)
                .saturating_sub(1)
        };
        let mut next_min = 0usize;
        for m in re.find_iter(text) {
            let first = line_of(m.start());
            // Use `m.end()` (not `m.end() - 1`): when a non-empty match
            // consumes a line's trailing newline (`m.end() == starts[k]`),
            // `find_iter` skips a zero-width match at `starts[k]` (e.g. `^\s*`
            // on `"\nfoo"`), so line `k` must also be checked as a candidate.
            let last = line_of(m.end());
            let from = first.max(next_min);
            for idx in from..=last {
                if let Some(line) = lines.get(idx) {
                    on_line(idx, line);
                }
            }
            next_min = next_min.max(last + 1);
            if next_min >= line_count {
                break;
            }
        }
    }

    /// Line indices (0-based, ascending, unique) that may match. A superset
    /// of the lines the per-line matcher accepts.
    #[cfg(test)]
    pub(crate) fn candidates(&self, lines: &[&str]) -> Vec<usize> {
        let Some(re) = &self.buffer else {
            return (0..lines.len()).collect();
        };
        if lines.is_empty() {
            return Vec::new();
        }
        thread_local! {
            static BUF: RefCell<(String, Vec<usize>)> = const { RefCell::new((String::new(), Vec::new())) };
        }
        BUF.with(|cell| {
            let mut guard = cell.borrow_mut();
            let (buf, starts) = &mut *guard;
            buf.clear();
            starts.clear();
            let total: usize = lines.iter().map(|l| l.len() + 1).sum();
            buf.reserve(total);
            for (i, line) in lines.iter().enumerate() {
                if i > 0 {
                    buf.push('\n');
                }
                starts.push(buf.len());
                buf.push_str(line);
            }
            let line_of = |offset: usize| starts.partition_point(|&s| s <= offset) - 1;
            let mut out: Vec<usize> = Vec::new();
            for m in re.find_iter(buf) {
                let first = line_of(m.start());
                let last = line_of(m.end());
                let from = out.last().map_or(first, |&l| first.max(l + 1));
                out.extend(from..=last);
            }
            // Keep the reusable buffer from pinning a huge file's memory.
            if buf.capacity() > 4 << 20 {
                *buf = String::new();
                *starts = Vec::new();
            }
            out
        })
    }
}

/// The pattern cannot use haystack-only anchors. Conservative: a false
/// "unsafe" only costs speed.
fn buffer_safe(pattern: &str) -> bool {
    if pattern.contains("\\A") || pattern.contains("\\z") {
        return false;
    }
    // Any inline flag group that clears flags (`(?-m)`, `(?i-m:…)`) might
    // clear `m`.
    let bytes = pattern.as_bytes();
    let mut i = 0;
    while let Some(pos) = pattern[i..].find("(?") {
        let start = i + pos + 2;
        let mut j = start;
        while j < bytes.len() && bytes[j] != b')' && bytes[j] != b':' {
            if bytes[j] == b'-' {
                return false;
            }
            j += 1;
        }
        i = start;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn per_line(re: &regex::Regex, lines: &[&str]) -> Vec<usize> {
        (0..lines.len())
            .filter(|&i| re.is_match(lines[i]))
            .collect()
    }

    fn check(pattern: &str, ci: bool, text: &str) {
        let lines: Vec<&str> = text.lines().collect();
        let re = regex::RegexBuilder::new(pattern)
            .case_insensitive(ci)
            .build()
            .unwrap();
        let want = per_line(&re, &lines);
        let scanner = LineScanner::new(pattern, ci);
        let cands = scanner.candidates(&lines);
        let got: Vec<usize> = cands
            .iter()
            .copied()
            .filter(|&i| re.is_match(lines[i]))
            .collect();
        assert_eq!(got, want, "pattern {pattern:?} on {text:?}");
        assert!(cands.windows(2).all(|w| w[0] < w[1]), "{cands:?}");

        // Verify the zero-copy CachedLines path matches per-line semantics
        // identically, including CRLF line endings and empty lines.
        let cached = CachedLines::from_text(text);
        let mut cached_cands = Vec::new();
        let mut cached_got = Vec::new();
        scanner.scan_cached_lines(&cached, |i, line| {
            cached_cands.push(i);
            if re.is_match(line) {
                cached_got.push(i);
            }
        });
        assert_eq!(cached_got, want, "cached pattern {pattern:?} on {text:?}");
        assert!(
            cached_cands.windows(2).all(|w| w[0] < w[1]),
            "cached_cands not strictly ascending: {cached_cands:?}"
        );

        assert_eq!(
            LineScanner::per_line().candidates(&lines).len(),
            lines.len()
        );
    }

    const TEXT: &str = "fn main() {\n    let x = foo(1);\n\n  // TODO: Foo bar\nfoo\n}\r\nend foo\nFOO\nbaz\n\nquxfoo\n";

    #[test]
    fn candidates_match_per_line_scan() {
        let patterns = [
            "foo",
            "FOO",
            "^foo",
            "foo$",
            "^$",
            "^",
            "$",
            "\\bfoo\\b",
            "\\Bfoo",
            "x*",
            "a[^b]*c",
            "o\\s+b",
            "[^z]+",
            "(?s).",
            "(?s)foo.*bar",
            "\\s",
            "(?i)foo",
            "\\Afoo",
            "foo\\z",
            "(?-m)^foo",
            "(?i-m)^end",
            "^\\s*//",
            "\\}$",
            "let \\w+ =",
            "zzz",
            "",
            ".*",
            "o\\n?b",
            "[\\s\\S]{2}",
            "(?x)foo # c)",
            "a|^b",
            "(?i)x|^foo",
        ];
        for p in patterns {
            for ci in [false, true] {
                check(p, ci, TEXT);
                check(p, ci, "");
                check(p, ci, "\n\n");
                check(p, ci, "foo");
                check(p, ci, "ab\nc\nabc\n  foo bar\nfoo\tbar");
                check(p, ci, "日本語 foo\nÉté FOO\nß");
            }
        }
    }

    /// Pseudo-random texts over a tiny alphabet, so lines collide with the
    /// patterns often and matches straddle line ends.
    #[test]
    fn candidates_match_per_line_scan_on_random_texts() {
        let mut seed: u64 = 0x9e37_79b9_7f4a_7c15;
        let mut next = move || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        let alphabet = ['a', 'b', 'A', ' ', '\n', '\n', '_', '(', 'é'];
        let patterns = [
            "ab", "a b", "^a", "b$", "^$", "\\ba\\b", "a\\s*b", "[^b]+b", "(?s)a.b", "a|^b", "A",
            "\\(", "b\\s", "_\\w", "\\Ba", "é", "^\\s*\\(",
        ];
        for _ in 0..400 {
            let len = (next() % 60) as usize;
            let text: String = (0..len)
                .map(|_| alphabet[(next() % alphabet.len() as u64) as usize])
                .collect();
            for p in patterns {
                check(p, false, &text);
                check(p, true, &text);
                check(&regex::escape(p), false, &text);
            }
        }
    }

    #[test]
    fn haystack_anchors_fall_back_to_every_line() {
        for p in ["\\Afoo", "foo\\z", "(?-m)^foo", "(?i-m:x)"] {
            assert!(!buffer_safe(p), "{p}");
        }
        for p in ["foo", "(?i)foo", "(?s:a.b)", "a-b", "^x$"] {
            assert!(buffer_safe(p), "{p}");
        }
    }

    #[test]
    fn literal_candidates_are_only_matching_lines() {
        let lines: Vec<&str> = TEXT.lines().collect();
        let scanner = LineScanner::new(&regex::escape("foo"), false);
        assert_eq!(scanner.candidates(&lines), vec![1, 4, 6, 10]);
    }

    #[test]
    fn cached_lines_crlf_and_owned_lines_preserve_per_line_semantics() {
        for crlf_text in [
            "alpha\r\nbeta\r\n\r\nfoo$\r\n}\r\n",
            "\r\n\r\n",
            "\nfoo",
            "\r\nfoo",
            "foo\r\nbar foo\r\n",
        ] {
            for pat in [
                "^beta$", "^$", "foo$", "\\}$", "foo", "^\\s*$", "^\\s*", "a.*a",
            ] {
                check(pat, false, crlf_text);
                check(pat, true, crlf_text);
            }
        }
        // Mixed bare `\r` + `\n` files retain `\r` inside line content; verify
        // `scan_cached_lines` falls back so `.` still matches bare `\r`.
        let mixed = CachedLines::from_text("a\rb\nother\n");
        assert!(mixed.has_bare_cr());
        for pat in ["a.b", "^a.b$", ".{3}"] {
            let re = regex::Regex::new(pat).unwrap();
            let want: Vec<usize> = mixed
                .iter()
                .enumerate()
                .filter_map(|(i, l)| re.is_match(l).then_some(i))
                .collect();
            let scanner = LineScanner::new(pat, false);
            let mut got = Vec::new();
            scanner.scan_cached_lines(&mixed, |i, line| {
                if re.is_match(line) {
                    got.push(i);
                }
            });
            assert_eq!(got, want, "mixed CR+LF failed for {pat:?}");
        }
        // Owned lines with bare `\r` fall back cleanly so `.` still matches `\r`.
        let owned = CachedLines::from_lines(vec!["a\rb".into(), "cd".into()]);
        let scanner = LineScanner::new("a.b", false);
        let mut got = Vec::new();
        scanner.scan_cached_lines(&owned, |i, line| {
            if regex::Regex::new("a.b").unwrap().is_match(line) {
                got.push(i);
            }
        });
        assert_eq!(got, vec![0]);
    }
}
