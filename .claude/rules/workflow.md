# Workflow: trunk-based

`main` is the trunk and it is what people run: the skill is installed by cloning it and `server.mjs update` pulls it. It stays releasable at every commit.

- **Never write on `main` directly**: no commit on it, no push to it, whatever the size of the change. A hook refuses both (`.claude/hooks/guard-main.mjs`); do not work around it. GitHub refuses it too, for everyone, admins included: the ruleset "main: pull requests only" only lets `main` change through a pull request, merged by squash (one branch, one commit on `main`) and only from a branch that is up to date with `main`.
- Work on a short-lived branch cut from an up-to-date `main` (`fix/…`, `feat/…`, `chore/…`), one change per branch, merged back through a pull request within a day or two.
- No long-lived branch and no `develop`: a branch that drifts is rebased on `main`, not kept alive. The hook refuses to push a branch that is behind `main`: `git fetch origin main && git rebase origin/main` first.
- A branch is merged only with `node --test test.mjs` passing.
