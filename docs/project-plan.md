# Insider: Initial Project Plan and Risk Register (G1)

| | |
|---|---|
| **Version** | Initial, November 15, 2026. Moves to Asana after the G1 decision. |
| **Owner** | Rajvardhan Patil, as Producer |
| **Companion documents** | [GDD](gdd.md) · [Configuration Document](configuration.md) · [agent-config.json](../agent-config.json) |

## 1. Gate dates

| Date | Event |
|---|---|
| Sun Nov 15, 11:59 p.m. | G1 post due (recording, deck, GDD, Configuration Document, this plan) |
| Mon Nov 16 | **G1 Concept review** |
| Tue Nov 17 | G1 decision (Approve / Hold) posted on CourseWorks |
| Thu Nov 19, 11:59 p.m. | Two Braintrust replies due |
| Mon Nov 23 | G1 graded feedback returned |
| **[Confirm in syllabus]** | **G2 Prototype / G3 Production combined review** |
| [Syllabus] | G4 Final / Pre-Launch Review; G5 Retrospective |

## 2. Goal through G2

> By the G2 review, an outside group will be able to play a full game on the deployed build with the AI news anchor switched on, and we will know whether AI-written reveals draw more reactions and are remembered more often than scripted template reveals.

## 3. What G1 approval authorizes

1. Turning on the live AI anchor for testing, with a **$5 hard spending cap**.
2. Building the blind A/B switch and per-reveal logging needed to compare AI and template reveals.
3. Running **3 group playtests** (at least 3 outside players each), recorded in the GDF reader's Section 5.9 format.
4. Settling the Partner scoring question (GDD Q3) with scripted scenarios, then playtests.

**To clear a Hold:** one recorded session with an outside player and a passing live latency test (20 calls, 95% under 2.5 s).

## 4. Tasks through G2

Estimates are my own hours, including reviewing agent work. Assumed capacity: about 10 hours a week **[confirm]**. Cycle 2 includes Thanksgiving (Nov 26), so it is lighter.

### Cycle 1: Nov 17–23

| ID | Task / outcome | Owner and delegated role | Depends on | Est. | Acceptance criteria | Evidence |
|---|---|---|---|---|---|---|
| T1 | Record the G1 decision and move this plan into Asana | Me, Producer | G1 decision | 1 h | Every task below is in Asana with owner role, dependency, and acceptance criteria | Asana project link |
| T2 | Ask the instructor whether Render is permitted or Cloudflare is required | Me, Publishing and Release | — | 0.5 h | Written answer recorded in Configuration Document C4; if Cloudflare, a migration estimate added here | Message link |
| T3 | Create the production agent files (`CLAUDE.md`, `.claude/agents/*.md`, rule-change skill) | Me, Producer + Tech Lead agent | — | 3 h | All 8 roles have an executable file; each has been used once with output linked; `agent-config.json` statuses updated | PR |
| T4 | Live narrator evaluation | Me, Tech Lead + QA agent | API key, $5 cap | 3 h | 20 live calls on recorded rounds, 5 with adversarial names. Report the returned model ID, p50/p95 latency, % valid, % fallback, and cost, plus a human fact check of every line. **Pass: p95 < 2.5 s and zero invented facts** | Report in `docs/playtest-log.md` |
| T5 | Per-reveal narration logging | Me, Tech Lead agent | — | 3 h | One record per reveal: source, latency, validation result, fallback reason. A test proves no narration text, names, or chat are logged | PR + CI |
| T6 | Blind A/B switch (`NARRATION_AB=alternate`) | Me, Tech Lead agent | T5 | 3 h | AI and template alternate by round; players cannot see which is which; tests show scores unchanged and source absent from client snapshots | PR + CI |
| T9 | Playtest protocol | Me, Design Lead + BI agents | — | 2 h | Question, consent script, anonymous IDs, procedure, observation sheet, post-game questions (GDF 5.9) | `docs/playtest-protocol.md` |
| T10 | Recruit 3 groups of 3+ outside players | Me, Producer | — | 1 h | 3 sessions scheduled by Nov 22, at least one remote | Calendar |

### Cycle 2: Nov 24–30 (Thanksgiving week)

| ID | Task / outcome | Owner and delegated role | Depends on | Est. | Acceptance criteria | Evidence |
|---|---|---|---|---|---|---|
| T7 | Count reactions per reveal, by narration source | Me, Tech Lead + BI agents | T5 | 2 h | Each reveal record includes reaction counts; no player identity stored | PR + test |
| T8 | Partner scoring scenarios | Me, Design Lead agent | — | 4 h | Scripted 2-, 3-, and 5-player scenarios compare `original-v1` with the candidate rule; table of relative standings; my decision recorded in GDD Q3 | Doc + harness commands |
| T11 | Playtest 1 | Me, Design Lead + QA | T4, T6, T7, T9, T10 | 2 h | A/B on if T4 passed, templates only otherwise. Record in 5.9 format; answers GDD Q5 and Q7 | Playtest log entry |
| T14 | Rename shortlist | Me, Creative Director | — | 1 h | 3 candidate names checked for existing games; decision by G2 | GDD Q2 |

### Cycle 3: Dec 1 to the G2 review

| ID | Task / outcome | Owner and delegated role | Depends on | Est. | Acceptance criteria | Evidence |
|---|---|---|---|---|---|---|
| T12 | Playtests 2 and 3 | Me, Design Lead + QA | T8 decision, T11 | 4 h | Both recorded in 5.9 format; changes after playtest 1 noted | Playtest log entries |
| T13 | A/B analysis | Me, BI agent | T12 | 2 h | Reactions per reveal and recall by source, with sample size and limitations; no claim beyond the data | Analysis in playtest log |
| T15 | Update GDD, Configuration Document, Risk Register; record G2 | Me, Producer | T13 | 4 h | Documents labeled Update; every Open question either resolved or carried with a reason | PR + recording |

## 5. Risk Profile (six dimensions)

| Dimension | Rating | Evidence | Mitigation |
|---|---|---|---|
| IP / Concept | Medium | "Insider" is already an Oink Games title; the build predates the course (Handshake challenge, Oct 2026) | Rename by G2 (T14); disclose prior work in every gate post |
| Business / Audience | **High** | Zero human playtests; the playtest log says fun and understanding are unverified | Three group playtests before G2 (T10, T11, T12) |
| Technology | Medium | 99 of 99 tests pass and the build is deployed, but the AI anchor has never run with a real key; Render permission is pending | Live evaluation (T4); instructor answer (T2) |
| Team | Medium | Individual project; no production agent files exist yet | Create and use the role agents (T3) |
| Genre / Mechanics | **High** | Partner scoring can reward misleading the leader (unresolved since the original plan) | Scripted scenarios, then a decision (T8) |
| Timeline | Low | Core game is built and deployed; remaining work is evaluation and playtests | Thanksgiving week planned light |

**Shared cause.** Both High ratings come from the same gap: **no human playtest evidence yet.** The same three playtests address both, so recruiting players (T10) is the most important task in this plan.

## 6. Initial Risk Register

| ID | Risk | Evidence or trigger | Impact / likelihood | Responsible role | Mitigation | Contingency | Status and next check |
|---|---|---|---|---|---|---|---|
| R1 | If no outside group has played by Dec 1, the motivation hypothesis and the agent hypothesis go to G2 untested | No session scheduled by Nov 22 | High / Medium | Producer | Recruit early, including remote groups (T10) | Remote session over video call with any 3 players; report the smaller sample honestly | Open; check Nov 22 |
| R2 | If Partner scoring still rewards misleading the leader by playtest 2, trust signals become noise and the core loop weakens | Scenarios show positive gain from sabotage; players report lying as a Partner | High / Medium | Design Lead | Scenarios (T8); candidate rule as a new versioned ruleset with its own fixtures | Ship the candidate rule for playtests 2–3 only and compare | Open; check Nov 30 |
| R3 | If live p95 latency is above 2.5 s, most reveals show templates and the A/B comparison means nothing | T4 results | High / Unknown | Tech Lead | Shorter prompt; smaller or faster model | Show the AI line later in the reveal (for example at +5 s) and lengthen REVEAL to 10 s | Open; check Nov 23 |
| R4 | If the AI states a wrong fact (name or amount), players may stop trusting the reveal | Any invented fact in T4's human check | Medium / Medium | QA | Human check in T4; add an automatic check that names and numbers in the output appear in the facts | Keep templates for facts and let the AI add only one comic sentence | Open; check Nov 23 |
| R5 | If Render is not permitted, deployment must move to Cloudflare, where the Socket.IO server needs rework | Instructor answer (T2) | High / Unknown | Publishing and Release | Ask now (T2) | Run playtests on a local network or with a time-limited permission while migrating | Open; check Nov 20 |
| R6 | If first-time players cannot explain the Partner/Shark goal after round 1, nothing else can be tested | Playtest 1 observation | High / Medium | Design Lead | Ask each player to explain their goal after round 1 | Simplify the first-round hint; add a practice round against bots | Open; check at playtest 1 |
| R7 | If the role agents are not created and used by Nov 23, Team coverage is only a list of titles at G2 | T3 not done | Medium / Low | Producer | T3 in cycle 1 | Cover the core roles first (Tech Lead, QA, Design Lead) | Open; check Nov 23 |
| R8 | If the name stays "Insider", a public release could conflict with Oink Games' title | T14 not done | Medium / High | Creative Director | Rename shortlist (T14) | Keep "Insider" as an internal working title only | Open; check at G2 |

## 7. Scope changes

None yet. Any change to a G1 commitment will be recorded here (what changed, why, the effect on capacity and quality) and sent to the instructor for approval.

## 8. First PPP (week of Nov 16)

- **Progress:** G1 documents written (GDD, Configuration Document, this plan); 99 of 99 automated tests pass on `965676a`.
- **Plans:** T1–T6, T9, T10 (cycle 1).
- **Problems:** Render permission pending (T2); playtesters not yet recruited (T10); no live AI evidence yet (T4).
