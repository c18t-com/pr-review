# pr-review

A skill for interactive review of a GitHub PR, in a local page.

The agent reads the PR and prepares a reading path: the files sorted into logical groups, each with an explanation, a use case and an animated diagram. You review in the browser, tick what is reviewed, write down your remarks and ask your questions, which the agent answers in the page. You can run a code review: each finding is verified against the code before it is shown to you. At the end, the agent rewords what you keep in the [Conventional Comments](https://conventionalcomments.org/) format and suggests a verdict. Nothing goes to GitHub before your click.

The page localizes itself from the browser language (English and French shipped, English as fallback), and the agent writes in the language you use with it.

## Requirements

- `node` 20.11 or later, with no dependency to install
- `git`
- [`gh`](https://cli.github.com/), logged in (`gh auth login`)

## Installation

The repository is the skill's folder: `SKILL.md` is at the root.

With Claude Code, clone into the skills folder:

```sh
git clone https://github.com/c18t-com/pr-review ~/.claude/skills/pr-review
```

Or clone elsewhere and link:

```sh
git clone https://github.com/c18t-com/pr-review
ln -s "$PWD/pr-review" ~/.claude/skills/pr-review
```

With another tool, give `SKILL.md` to the agent: everything goes through `node server.mjs`, with nothing specific to Claude Code.

## Usage

From a clone of the PR's repository, whose `origin` points to GitHub:

```
/pr-review 280
```

Without a number, it is the PR of the current branch. The page opens on `http://127.0.0.1:<port>/`.

The state of a review (plan, reviewed files, remarks, draft) is kept in `~/.local/state/pr-review/<owner>__<repo>__<number>/`: running the skill again resumes where you left off.

## Updating

```sh
node ~/.claude/skills/pr-review/server.mjs update
```

The skill updates itself with `git pull --ff-only` in its folder, and refuses if it contains local changes. At each review, it checks whether a newer version exists and the agent tells you; nothing updates without you.

## Code review settings

On first launch, the page asks which review commands, models and effort levels to offer, then saves the file:

- `~/.config/pr-review/config.json` for yourself;
- `.pr-review.json` at the repository root for the team, to be committed. It takes precedence over the personal setting.

```json
{
  "commands": [{ "id": "code-review", "hint": "bugs" }],
  "models": ["opus", "sonnet"],
  "efforts": ["low", "medium", "high"]
}
```

## What the server does, what the agent does

The server does everything that can be computed, so that the result does not depend on the model: diff, detection of generated files, line numbers from the text of a line, validation of the plan, the findings and the draft, publication to GitHub. It refuses whatever is incomplete and says what to fix.

The agent writes what requires understanding the code: the split into groups, the explanations, the answers, the verification of findings, the rewording. `SKILL.md` tells it how.

The server only listens on `127.0.0.1` and stops after 30 minutes without an agent listening. The page is only served with the key contained in the link the agent gives, and the state of a review is readable only by your user.

## Development

```sh
node --test test.mjs
```

`ui/hljs.min.js` is [highlight.js](https://highlightjs.org/) 11.11.1, under the BSD-3-Clause license.
