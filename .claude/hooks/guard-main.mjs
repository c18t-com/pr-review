// Claude Code PreToolUse hook on Bash: refuses a commit on main, a push to main and the push of a branch
// that is behind main (see .claude/rules/workflow.md).
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// What is refused in `command`, run on `branch`: a sentence, or nothing when it may run.
// `behind`: main has commits this branch does not have.
export function refused(command, branch, behind = false) {
  for (const part of String(command).split(/&&|\|\||[;|\n]/)) {
    const words = part.trim().split(/\s+/)
    const verb = words.findIndex((word, index) => index > words.indexOf('git') && /^(commit|push)$/.test(word))
    if (!words.includes('git') || verb < 0) continue
    if (words[verb] === 'commit') {
      if (branch === 'main') return 'commit on main'
      continue
    }
    // push: [remote, ...refspecs]; without a refspec, the current branch goes
    const refs = words.slice(verb + 1).filter((word) => !word.startsWith('-')).slice(1)
    const targets = refs.length ? refs.map((ref) => ref.replace(/^\+/, '').split(':').pop().replace(/^refs\/heads\//, '')) : [branch]
    if (targets.some((target) => target === 'main' || (target === 'HEAD' && branch === 'main'))) return 'push to main'
    // deleting a remote branch sends no commit: nothing to be up to date with
    const deletes = words.some((word) => word === '--delete' || word === '-d') || (refs.length > 0 && refs.every((ref) => ref.startsWith(':')))
    if (behind && !deletes) return 'this branch is behind main. Bring it up to date first: git fetch origin main && git rebase origin/main'
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let input = ''
  for await (const chunk of process.stdin) input += chunk
  const { tool_input: tool, cwd } = JSON.parse(input)
  let branch = ''
  try {
    branch = execFileSync('git', ['branch', '--show-current'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {} // not a repository: nothing to guard
  const command = tool?.command ?? ''
  let behind = false
  if (/\bpush\b/.test(command) && branch) {
    const git = (...args) => execFileSync('git', args, { cwd, stdio: 'ignore', timeout: 8000 })
    try {
      git('fetch', '--quiet', 'origin', 'main')
    } catch {} // offline: judged on the main already fetched
    try {
      // shortcut: judges the branch checked out, also when the push names another one; parse the refspec if that bites
      git('merge-base', '--is-ancestor', 'origin/main', 'HEAD')
    } catch (err) {
      behind = err.status === 1 // 1: not an ancestor; anything else (no origin/main): nothing to compare with
    }
  }
  const why = refused(command, branch, behind)
  if (why) {
    console.error(`Refused: ${why}. This project is trunk-based: short-lived branches cut from main, merged through a pull request.`)
    process.exit(2) // exit 2: Claude Code blocks the tool call and shows this message to the agent
  }
}
