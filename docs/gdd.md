# Insider: Initial Game Design Document (G1)

| | |
|---|---|
| **Version** | Initial, November 15, 2026 |
| **Gate** | G1 Concept (review November 16, 2026) |
| **Owner** | Rajvardhan Patil, as Design Lead, with Creative Director approval |
| **Build described** | `965676a` on `feature-branch` (99 automated tests pass) |
| **Companion documents** | [Configuration Document](configuration.md) · [agent-config.json](../agent-config.json) · [Project Plan and Risk Register](project-plan.md) |

**Labels used throughout.** Every rule or behavior carries one of these:

- **[Verified]**: covered by an automated test or a recorded check in [the playtest log](playtest-log.md).
- **[Implemented]**: in the code, but not yet observed with human players.
- **[Hypothesis]**: an intended experience or player behavior that still needs playtest evidence.
- **[Open]**: an unresolved question, listed again in [Section 18](#18-open-questions).

**Prior work.** Insider was first built in October 2026 for the Handshake AI Skills Studio Challenge (commits from October 1). This course project picks up that build, and its G1 investigation focuses on the AI news anchor and on the first human playtests.

---

## 1. The X

> Our game is a phone party game where you bet on a friend's stock tip that might be a lie and try to catch the bluff, with an AI news anchor that roasts only what's already been revealed.

## 2. Player, context, and motivation

**Player and context.** Groups of 3–8 friends playing in the same room or on a video call, on their own phones or laptops, with no installs or accounts. A solo player can face 2 bots instead. Rooms technically support 2–20 seats **[Verified]**, but the target experience is 3–8 people **[Open: Q6]**.

**Motivation.** Connecting with others by reading them: working out who is honest, building a reputation, and occasionally betraying it **[Hypothesis]**.

**Behavior we expect to see in a playtest if it works [Hypothesis]:**

1. Before locking in, players talk about the tip ("you lied last round!", "she's never lied to me").
2. When asked why they trusted someone, players cite that person's track record or trust score, not just the headline.
3. Players use the Shark call against people they have caught before.
4. At the reveal, players laugh, react with emoji, or repeat the news line out loud.
5. Players press Replay without being asked.

**What would challenge the hypothesis.** Players who always follow the headline and ignore the Insider (the social layer is decoration). Players who bet silently without discussion. Players who cannot explain the Partner/Shark goal after the first round.

## 3. Genre and platform

- **Genre:** social deduction and bluffing party game, with light betting.
- **Platform:** mobile-first web browser. React and Vite client; Node, Express, and Socket.IO server. **[Verified]**
- **Session:** one server-authoritative room per game. Rooms are joined with a 4-character code or a direct link. **[Verified]**
- **Deployment:** a single always-on Node instance on Render's free tier, with rooms held in memory. The deployed build has AI narration turned off (`AI_MAX_CALLS=0` in `render.yaml`). **[Verified]** The course teaches Cloudflare; whether Render is allowed needs instructor permission **[Open: Q1]**.

## 4. Pillars

1. **Read people, not charts.** The interesting decision is always "do I believe this person?", never "what does the stock really do?"
2. **Every reveal is a moment.** Each round ends in a payoff the table reacts to: a punchline, a caught Shark, a busted All In.
3. **Phone out, playing right away.** No accounts, installs, or rules lecture. A first-time player understands the goal from one round.

The pillars decide conflicts. For example, a deeper market simulation would add "chart" decisions (against pillar 1) and longer rules (against pillar 3), so it stays excluded.

## 5. Core loop

> The player bets on the Insider's tip; the game reveals the truth and whether the Insider was a Partner or a Shark; the player judges who's honest, leading to whom they trust, and how they tip, next round.

### Round flow

| Phase | Max length | What happens | Label |
|---|---|---|---|
| **TIP** | 60 s | Everyone sees a fictional headline. Only the Insider privately sees the stock's true direction and their secret role (Partner or Shark). The Insider sends an UP/DOWN tip, optionally marked **Strong**. | [Verified] |
| **GUESS** (discussion) | 120 s | Everyone else sees the tip, the Insider's trust score, and their track record. Each player picks a direction, a stake, and whether to call the Insider a Shark, while talking via quick-chat or out loud. | [Verified] |
| **REVEAL** | 8 s | The game reveals the true direction, the Insider's role, every pick, and each player's coin change. A news punchline and the Breaking News line (AI or template) play. Reactions are open. | [Verified] |
| **FINAL** | until replay | Standings, awards, trust charts, the Closing Bell report, and Replay. | [Verified] |

A phase ends early when everyone has submitted **[Verified]**. The server owns every deadline; clients only display the time **[Verified]**.

## 6. Mechanics and rules (`original-v1`)

All values come from [`server/src/game/rules.ts`](../server/src/game/rules.ts) and [`scoring.ts`](../server/src/game/scoring.ts). Two complete example games replay exactly in automated tests **[Verified]**.

### 6.1 Roles and information

- Each round, one player is the **Insider**. Turns rotate so every player is Insider the same number of times **[Verified]**.
- The Insider's secret role is drawn each round: **Partner** (50%) or **Shark** (50%) **[Verified]**.
  - A **Partner** earns when guessers are right.
  - A **Shark** earns when guessers are wrong.
- The headline has a public sentiment (UP or DOWN). The true direction matches it 60% of the time **[Verified]**, so the headline is a weak signal and the Insider's tip is the main one.
- A Shark may tell the truth (a double bluff) **[Verified]**.

### 6.2 Actions

| Who | Action | Rule | Label |
|---|---|---|---|
| Insider | Tip | UP or DOWN, sent once. On timeout the server sends a random non-Strong tip. | [Verified] |
| Insider | Strong tip | Doubles the Insider's payoff and the trust change (see 6.3). | [Verified] |
| Guesser | Direction | UP or DOWN. | [Verified] |
| Guesser | Stake | 100 or 200 coins, or **All In** for 300, which each player can use once per game. | [Verified] |
| Guesser | Shark call | Optional accusation that the Insider is a Shark. | [Verified] |
| Anyone | Quick-chat | Preset phrases and emoji, at most one per 2 s. Some phrases are only available to the current Insider. | [Verified] |
| Anyone | Reaction | 🍅 😂 🦈 during REVEAL only, at most once per 1.5 s. Cosmetic. | [Verified] |

### 6.3 Scoring

Everyone starts with **1,000 coins** and **100 trust**. Debt is allowed and nobody is eliminated **[Verified]**.

| Event | Effect | Label |
|---|---|---|
| Guesser picks the correct direction | + stake | [Verified] |
| Guesser picks the wrong direction | − stake | [Verified] |
| Correct Shark call | Caller +100; Insider −100 | [Verified] |
| Wrong Shark call (Insider was a Partner) | Caller −150, paid to the bank | [Verified] |
| Normal tip, per guesser who did what the Insider's role wanted | Insider +50 (no penalty otherwise) | [Verified] |
| Strong tip, per guesser who did what the role wanted | Insider +100 | [Verified] |
| Strong tip, per guesser who did not | Insider −100 | [Verified] |
| Timed-out guesser | Sits out: 0 change, not counted for the Insider | [Verified] |

**Trust** (public reputation, shown beside each name):

| Event | Trust change for the Insider | Label |
|---|---|---|
| Tip was true | +15 (×2 if Strong) | [Verified] |
| Tip was false | −20 (×2 if Strong) | [Verified] |
| Shark caught by at least one correct call | −10, once per round | [Verified] |
| Partner wrongly accused at least once | +10, once per round | [Verified] |
| Floor | Trust never drops below 10 | [Verified] |

Trust ratings are labeled from "AAA: Saint" (140+) down to "Known Fraud" (below 60) **[Verified]**. Trust describes past behavior, not the odds of the current role.

### 6.4 Game length

- **Quick:** 1 Insider turn each with 4+ players, 2 each with 3 players, 3 each with 2 players. **Full** doubles these. The host can also choose 1–6 turns each **[Verified]**.
- Total rounds = players × turns each.
- Maximum time per round is 3 min 8 s (60 + 120 + 8 s). A 5-player Quick game (5 rounds) takes at most about 16 minutes, and early submissions shorten it **[Implemented]**. Real session length is not yet measured **[Open: Q7]**.

### 6.5 Winning and awards

- **Winner:** most coins. Ties are broken by most correct Shark calls, then shared **[Verified]**.
- **Awards** (omitted when nobody qualifies) **[Verified]**:
  - *The Whistleblower*: most correct Shark calls.
  - *Suspiciously Honest*: highest closing trust.
  - *Golden Gullible*: most wrong picks against Sharks.
  - *The Pinocchio Prize*: best single Shark round.
- **Failure condition:** none beyond losing the standings. A player in debt keeps playing.

## 7. Dynamics we expect [Hypothesis]

- **Reputation as a resource.** Honest early rounds raise trust, which makes a later lie more profitable.
- **Double bluffs.** A known liar telling the truth, or a Shark telling the truth to bait false calls.
- **Headline vs Insider.** Players weigh a 60%-reliable headline against a person.
- **Leader sabotage.** Under `original-v1`, a Partner may prefer that the leader guesses wrong, because the leader's gain from a correct guess is larger than the Partner's +50. See [Section 15](#15-balance) **[Open: Q3]**.

## 8. Intended aesthetics

- **Fellowship:** table talk, teasing, shared moments at reveals.
- **Challenge:** reading people under time pressure.
- **Comedy:** fictional companies, punchlines, award names, playful microcopy. Jokes target decisions, never identity or appearance.

## 9. Progression

- **Within a game:** trust scores and track records accumulate. The Trust Ticker chart shows each player's history **[Verified]**.
- **Across games:** none by design (no accounts). Replay keeps the same room and bots **[Verified]**.
- **Learning:** bots have "tells" a player can learn (Section 12), and the final screen shows tell lessons **[Implemented]**.

## 10. Controls and feedback

- **Controls:** tap to pick direction, stake, and Shark call, then "Lock in". Primary controls are at least 44 px tall **[Verified]**.
- **Privacy on a shared table:** the Insider's secret is hidden behind *Hold to peek*, and *Show the Table* displays a decoy screen **[Implemented]**.
- **Feedback:**
  - Reveal: punchline first, then Breaking News line, coin changes, and "See the math" receipts **[Verified]**.
  - Shark avatar on a revealed Shark; a BANKRUPT badge after a lost All In; a falling chart and trombone on a trust drop of 30+ **[Verified]**.
  - Sound with mute, light and dark themes, and reduced motion support **[Implemented]**.
- **Onboarding:** How to play, contextual hints, an Analyst Note **[Implemented]**. Whether a first-time player understands the goal from one round is untested **[Open: Q5]**.

## 11. The AI news anchor (in-game agent)

The full specification is in the [Configuration Document](configuration.md). Summary:

- **Job:** after scoring, write a one- or two-sentence Breaking News line for each reveal (at most 45 words), and a Closing Bell summary at the end (at most 100 words).
- **Sees:** only the settled facts of the round just scored. It never sees future rounds, random seeds, chat, or session tokens.
- **Cannot:** change scores, timers, roles, or any player action. Its text is displayed, never executed.
- **Fallback:** a scripted template line, shown whenever the AI is unavailable, slow (over 2.5 s), invalid, or late.

**Agent hypothesis [Hypothesis].** We expect an AI anchor that writes one headline per reveal from settled results to make reveals funnier and more talked about, compared with scripted fill-in templates. We will investigate by alternating AI and template reveals blind in group playtests, counting reactions per reveal, and asking players which reveals they remember.

**What the scripted baseline loses.** The roast: the AI can say "Sam put 300 on a lie," while the template can only say "2 wrong picks." The scores are identical either way; only the story changes.

## 12. Scripted in-game agents

**Bots** (no AI model; probability rules in [`decisions.ts`](../server/src/bots/decisions.ts)) **[Verified]**:

| Bot | Style | Tell (when a Shark) |
|---|---|---|
| Loyal Lucy | Trusts a good tip | Extra exclamation marks |
| Skeptic Sam | Doubts Strong tips | Suspiciously precise numbers |
| Newsy Nina | Follows the headline | Mentions her "sources" |
| Wildcard Walt | Big, unpredictable bets | An almost instant tip |
| Sneaky Sal | Watches reputations | Angel emoji |
| Patient Penny | Small, cautious bets | "Safety margin" |
| Opposite Ollie | Fades the headline | Calls things "obvious" |
| Risky Rex | Aggressive, challenges confidence | Rocket emoji |

- Bots act on their personality 80% of the time, and randomly otherwise.
- Shark bots show their tell 75% of the time (85% on their first Shark round). Partner bots show a false tell 10% of the time.
- Partner bots always tell the truth.
- Bots see only what a human in their seat would see.

**Commentary anchors** Brad Bull and Barb Bear post live captions from 128 prewritten templates, using only public information. Their volume is set by a per-browser setting (Off, Big Moments, Normal, Chatty) **[Verified]**. They are separate from the AI news anchor.

## 13. Content scope

| Content | Amount | Label |
|---|---|---|
| Fictional news stories, each with an UP and a DOWN punchline | 150 stories, 300 punchlines | [Verified] |
| Commentary caption templates | 128 | [Verified] |
| Template news lines for the scripted narrator | 40 | [Verified] |
| Bot personalities | 8 | [Verified] |

All companies are invented. The content guideline ([comedy.md](comedy.md)) requires a kindness review, but no recorded editorial review exists, and automated validation is not one **[Open: Q8]**.

## 14. Edge cases

| Case | Behavior | Label |
|---|---|---|
| Insider misses the tip deadline | Random non-Strong tip is sent | [Verified] |
| Guesser misses the deadline | Sits out with 0 change | [Verified] |
| Player disconnects | Keeps their seat; reconnects with a resume token | [Verified] |
| Host leaves | Host role transfers | [Verified] |
| Duplicate or retried command | Applied once; never double-charges | [Verified] |
| Late command | Rejected by the server clock | [Verified] |
| Server restart | Active games end (rooms are in memory) | [Implemented] |
| AI slow, failing, or off | Template line shown; game never waits | [Verified] |
| All In already used | 300 option disabled | [Verified] |
| A 21st player joins | Rejected | [Verified] |

## 15. Balance

- **Partner incentive [Open: Q3].** Under `original-v1`, with two players and a 100 stake, a correct guess gives the Partner +50 and the rival +100, while a wrong guess gives the Partner 0 and the rival −100. A Partner who is behind can gain ground by misleading. A candidate rule pays the Partner twice each correct guesser's stake. Both will be compared in scripted 2-, 3-, and 5-player scenarios before choosing.
- **Role luck.** Equal Insider turns do not equalize Partner/Shark draws.
- **Shark call threshold.** Correct +100 vs wrong −150 means a call is only worth it when you believe the Insider is a Shark more than 60% of the time. Whether players sense this is untested.

## 16. Scope

**Included in the G1 investigation:** the existing build (2–20 player rooms, solo play against bots, tips, stakes, Shark calls, trust, reveals, awards) plus the AI news anchor with its template fallback.

**Excluded:** accounts and saved profiles; games that survive a server restart; real stocks or real companies; voice chat; AI-controlled bots; monetization; native apps.

**Cut first, in order:**

1. Spectator ("watch bots") mode.
2. 20-player rooms (cap at 8).
3. The AI Closing Bell (keep only per-round AI lines).

None of these are needed to test the agent hypothesis.

## 17. References and attribution

| Reference | What we use | What we change | Terms |
|---|---|---|---|
| Werewolf / Mafia (traditional party games) | Hidden roles; public accusation | Accusation becomes the Shark call; nobody is eliminated; a wrong call costs 150 coins | Mechanics only; no text, names, or art |
| Jackbox-style party games | Players join on their own phones with a room code | Browser only, no host screen required | Format only; no assets |
| *Insider* by Oink Games (2016) | Nothing: a word-guessing game that shares our name | We will rename before any public release | Name conflict, see Q2 |
| React, Vite, Express, Socket.IO, Zod | Client, server, real-time, and validation code | Used as libraries | MIT license |
| Lucide icons | UI icons | Used as a library | ISC license |
| OpenAI Responses API (gpt-4.1-mini by default) | AI news anchor text | Bounded and validated (see Configuration Document) | OpenAI API terms; requests sent with `store: false` |
| Render | Hosting | Free tier, single instance | Render terms; course permission pending (Q1) |
| News stories, punchlines, bots, commentary | All written for this game | n/a | Original |

## 18. Open questions

| # | Question | Owner role | Resolve by |
|---|---|---|---|
| Q1 | Does the instructor permit Render, or must the game move to Cloudflare? | Publishing and Release | Nov 20 |
| Q2 | What is the final title, given Oink Games' *Insider*? | Creative Director | Before G2 |
| Q3 | Keep `original-v1` Partner scoring, or adopt the candidate rule? | Design Lead | Before playtest 2 |
| Q4 | Do AI reveals actually draw more reactions and recall than template reveals? | Design Lead / BI | G2 |
| Q5 | Can a first-time player explain the Partner/Shark goal after one round? | Design Lead / QA | Playtest 1 |
| Q6 | What group size feels best: 3–5, or up to 8? | Design Lead | G2 |
| Q7 | How long does a real 5-player Quick game take? | BI | Playtest 1 |
| Q8 | Do any punchlines feel unkind or repetitive to real players? | Narrative | G2 |
| Q9 | Should the AI anchor also see earlier revealed rounds, to make callbacks ("burned twice")? | Design Lead / Tech Lead | After Q4 |
| Q10 | Should a missed guess become an automatic 100-coin bet instead of a sit-out? | Design Lead | G2 |
| Q11 | Does the live model meet the 2.5 s limit 95% of the time? Is gpt-4.1-mini still the right model? | Tech Lead / QA | Nov 23 |
