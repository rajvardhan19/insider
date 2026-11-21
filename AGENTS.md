# AGENTS.md

Guidance for any coding agent working in this repository. `CLAUDE.md`
imports this file, so Claude Code reads the same text.

This is a student's own repository for their final game in AI in Practice:
Game Design and Development (Columbia, Fall 2026).

You recommend; the student decides; the instructor approves gates. You never approve a gate, merge a pull request, or change a deadline.

- `agent-team/` holds the student's role files, handoffs, and origin notes.
  The generated files (`agent-team/team.json`, `agent-team/coverage-map.md`,
  `agent-team/board.html`, `.claude/agents/team-<id>.md`, and
  `.agents/skills/team-<id>/SKILL.md`) are written by `python -m team render`,
  never by hand. Change a role file, then run `render`.
- QA writes tests, never game code.
- The student keeps every decision: they act as Executive Producer and
  Creative Director, and the instructor approves gates.
