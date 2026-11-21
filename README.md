# [Game title]

*[Placeholder: your game's title and a one-line pitch.]*

## Where things live

- The game: *[Placeholder: the folder that holds your game, for example `game/`.]*
- The gate documents (GDD and configuration document, and the later gate updates): *[Placeholder: the folder or files.]*
- The tracker: *[Placeholder: link to your Notion workspace or other tracker.]*

## Your agent team

Run this from the repository root to start your agent team with the Tech Lead and QA roles:

```
python -m team init
```

Where `python` is missing, `python3` works the same in every command. `init` runs `render` once, so you can commit right away. After each edit to `agent-team/`, run `python -m team render` and commit everything it writes. The guide is in `team/README.md`.

## Classmates' repositories

Read classmates' repositories on GitHub. Keep their tools and your coding assistant out of any clone of their repository, since its code and agent files would run on your machine.

## Handing in

Your last push to `main` before each recording deadline is what the course reviews. Gate decisions appear in the "Gate decisions" issue.
