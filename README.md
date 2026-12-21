# pr-review

**Review a GitHub PR with your agent, in a local page.** The agent prepares the reading, you review in the browser, and nothing goes to GitHub before your click.

![Home screen: PR summary and the hot spots to settle](docs/home.png)

**[Try it on a made-up PR](https://c18t-com.github.io/pr-review/demo/)**: the real page, in your browser, nothing to install.

<sub>Screenshots show a made-up PR.</sub>

## What you gain

| | |
| --- | --- |
| **A reading order** | Files come in logical groups (a rule, a flow, a fix), not in alphabetical order. Generated files are set aside on their own. |
| **A map of the change** | The home screen opens on the reading path: one square per file, by group and by area of the repository, larger when more lines change. |
| **The whole change in one diagram** | An overview screen tells the business flows the PR changes, each from end to end: a diagram between the parties of the business, then each step in plain words, with the group whose code does it one click away. |
| **States, not only paths** | Under the flows, a state machine shows how the behaviour changes: the situations the business object can be in and what moves it from one to the next, before the PR and after it, each side walkable, with the list of what the PR adds, changes or removes. |
| **Context before code** | Each group has an explanation, a concrete use case and an animated before/after diagram. |
| **Explanations where you would stumble** | A lock, an implicit business rule, a call whose effect cannot be read on the spot: the agent explains it on the line, with a use case. These never go to GitHub. |
| **Behaviour checked** | Each use case is split into claims. The agent follows each one through the whole code base, the data path and the other side of the API included, and says whether it is proven, not proven or contradicted, with the files and lines. What needs a look comes first. |
| **A verdict you can challenge** | Discuss any check, proven or not: the agent verifies what you tell it in the code, then revises the verdict and its proof. |
| **Answers on the line** | Ask a question on a line, a range of lines, a file or a whole group: the agent answers in the page, from the code, and you can follow up. A discussion or a check can become a review remark, written by the agent. |
| **A chat that acts** | Ask about the whole review, or have the page handled for you: "mark all the index files as viewed", "dismiss the findings about tests". |
| **The threads already there** | Review threads open on GitHub show on their lines, resolved and outdated ones marked. You reply from the page; the reply goes out with your review. |
| **Findings you can trust** | Run a code review: each finding is checked against the existing code before you see it, with its proof. You keep or dismiss each one; those ruled out stay listed with the reason. A rerun only adds what is new. |
| **Hot spots** | What looks fragile, checks not proven and findings kept, is gathered in one list. Settle each one by discussing it, turning it into a remark or setting it aside with a word; you can still publish with some left open. |
| **A clean review** | Your notes, even rough, are reworded as [Conventional Comments](https://conventionalcomments.org/), with a suggested verdict. Each comment is its subject and one or two sentences, the detail folded under it. You can guide the draft (language, tone, severity), have it rewritten, edit or leave out any comment, then publish as a single review. |
| **You stay in control** | Nothing is posted or fixed without you. A blocking issue forces "Request changes". |
| **Others on the PR** | Reviews, comments and threads posted by other people or bots show in the page, checked every minute, and anything new opens in a window that stays until you say you have seen it. In the draft, a comment that repeats one of them is flagged with its author: you decide whether to post it. |
| **Reading that shows** | The progress bar has one segment per group. Once published, a recap shows the time read, the files reviewed and your reviews over the last 12 weeks. A mascot shows the state of the session and roams the page; a click sends it home. |
| **Pick up where you left off** | Reviewed files, remarks and draft are kept: run the skill again to resume. If the PR moved in the meantime, the agent updates the reading for the files that changed. |

## How it looks

**1. Understand the change** — a use case, replayed as a diagram.

![A group with its use case and before/after diagrams](docs/group.png)

**2. See what holds** — what the change claims to do, checked against the code.

![Behaviour checks: a contradicted claim, an unproven one and a proven one](docs/checks.png)

**3. Read, ask, decide** — questions and verified findings sit on their lines.

![Diff with a question answered by the agent](docs/diff.png)

**4. Publish** — reworded comments and a verdict, sent when you click.

![Review draft with verdict, Conventional Comments and a comment someone already made](docs/draft.png)

The page follows the browser language (English and French, English as fallback); the agent writes in the language you use with it.

## Requirements

- `node` 20.11 or later, no dependency to install
- `git`
- [`gh`](https://cli.github.com/), logged in (`gh auth login`), for a PR only

## Installation

With Claude Code:

```sh
git clone https://github.com/c18t-com/pr-review ~/.claude/skills/pr-review
```

Or clone elsewhere and link:

```sh
git clone https://github.com/c18t-com/pr-review
ln -s "$PWD/pr-review" ~/.claude/skills/pr-review
```

With another tool, give `SKILL.md` to the agent: everything goes through `node server.mjs`, nothing is specific to Claude Code.

## Usage

From a clone of the PR's repository, whose `origin` points to GitHub:

```
/pr-review 280
```

A PR URL works too. Without a number, it is the PR of the current branch. The page opens on `http://127.0.0.1:<port>/`.

Without a PR, ask for a branch or your local changes (`/pr-review the feat/x branch`, `/pr-review my uncommitted changes`). The agent runs `server.mjs prepare --branch [name] [--base ref]` (a local branch or one only on `origin`, against its merge base with the default branch) or `prepare --uncommitted` (what is not committed, untracked files included, against `HEAD`). Neither needs `gh`; the review is saved as a Markdown file instead of going to GitHub.

State is kept in `~/.local/state/pr-review/<owner>__<repo>__<number>/`, and the date of each published review in `~/.local/state/pr-review/history.json`, for the recap.

Shortcuts: `j` `k` file, `n` `p` group, `v` viewed, `c` comment, `s` unified or side by side, `e` collapse or expand all, `?` help.

To comment on a line, click its number; for a range, drag across the numbers. By keyboard: Tab to a line number, arrows to move, Shift for a range, Enter to comment.

The diff is syntax-highlighted, hidden lines open 30 at a time or all at once, and a large diff stays folded until you ask for it.

## Updating

```sh
node ~/.claude/skills/pr-review/server.mjs update
```

It runs `git pull --ff-only` in the skill's folder and refuses if it has local changes. Each review checks for a newer version and the agent tells you; nothing updates without you.

## Code review settings

On first launch, the page asks which review commands, models and effort levels to offer, then saves the file:

- `~/.config/pr-review/config.json` for yourself;
- `.pr-review.json` at the repository root for the team, to be committed. It takes precedence, except in the review of a PR that adds or changes it: until it is merged, it is only its author's proposal.

```json
{
  "commands": [{ "id": "code-review", "hint": "bugs" }],
  "models": ["opus", "sonnet"],
  "efforts": ["low", "medium", "high"]
}
```

## Who does what

| The server computes | The agent understands |
| --- | --- |
| Diff, generated files, line numbers | Groups, explanations, diagrams |
| Validation of the plan, findings and draft | Behaviour checks, answers, verification of findings |
| Publication to GitHub | Rewording |

The server refuses whatever is incomplete and says what to fix, so the result does not depend on the model. `SKILL.md` tells the agent how to write its part.

**Local only.** The server listens on `127.0.0.1`, stops when you leave the review from the page or after 30 minutes with neither an agent listening nor the page on screen, and serves the page only with the key in the link the agent gives. The state of a review is readable only by your user.

## Development

```sh
node --test test.mjs
```

`mise.toml` pins the versions of `node` and `gh` used for development: with [mise](https://mise.jdx.dev/), `mise install` gets them.

`ui/hljs.min.js` is [highlight.js](https://highlightjs.org/) 11.11.1, under the BSD-3-Clause license.

The landing page is `docs/index.html` in English and `docs/fr/index.html` in French, sharing `docs/landing.css`, served by GitHub Pages. It embeds `docs/demo/`: a copy of `ui/` on a made-up PR (`data.json`, and `data.fr.json` for French), with the server and the agent played in the browser by `demo.js`. Run `node demo.mjs` after a change in `ui/` to refresh the copy; the tests fail when it is behind. `docs/fonts/` holds [Bricolage Grotesque](https://github.com/ateliertriay/bricolage), under the SIL Open Font License 1.1.
