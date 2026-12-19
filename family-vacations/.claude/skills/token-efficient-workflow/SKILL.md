---
name: token-efficient-workflow
description: >
  Enforces token-minimal, quality-maximal discipline in Claude Code on ALL tasks: bug fixes,
  features, refactors, code review, exploration. Claude Code only; do NOT trigger in Claude.ai chat.
---

# Token-Efficient Workflow

Goal: correct code with minimal context growth. Input (file reads, command output, history) costs far more than prose — cut it first. Where `CLAUDE.md` says otherwise, `CLAUDE.md` wins.

## Finding code
- Start with Grep/Glob, never speculative reads. CLAUDE.md is already loaded; open README/docs when CLAUDE.md points to them for the area you are changing, or when the task needs them.
- Grep in `files_with_matches` mode first, then `content` with `-n` and `head_limit` on the hits only.
- Never read: `node_modules`, lockfiles, `dist`/`build`, `*.min.*`, `*.map`, generated files.
- Read with `offset`/`limit` around grep hits. Full read only for files under ~200 lines or when the whole file is the subject.
- Never re-read a file already in context unless something outside you changed it.
- Broad searches across many files or naming conventions: delegate to an Explore subagent and keep only its conclusion.

## Commands
- Cap output: `| tail -40`, `| head -40`, `-q`/`--silent`, terse reporters.
- While iterating, run the narrowest check: one test file or case, lint on changed files only. Before a commit or merge, run every check CLAUDE.md requires, in full.
- On failure, re-run only the failing target.

## Editing
- `Edit` on the smallest unique block. `Write` only for new files or rewrites of most of a file.
- Batch independent tool calls and edits in one turn.

## Planning
- When to plan, when to wait for approval and when to execute directly is set by CLAUDE.md. This skill adds no rule of its own.

## Output
- No greetings, recaps, "I will now…", "I have updated…". Never reprint unchanged code; the diff is the record.
- After edits: one line stating what was verified and the result (e.g. `tests/cart.test.js passed`, `lint: 2 errors in app.js`). If nothing was verified, say so.
- Failed tests, skipped steps and assumptions are always stated in full. The final report CLAUDE.md asks for is not filler.
- Explain only a non-obvious why; max 2 bullets.
- All clarifying questions in one message.
