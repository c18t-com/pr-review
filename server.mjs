#!/usr/bin/env node
// pr-review : prépare, sert et publie une review interactive de PR. Aucune dépendance.
import http from 'node:http'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { parseRows } from './ui/diff.js'

const UI_DIR = path.join(import.meta.dirname, 'ui')
const ROOT = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local/state'), 'pr-review')
const BUSY_MS = 10 * 60e3 // sans écoute depuis moins longtemps : la session traite un évènement
const IDLE_EXIT_MS = 30 * 60e3 // sans session depuis plus longtemps : le serveur s'arrête

const sha = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 12)
const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'pipe'], ...opts })
const git = (cwd, ...args) => run('git', ['-c', 'core.quotepath=false', ...args], { cwd })
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    if (fallback !== undefined && err.code === 'ENOENT') return fallback
    throw err
  }
}
const writeJson = (file, data) => {
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 1), { mode: 0o600 })
  fs.renameSync(file + '.tmp', file)
}
const sameToken = (given, expected) => typeof given === 'string' && given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))
const fail = (message) => {
  console.error(message)
  process.exit(1)
}

// Découpe la sortie de `git diff` en fichiers. Les hunks sont lus par la page.
export function splitPatch(text) {
  const files = []
  for (const chunk of text.split(/^(?=diff --git )/m)) {
    if (!chunk.startsWith('diff --git ')) continue
    const cut = chunk.search(/^@@ /m)
    const head = cut < 0 ? chunk : chunk.slice(0, cut)
    const grab = (re) => head.match(re)?.[1].replace(/\t$/, '')
    const rest = chunk.slice(11, chunk.indexOf('\n'))
    const same = rest.slice(2, 2 + (rest.length - 5) / 2) // « a/X b/X » quand ni ---/+++ ni rename
    const newPath = grab(/^\+\+\+ b\/(.*)$/m) ?? grab(/^rename to (.*)$/m)
    const oldPath = grab(/^--- a\/(.*)$/m) ?? grab(/^rename from (.*)$/m)
    const status = /^new file mode/m.test(head)
      ? 'added'
      : /^deleted file mode/m.test(head)
        ? 'deleted'
        : /^rename from/m.test(head)
          ? 'renamed'
          : 'modified'
    const file = { path: (status === 'deleted' ? oldPath : newPath) ?? same, status, add: 0, del: 0 }
    if (status === 'renamed') file.oldPath = oldPath
    if (/^(Binary files |GIT binary patch)/m.test(head)) file.binary = true
    if (cut >= 0)
      for (const line of chunk.slice(cut).split('\n')) {
        if (line[0] === '+') file.add++
        else if (line[0] === '-') file.del++
      }
    file.hash = sha(chunk)
    file.patch = cut < 0 ? '' : chunk.slice(cut)
    files.push(file)
  }
  return files
}

const fullDiff = (meta) =>
  splitPatch(git(meta.repoDir, 'diff', '--no-color', '--no-ext-diff', '-M', meta.mergeBase, meta.headSha))

const THREADS_QUERY = `query($id:ID!){viewer{login} node(id:$id){...on PullRequest{reviewThreads(first:100){nodes{
  id isResolved isOutdated path line startLine diffSide subjectType
  comments(first:50){nodes{author{login} body createdAt url}}}}}}}`

const gql = (query, variables) => {
  try {
    return JSON.parse(run('gh', ['api', 'graphql', '--input', '-'], { input: JSON.stringify({ query, variables }) })).data
  } catch (err) {
    let detail = err.stderr || err.message
    try {
      detail = JSON.parse(err.stdout).errors.map((item) => item.message).join(' ; ')
    } catch {}
    throw new Error(String(detail).trim())
  }
}

function prepare(arg) {
  const cwd = process.cwd()
  const fields = 'id,number,title,url,author,baseRefName,headRefName,state,isDraft'
  const pr = JSON.parse(run('gh', ['pr', 'view', ...(arg ? [arg] : []), '--json', fields]))
  const [, owner, name] = pr.url.match(/github\.com\/([^/]+)\/([^/]+)\/pull\//)
  const here = run('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { cwd }).trim()
  if (here.toLowerCase() !== `${owner}/${name}`.toLowerCase())
    fail(`Cette PR est dans ${owner}/${name} : lance la commande depuis un clone de ce dépôt (ici : ${here}).`)

  const ref = `refs/pr-review/${pr.number}`
  git(cwd, 'fetch', '--quiet', 'origin', `+refs/pull/${pr.number}/head:${ref}/head`, `+refs/heads/${pr.baseRefName}:${ref}/base`)
  const headSha = git(cwd, 'rev-parse', `${ref}/head`).trim()
  const mergeBase = git(cwd, 'merge-base', `${ref}/base`, `${ref}/head`).trim()

  const dir = path.join(ROOT, `${owner}__${name}__${pr.number}`)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.chmodSync(dir, 0o700)
  const previous = readJson(path.join(dir, 'meta.json'), null)
  const data = gql(THREADS_QUERY, { id: pr.id })
  const meta = {
    repo: `${owner}/${name}`,
    repoDir: git(cwd, 'rev-parse', '--show-toplevel').trim(),
    pr: { id: pr.id, number: pr.number, title: pr.title, url: pr.url, author: pr.author.login, base: pr.baseRefName, head: pr.headRefName, state: pr.state, isDraft: pr.isDraft },
    viewer: data.viewer.login,
    mergeBase,
    headSha,
    threads: data.node.reviewThreads.nodes,
  }
  meta.files = fullDiff(meta).map(({ patch, ...file }) => file)
  markGenerated(meta)
  writeJson(path.join(dir, 'meta.json'), meta)

  const state = readJson(path.join(dir, 'state.json'), { viewed: {} })
  const oldHash = Object.fromEntries((previous?.files ?? []).map((file) => [file.path, file.hash]))
  const planExists = fs.existsSync(path.join(dir, 'plan.json'))
  console.log(
    JSON.stringify(
      {
        dir,
        title: pr.title,
        mergeBase,
        headSha,
        threads: meta.threads.length,
        resume: {
          planExists,
          planStale: planExists && previous?.headSha !== headSha,
          viewedKept: meta.files.filter((file) => state.viewed[file.path] === file.hash).length,
          changedSinceLastPass: previous ? meta.files.filter((file) => oldHash[file.path] !== file.hash).map((file) => file.path) : [],
        },
        files: meta.files.map(({ hash, ...file }) => file),
        update: updateStatus(),
        next: `Écris ${path.join(dir, 'plan.json')} (les fichiers "generated" n'y vont pas), puis : check ${dir}`,
      },
      null,
      1,
    ),
  )
}

// Fichiers produits par un outil : rangés d'office dans un groupe replié, le plan n'en décide pas.
const GENERATED_NAME = /(^|\/)(go\.sum|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|composer\.lock|Gemfile\.lock|poetry\.lock|uv\.lock)$|_templ\.go$|\.pb\.go$|\.gen\.[a-z]+$|_gen\.go$|\.min\.(js|css)$|\.snap$/
const GENERATED_MARK = 'Code generated .* DO NOT EDIT|@generated'
function markGenerated(meta) {
  let marked = ''
  try {
    marked = git(meta.repoDir, 'grep', '-l', '-E', GENERATED_MARK, meta.headSha, '--', ...meta.files.filter((file) => file.status !== 'deleted').map((file) => file.path))
  } catch {} // git grep sort en erreur quand rien ne correspond
  // La marque ne compte que dans l'en-tête : citée plus bas, elle ne doit pas suffire à replier un fichier écrit à la main
  const header = new RegExp(GENERATED_MARK)
  const byMark = new Set(
    marked
      .split('\n')
      .filter(Boolean)
      .map((line) => line.slice(line.indexOf(':') + 1))
      .filter((file) => header.test(git(meta.repoDir, 'show', `${meta.headSha}:${file}`).split('\n', 5).join('\n'))),
  )
  for (const file of meta.files) if (GENERATED_NAME.test(file.path) || byMark.has(file.path)) file.generated = true
}

// Ligne du diff désignée par son texte (`match`), et à défaut par son numéro : un numéro se compte mal, un texte se vérifie.
export function resolveAnchor(patch, item) {
  const left = item.side === 'LEFT'
  const rows = parseRows(patch, 'added').filter((row) => (left ? row.t === '-' : row.t === '+' || row.t === ' '))
  const number = (row) => (left ? row.o : row.n)
  if (!item.match) return rows.some((row) => number(row) === item.line) ? { line: item.line } : null
  const hits = rows.filter((row) => row.s.includes(item.match))
  if (!hits.length) return null
  const changed = hits.filter((row) => row.t !== ' ')
  const pool = changed.length ? changed : hits
  const best = item.line ? pool.reduce((near, row) => (Math.abs(number(row) - item.line) < Math.abs(number(near) - item.line) ? row : near)) : pool[0]
  return { line: number(best) }
}

const LABEL_MAX = 30
const SUMMARY_MAX = 500
export function loadPlan(plan, files, patches = new Map()) {
  const byPath = new Map(files.map((file) => [file.path, file]))
  const seen = new Set()
  const errors = []
  const warnings = []
  const text = (value) => (typeof value === 'string' ? value.trim() : '')
  const checkDiagrams = (owner, where) => {
    for (const diagram of owner.diagrams ?? []) {
      const actors = diagram.actors ?? []
      const steps = diagram.steps ?? []
      if (actors.length < 2 || actors.length > 4) errors.push(`${where} : un schéma a ${actors.length} acteur(s), il en faut 2 à 4`)
      if (steps.length < 1 || steps.length > 8) errors.push(`${where} : un schéma a ${steps.length} étape(s), il en faut 1 à 8`)
      for (const step of steps) {
        if (!text(step.label)) errors.push(`${where} : une étape de schéma n'a pas de label`)
        else if (step.label.length > LABEL_MAX) errors.push(`${where} : label de ${step.label.length} caractères, ${LABEL_MAX} au plus (« ${step.label} »)`)
        for (const actor of [step.from, step.to]) if (actor != null && !actors.includes(actor)) errors.push(`${where} : acteur « ${actor} » absent de actors`)
        if (step.from == null) errors.push(`${where} : étape « ${step.label} » sans from`)
      }
    }
  }
  const groups = (plan.groups ?? []).map((group, index) => {
    const where = `groupe ${index + 1} (${text(group.title) || 'sans titre'})`
    for (const field of ['title', 'intro', 'useCase']) if (!text(group[field])) errors.push(`${where} : ${field} manquant`)
    if (!group.diagrams?.length) errors.push(`${where} : diagrams manquant, il faut au moins un schéma pour le cas d'usage`)
    checkDiagrams(group, where)
    return {
      id: text(group.id) || `g${index}`,
      title: text(group.title),
      intro: text(group.intro),
      useCase: text(group.useCase),
      diagrams: group.diagrams ?? [],
      collapsed: false,
      files: (group.files ?? [])
        .map((file) => (typeof file === 'string' ? { path: file } : file))
        .filter((file) => {
          if (!byPath.has(file.path)) return errors.push(`${where} : « ${file.path} » n'est pas dans la PR`) && false
          if (seen.has(file.path)) return errors.push(`${where} : « ${file.path} » est déjà dans un autre groupe`) && false
          seen.add(file.path)
          if (byPath.get(file.path).generated) return warnings.push(`« ${file.path} » est généré : rangé d'office dans « Fichiers générés »`) && false
          return true
        }),
    }
  })
  if (!groups.length) errors.push('groups est vide')
  const generated = files.filter((file) => file.generated)
  const missing = files.filter((file) => !file.generated && !seen.has(file.path))
  if (missing.length) errors.push(`fichiers sans groupe : ${missing.map((file) => file.path).join(', ')}`)
  if (generated.length)
    groups.push({ id: 'generes', title: 'Fichiers générés', intro: 'Fichiers produits par un outil, repérés automatiquement. Rien à relire ligne à ligne.', useCase: '', diagrams: [], collapsed: true, files: generated.map((file) => ({ path: file.path })) })
  if (plan.findings?.length) errors.push('findings n\'a pas sa place dans le plan : les constats viennent de la review de code')
  const explains = (plan.explains ?? []).flatMap((item, index) => {
    const where = `explication ${index + 1} (${item.path ?? 'sans path'})`
    if (!byPath.has(item.path)) return errors.push(`${where} : fichier hors de la PR`) && []
    for (const field of ['body', 'useCase']) if (!text(item[field])) errors.push(`${where} : ${field} manquant`)
    checkDiagrams(item, where)
    const anchor = resolveAnchor(patches.get(item.path) ?? '', item)
    if (!anchor) return errors.push(`${where} : ${item.match ? `match « ${item.match} » introuvable dans le diff` : 'match manquant (le texte exact d\'une ligne du diff)'}`) && []
    return [{ side: 'RIGHT', ...item, ...anchor }]
  })
  const summary = text(plan.summary)
  if (!summary) errors.push('summary manquant : ce que fait la PR, en deux ou trois phrases')
  else if (summary.length > SUMMARY_MAX) errors.push(`summary de ${summary.length} caractères, ${SUMMARY_MAX} au plus`)
  return { summary, groups: groups.filter((group) => group.files.length), explains, errors, warnings }
}

const COMMENT_FORMAT = /^(praise|nitpick|suggestion|issue|todo|question|thought|chore|note)( \((blocking|non-blocking|if-minor)(, ?(blocking|non-blocking|if-minor))*\))?: \S/
const refuse = (lines) => Object.assign(new Error(`Refusé, corrige puis renvoie :\n- ${lines.join('\n- ')}`), { code: 400 })

// Ce que l'accueil propose pour la review de code. Rien n'est deviné : le dépôt, puis la personne, puis
// les valeurs de Claude Code. Un autre outil ou une autre équipe y met ses commandes et ses modèles.
const DEFAULT_OPTIONS = {
  commands: [{ id: 'code-review', hint: 'bugs' }, { id: 'security-review', hint: 'sécurité' }],
  models: ['fable', 'opus', 'sonnet', 'haiku'],
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
}
export const configPaths = (repoDir, home = os.homedir()) => ({
  repo: path.join(repoDir, '.pr-review.json'),
  personal: path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'pr-review', 'config.json'),
})
// Un id finit dans la consigne donnée à l'agent : rien d'autre qu'un nom, d'où que vienne le fichier
const SAFE_ID = /^[A-Za-z0-9_.:\/-]{1,64}$/
export function reviewOptions(repoDir, home = os.homedir()) {
  const paths = configPaths(repoDir, home)
  const source = ['repo', 'personal'].find((key) => readJson(paths[key], null))
  const found = source ? readJson(paths[source]) : {}
  const list = (key) => {
    const kept = (Array.isArray(found[key]) ? found[key] : []).filter((item) => SAFE_ID.test(typeof item === 'string' ? item : String(item?.id ?? '')))
    return kept.length ? kept : DEFAULT_OPTIONS[key]
  }
  return {
    // Sans fichier, l'accueil fait choisir ces réglages avant la première review de code
    source: source ?? null,
    paths,
    commands: list('commands').map((item) => (typeof item === 'string' ? { id: item, hint: '' } : { id: String(item.id), hint: String(item.hint ?? '') })),
    models: list('models').map(String),
    efforts: list('efforts').map(String),
  }
}

// Lit meta et plan, et s'arrête sur un plan invalide : mêmes exigences quel que soit le modèle qui l'a écrit.
function loadReview(dir) {
  const meta = readJson(path.join(dir, 'meta.json'))
  const patches = new Map(fullDiff(meta).map((file) => [file.path, file.patch]))
  const plan = loadPlan(readJson(path.join(dir, 'plan.json')), meta.files, patches)
  plan.warnings.forEach((line) => console.error(`note : ${line}`))
  if (plan.errors.length) fail(`Plan refusé, corrige ${path.join(dir, 'plan.json')} :\n- ${plan.errors.join('\n- ')}`)
  return { meta, plan, patches, options: reviewOptions(meta.repoDir) }
}

function serve(dir, { open = true } = {}) {
  const { meta, plan, patches, ...loaded } = loadReview(dir)
  let { options } = loaded
  const hashes = new Map(meta.files.map((file) => [file.path, file.hash]))

  const stateFile = path.join(dir, 'state.json')
  const state = { viewed: {}, items: [], findings: {}, review: { status: 'none', findings: [] }, draft: { status: 'none' }, published: [], outbox: [], ...readJson(stateFile, {}) }
  // Une review faite sur un autre commit, ou demandée à une session disparue, se relance.
  const reviewLost = state.review.status === 'pending' && !state.outbox.some((event) => event.type === 'review')
  if (state.review.headSha && state.review.headSha !== meta.headSha) state.review = { status: 'none', findings: [] }
  else if (reviewLost) state.review.status = state.review.findings?.length ? 'done' : 'none'
  const justified = () => state.review.findings.filter((item) => item.verdict === 'justified')
  for (const [file, hash] of Object.entries(state.viewed)) if (hashes.get(file) !== hash) delete state.viewed[file]
  const save = () => writeJson(stateFile, state)

  const token = crypto.randomBytes(16).toString('hex')
  // Clé de la page : stable par PR pour que l'onglet ouvert survive à une relance, lisible par le seul utilisateur
  const keyFile = path.join(dir, 'page.key')
  if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(16).toString('hex'), { mode: 0o600 })
  const pageKey = fs.readFileSync(keyFile, 'utf8').trim()
  const pages = new Set()
  let waiters = []
  let lastSession = Date.now()
  let lastStatus = ''
  const sessionStatus = () => (waiters.length ? 'listening' : Date.now() - lastSession < BUSY_MS ? 'busy' : 'away')
  const broadcast = (type, data) => pages.forEach((res) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`))
  const announce = () => {
    const status = sessionStatus()
    if (status !== lastStatus) broadcast('session', (lastStatus = status))
  }
  const flush = () => {
    if (!waiters.length || !state.outbox.length) return
    waiters.shift().end(JSON.stringify(state.outbox))
    state.outbox = []
    lastSession = Date.now()
    save()
    announce()
  }
  const emit = (event) => {
    state.outbox.push(event)
    save()
    flush()
  }

  const contextCache = new Map()
  const headLines = (file) => {
    if (!contextCache.has(file)) {
      if (contextCache.size >= 30) contextCache.delete(contextCache.keys().next().value)
      contextCache.set(file, git(meta.repoDir, 'show', `${meta.headSha}:${file}`).split('\n'))
    }
    return contextCache.get(file)
  }

  const review = () => ({
    repo: meta.repo,
    pr: meta.pr,
    viewer: meta.viewer,
    files: meta.files,
    summary: plan.summary,
    groups: plan.groups,
    findings: justified(),
    review: state.review,
    reviewOptions: options,
    explains: plan.explains,
    threads: meta.threads,
    state: { viewed: state.viewed, items: state.items, findings: state.findings, draft: state.draft, published: state.published },
    session: sessionStatus(),
  })

  const pending = () => [
    ...state.items.filter((item) => item.kind === 'remark' && !item.published).map((item) => ({ id: item.id, source: 'remark', anchor: item.anchor, text: item.text, excerpt: item.excerpt })),
    ...justified().filter((item) => state.findings[item.id] === 'keep').map((item) => ({ id: item.id, source: 'finding', anchor: { type: 'line', path: item.path, line: item.line, startLine: item.startLine, side: item.side }, text: item.body })),
  ]

  function publish() {
    const draft = state.draft
    if (draft.status !== 'ready') throw new Error('Aucun brouillon prêt.')
    const kept = draft.items.filter((item) => !item.drop && item.body.trim())
    const general = kept.filter((item) => item.anchor.type === 'general').map((item) => item.body.trim())
    const body = [draft.body?.trim(), ...general].filter(Boolean).join('\n\n')
    const reviewId = gql(
      `mutation($pr:ID!,$oid:GitObjectID!){addPullRequestReview(input:{pullRequestId:$pr,commitOID:$oid}){pullRequestReview{id}}}`,
      { pr: meta.pr.id, oid: meta.headSha },
    ).addPullRequestReview.pullRequestReview.id
    try {
      for (const item of kept) {
        const { type, path: file, line, startLine, side, startSide, threadId } = item.anchor
        if (type === 'thread')
          gql(`mutation($input:AddPullRequestReviewThreadReplyInput!){addPullRequestReviewThreadReply(input:$input){clientMutationId}}`, {
            input: { pullRequestReviewId: reviewId, pullRequestReviewThreadId: threadId, body: item.body },
          })
        else if (type !== 'general') {
          const input = { pullRequestReviewId: reviewId, path: file, body: item.body }
          if (type === 'file') input.subjectType = 'FILE'
          else {
            Object.assign(input, { line, side: side ?? 'RIGHT' })
            if (startLine && startLine !== line) Object.assign(input, { startLine, startSide: startSide ?? side ?? 'RIGHT' })
          }
          gql(`mutation($input:AddPullRequestReviewThreadInput!){addPullRequestReviewThread(input:$input){clientMutationId}}`, { input })
        }
      }
      const url = gql(
        `mutation($input:SubmitPullRequestReviewInput!){submitPullRequestReview(input:$input){pullRequestReview{url}}}`,
        { input: { pullRequestReviewId: reviewId, event: draft.verdict ?? 'COMMENT', body } },
      ).submitPullRequestReview.pullRequestReview.url
      const sent = new Set(draft.items.map((item) => item.id))
      state.items.forEach((item) => sent.has(item.id) && (item.published = true))
      for (const id of Object.keys(state.findings)) if (sent.has(id)) state.findings[id] = 'published'
      state.draft = { status: 'none' }
      state.published.push({ url, at: new Date().toISOString() })
      save()
      emit({ type: 'published', url })
      setTimeout(shutdown, 1500) // la review est partie : le temps de répondre à la page et à la session, puis on s'arrête
      return { url }
    } catch (err) {
      // une review en attente bloquerait la suivante : on la retire avant de rendre l'erreur
      try {
        gql(`mutation($id:ID!){deletePullRequestReview(input:{pullRequestReviewId:$id}){clientMutationId}}`, { id: reviewId })
      } catch {}
      throw err
    }
  }

  const routes = {
    'GET /api/review': () => review(),
    'GET /api/diff': (query) => {
      if (!patches.has(query.get('path'))) throw Object.assign(new Error('Fichier inconnu.'), { code: 404 })
      return patches.get(query.get('path'))
    },
    'GET /api/context': (query) => {
      if (!hashes.has(query.get('path'))) throw Object.assign(new Error('Fichier inconnu.'), { code: 404 })
      const lines = headLines(query.get('path'))
      const total = lines.at(-1) === '' ? lines.length - 1 : lines.length
      const start = Math.max(1, +query.get('start') || 1)
      const end = Math.min(total, +query.get('end') || total)
      return { start, lines: lines.slice(start - 1, end), total }
    },
    'POST /api/viewed': (query, body) => {
      for (const file of body.paths) {
        if (!hashes.has(file)) continue
        if (body.viewed) state.viewed[file] = hashes.get(file)
        else delete state.viewed[file]
      }
      save()
      return {}
    },
    'POST /api/items': (query, body) => {
      const index = state.items.findIndex((item) => item.id === body.id)
      if (body.deleted) {
        if (index >= 0) state.items.splice(index, 1)
      } else if (index >= 0 && body.followup != null) {
        // Suite d'une discussion : la session reçoit la nouvelle question avec tous les échanges précédents
        const item = state.items[index]
        const text = String(body.followup).trim()
        const turns = (item.turns ??= [])
        if (item.kind !== 'question' || !text) throw Object.assign(new Error('Question vide.'), { code: 400 })
        if (item.answer == null || turns.some((turn) => turn.a == null)) throw Object.assign(new Error('Claude n’a pas encore répondu à la question précédente.'), { code: 409 })
        const history = [{ question: item.text, answer: item.answer }, ...turns.map((turn) => ({ question: turn.q, answer: turn.a }))]
        turns.push({ q: text })
        emit({ type: 'question', id: item.id, anchor: item.anchor, text, excerpt: item.excerpt, history })
      } else if (index >= 0) Object.assign(state.items[index], { text: String(body.text) })
      else {
        const item = {
          id: body.id,
          kind: body.kind === 'question' ? 'question' : 'remark',
          anchor: body.anchor,
          text: String(body.text),
          excerpt: String(body.excerpt ?? '').slice(0, 4000),
          hash: hashes.get(body.anchor?.path),
        }
        state.items.push(item)
        if (item.kind === 'question') emit({ type: 'question', id: item.id, anchor: item.anchor, text: item.text, excerpt: item.excerpt })
      }
      save()
      return {}
    },
    'POST /api/finding': (query, body) => {
      if (body.decision) state.findings[body.id] = body.decision === 'keep' ? 'keep' : 'dismiss'
      else delete state.findings[body.id]
      save()
      return {}
    },
    'POST /api/code-review': (query, body) => {
      const model = options.models.find((name) => name === body.model)
      const effort = options.efforts.find((level) => level === body.effort)
      const command = options.commands.find((item) => item.id === body.command)?.id
      if (!command || !model || !effort) throw Object.assign(new Error('Commande, modèle et effort requis.'), { code: 400 })
      // Une relance ajoute aux constats déjà là : la session reçoit ceux qu'on connaît pour ne pas les refaire
      const findings = state.review.findings ?? []
      state.review = { status: 'pending', command, model, effort, headSha: state.review.headSha, findings }
      const known = findings.map(({ path: file, line, side, body: text, verdict }) => ({ path: file, line, side, body: text, verdict }))
      emit({ type: 'review', command, model, effort, pr: meta.pr.number, url: meta.pr.url, mergeBase: meta.mergeBase, headSha: meta.headSha, known })
      return state.review
    },
    'POST /api/config': (query, body) => {
      const clean = (list) => [...new Set((Array.isArray(list) ? list : []).map((value) => String(value).trim().slice(0, 100)).filter(Boolean))]
      const seen = new Set()
      const config = {
        commands: (Array.isArray(body.commands) ? body.commands : [])
          .map((item) => ({ id: String(item.id ?? '').trim().slice(0, 100), hint: String(item.hint ?? '').trim().slice(0, 200) }))
          .filter((item) => item.id && !seen.has(item.id) && seen.add(item.id)),
        models: clean(body.models),
        efforts: clean(body.efforts),
      }
      for (const [key, label] of [['commands', 'une commande'], ['models', 'un modèle'], ['efforts', 'un niveau d\'effort']])
        if (!config[key].length) throw Object.assign(new Error(`Il faut au moins ${label}.`), { code: 400 })
      const bad = [...config.commands.map((item) => item.id), ...config.models, ...config.efforts].find((id) => !SAFE_ID.test(id))
      if (bad) throw Object.assign(new Error(`« ${bad} » : un nom ne contient que lettres, chiffres et . _ : / -`), { code: 400 })
      const file = options.paths[body.target === 'repo' ? 'repo' : 'personal']
      fs.mkdirSync(path.dirname(file), { recursive: true })
      writeJson(file, config)
      options = reviewOptions(meta.repoDir)
      return options
    },
    'POST /api/finish': (query, body) => {
      const instructions = String(body.instructions ?? '').trim().slice(0, 4000)
      state.draft = { status: 'pending', verdict: state.draft.verdict }
      emit({ type: 'finish', instructions, items: pending() })
      return state.draft
    },
    'POST /api/draft': (query, body) => {
      if (state.draft.status !== 'ready') return {}
      state.draft.verdict = ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'].find((verdict) => verdict === body.verdict) ?? 'COMMENT'
      state.draft.body = String(body.body ?? '')
      for (const edit of body.items ?? []) {
        const item = state.draft.items.find((candidate) => candidate.id === edit.id)
        if (item) Object.assign(item, { body: String(edit.body), drop: !!edit.drop })
      }
      save()
      return {}
    },
    'POST /api/publish': () => publish(),
    'POST /session/answer': (query, body) => {
      const item = state.items.find((candidate) => candidate.id === body.id)
      if (!item) throw Object.assign(new Error(`Question ${body.id} introuvable.`), { code: 404 })
      const open = item.turns?.find((turn) => turn.a == null)
      if (open) open.a = String(body.text)
      else item.answer = String(body.text)
      save()
      broadcast('answer', { id: item.id, answer: item.answer, turns: item.turns ?? [] })
      return {}
    },
    'POST /session/findings': (query, body) => {
      if (body.error) {
        // La review n'a pas pu tourner comme demandé : l'utilisateur choisit autrement depuis l'accueil.
        state.review = { ...state.review, status: state.review.findings?.length ? 'done' : 'none', error: String(body.error) }
        save()
        broadcast('review', state.review)
        return { reported: true }
      }
      const problems = []
      const findings = (body.findings ?? []).map((item, index) => {
        const where = `constat ${index + 1} (${item.path ?? 'sans path'})`
        if (!hashes.has(item.path)) problems.push(`${where} : fichier hors de la PR ; rattache-le à la ligne de la PR qui le provoque`)
        for (const field of ['body', 'proof']) if (!String(item[field] ?? '').trim()) problems.push(`${where} : ${field} manquant`)
        if (!['justified', 'unjustified'].includes(item.verdict)) problems.push(`${where} : verdict doit valoir justified ou unjustified`)
        const anchor = resolveAnchor(patches.get(item.path) ?? '', item)
        if (!anchor && item.verdict === 'justified') problems.push(`${where} : ${item.match ? `match « ${item.match} » introuvable dans le diff` : 'match manquant (le texte exact d\'une ligne du diff)'}`)
        return { side: 'RIGHT', ...item, ...anchor, id: sha(`${item.path}:${item.match ?? item.line}:${item.body}`) }
      })
      if (!Array.isArray(body.findings)) problems.push('findings doit être un tableau, vide si la review ne trouve rien')
      if (problems.length) throw refuse(problems)
      // Même fichier, même ligne : c'est le constat déjà connu, on garde l'ancien et la décision prise dessus
      const spot = (item) => `${item.path}:${item.side}:${item.line ?? item.body}`
      const merged = [...(state.review.findings ?? [])]
      const spots = new Set(merged.map(spot))
      const added = findings.filter((item) => !spots.has(spot(item)) && spots.add(spot(item)))
      merged.push(...added.map((item) => ({ ...item, command: state.review.command })))
      state.review = { status: 'done', command: state.review.command, model: state.review.model, effort: state.review.effort, headSha: meta.headSha, findings: merged }
      save()
      broadcast('review', state.review)
      return { added: added.length, duplicates: findings.length - added.length, justified: merged.filter((item) => item.verdict === 'justified').length, unjustified: merged.filter((item) => item.verdict === 'unjustified').length }
    },
    'POST /session/draft': (query, body) => {
      const bodies = new Map((body.items ?? []).map((item) => [item.id, String(item.body)]))
      const wanted = pending()
      const problems = []
      if (!String(body.body ?? '').trim()) problems.push('body manquant : le message d\'ensemble de la review')
      for (const item of wanted) {
        if (!bodies.has(item.id)) problems.push(`item ${item.id} manquant`)
        else if (!COMMENT_FORMAT.test(bodies.get(item.id))) problems.push(`item ${item.id} : doit commencer par « label: » ou « label (décoration): » des Conventional Comments`)
      }
      for (const id of bodies.keys()) if (!wanted.some((item) => item.id === id)) problems.push(`item ${id} inconnu : n'ajoute aucun commentaire`)
      const suggested = ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'].find((verdict) => verdict === body.verdict)
      const reason = String(body.verdictReason ?? '').trim()
      if (!suggested) problems.push('verdict manquant : APPROVE, REQUEST_CHANGES ou COMMENT, celui que tu suggères')
      if (!reason) problems.push('verdictReason manquant : pourquoi ce verdict, en une phrase')
      if (problems.length) throw refuse(problems)
      state.draft = {
        status: 'ready',
        // Le verdict suggéré est présélectionné ; l'utilisateur garde la main dans la page
        verdict: suggested,
        suggested: { verdict: suggested, reason },
        body: String(body.body ?? ''),
        items: wanted.map((item) => ({ id: item.id, anchor: item.anchor, original: item.text, excerpt: item.excerpt, body: bodies.get(item.id) ?? item.text })),
      }
      save()
      broadcast('draft', state.draft)
      return { items: state.draft.items.length }
    },
    'POST /session/stop': () => {
      setTimeout(shutdown, 50)
      return {}
    },
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    const port = server.address().port
    const send = (code, payload, type = 'application/json') => {
      res.writeHead(code, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' })
      res.end(typeof payload === 'string' ? payload : JSON.stringify(payload))
    }
    // Garde locale : pas de rebinding DNS, pas de POST depuis un autre site, session réservée au CLI.
    const origin = req.headers.origin
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return send(403, { error: 'Hôte refusé.' })
    if (origin && origin !== `http://${req.headers.host}`) return send(403, { error: 'Origine refusée.' })
    if (req.method === 'POST' && !/^application\/json/.test(req.headers['content-type'] ?? '')) return send(415, { error: 'JSON attendu.' })
    if (url.pathname.startsWith('/api/') && !sameToken(req.headers['x-page-key'] ?? url.searchParams.get('key'), pageKey))
      return send(403, { error: 'Clé refusée : ouvre le lien donné par la session.' })
    if (url.pathname.startsWith('/session/')) {
      if (!sameToken(req.headers['x-token'], token)) return send(403, { error: 'Jeton refusé.' })
      lastSession = Date.now()
    }

    if (req.method === 'GET' && url.pathname === '/session/wait') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.flushHeaders()
      waiters.push(res)
      res.on('close', () => {
        waiters = waiters.filter((waiter) => waiter !== res)
        lastSession = Date.now()
        announce()
      })
      flush()
      return announce()
    }
    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      res.write(`event: session\ndata: ${JSON.stringify(sessionStatus())}\n\n`)
      pages.add(res)
      return res.on('close', () => pages.delete(res))
    }
    const assets = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/diff.js': ['diff.js', 'text/javascript'], '/app.css': ['app.css', 'text/css'], '/hljs.min.js': ['hljs.min.js', 'text/javascript'] }
    if (req.method === 'GET' && assets[url.pathname]) return send(200, fs.readFileSync(path.join(UI_DIR, assets[url.pathname][0]), 'utf8'), assets[url.pathname][1])

    const route = routes[`${req.method} ${url.pathname}`]
    if (!route) return send(404, { error: 'Route inconnue.' })
    try {
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > 2e6) throw Object.assign(new Error('Corps trop gros.'), { code: 413 })
      }
      const result = await route(url.searchParams, raw ? JSON.parse(raw) : {})
      send(200, result, typeof result === 'string' ? 'text/plain' : 'application/json')
    } catch (err) {
      send(err.code > 0 ? err.code : 500, { error: err.message })
    }
  })

  const shutdown = () => {
    try {
      fs.unlinkSync(path.join(dir, 'server.json'))
    } catch {}
    process.exit(0)
  }
  process.on('SIGINT', shutdown).on('SIGTERM', shutdown)
  setInterval(() => {
    announce()
    if (!waiters.length && Date.now() - lastSession > IDLE_EXIT_MS) shutdown()
  }, 30e3).unref()

  // Port stable par PR : l'onglet déjà ouvert retrouve le serveur après une relance.
  const stablePort = 4700 + (parseInt(sha(dir).slice(0, 6), 16) % 200)
  const listening = () => {
    const { port } = server.address()
    const address = `http://127.0.0.1:${port}/#${pageKey}`
    writeJson(path.join(dir, 'server.json'), { port, token, pid: process.pid, url: address })
    console.log(`URL ${address}`)
    const opener = { darwin: ['open', [address]], win32: ['cmd', ['/c', 'start', '', address]] }[process.platform] ?? ['xdg-open', [address]]
    if (open) spawn(...opener, { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
  }
  server.once('error', () => server.listen(0, '127.0.0.1', listening))
  server.listen(stablePort, '127.0.0.1', listening)
}

// Appels du CLI vers le serveur en cours.
function call(dir, method, route, body) {
  const info = readJson(path.join(dir, 'server.json'), null)
  if (!info) return Promise.reject(new Error('Serveur arrêté : relance `serve`.'))
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: info.port, path: route, method, headers: { 'x-token': info.token, 'content-type': 'application/json' } }, (res) => {
      let text = ''
      res.on('data', (chunk) => (text += chunk))
      res.on('end', () => (res.statusCode === 200 ? resolve(text) : reject(new Error(text))))
      res.on('close', () => resolve(text)) // serveur coupé en pleine attente
    })
    req.on('error', () => reject(new Error('Serveur arrêté : relance `serve`.')))
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })
}

const stdin = () => fs.readFileSync(0, 'utf8')

// Mise à jour du skill : il vit dans un clone git, on compare à son dépôt d'origine
const SKILL_DIR = path.dirname(fileURLToPath(import.meta.url))
function updateStatus() {
  try {
    const local = git(SKILL_DIR, 'rev-parse', 'HEAD').trim()
    const remote = run('git', ['ls-remote', 'origin', 'HEAD'], { cwd: SKILL_DIR, timeout: 5000 }).split('\t')[0]
    return remote && remote !== local && !git(SKILL_DIR, 'branch', '--contains', remote).trim() ? `Une mise à jour du skill existe. Dis-le à l'utilisateur ; s'il est d'accord : node ${fileURLToPath(import.meta.url)} update` : 'à jour'
  } catch {
    return 'inconnu' // pas un clone git, ou pas de réseau : la review continue
  }
}
function update() {
  try {
    git(SKILL_DIR, 'rev-parse', '--git-dir')
  } catch {
    fail(`${SKILL_DIR} n'est pas un clone git : réinstalle le skill avec git clone pour pouvoir le mettre à jour.`)
  }
  if (git(SKILL_DIR, 'status', '--porcelain').trim()) fail(`${SKILL_DIR} a des modifications locales : committe-les ou annule-les avant de mettre à jour.`)
  const before = git(SKILL_DIR, 'rev-parse', '--short', 'HEAD').trim()
  try {
    git(SKILL_DIR, 'pull', '--ff-only')
  } catch (err) {
    fail(`Mise à jour impossible : ${String(err.stderr || err.message).trim()}`)
  }
  const after = git(SKILL_DIR, 'rev-parse', '--short', 'HEAD').trim()
  if (before === after) return console.log(`Déjà à jour (${after}).`)
  console.log(`Mis à jour : ${before} → ${after}\n${git(SKILL_DIR, 'log', '--oneline', `${before}..${after}`).trim()}\n# Relis SKILL.md, puis relance start pour une review en cours : elle reprend où elle en était.`)
}

async function main([command, ...args]) {
  const dir = args[0]
  if (command === 'prepare') return prepare(args[0])
  if (command === 'update') return update()
  if (command === 'check') {
    const { plan } = loadReview(dir)
    return console.log(`Plan valide : ${plan.groups.length} groupes, ${plan.explains.length} explications. Lance : start ${dir}`)
  }
  if (command === 'start') {
    // Lance le serveur détaché et rend la main : aucun besoin d'une « tâche de fond » propre à un outil.
    await call(dir, 'POST', '/session/stop', {}).then(() => new Promise((done) => setTimeout(done, 300)), () => {})
    loadReview(dir) // un plan invalide s'arrête ici, avec ses erreurs
    const log = fs.openSync(path.join(dir, 'server.log'), 'w')
    spawn(process.execPath, [fileURLToPath(import.meta.url), 'serve', dir, ...args.slice(1)], { cwd: process.cwd(), detached: true, stdio: ['ignore', log, log] }).unref()
    for (let tries = 0; tries < 50 && !fs.existsSync(path.join(dir, 'server.json')); tries++) await new Promise((done) => setTimeout(done, 100))
    const info = readJson(path.join(dir, 'server.json'), null)
    if (!info) fail(`Le serveur n'a pas démarré, voir ${path.join(dir, 'server.log')}`)
    return console.log(`URL ${info.url}\n# Donne ce lien à l'utilisateur, puis lance : wait ${dir}`)
  }
  if (command === 'serve') {
    await call(dir, 'POST', '/session/stop', {}).then(() => new Promise((done) => setTimeout(done, 300)), () => {})
    return serve(dir, { open: !args.includes('--no-open') })
  }
  if (command === 'wait') {
    const seconds = +args[args.indexOf('--timeout') + 1] || 0
    const quiet = new Promise((done) => seconds && args.includes('--timeout') && setTimeout(() => done('[]'), seconds * 1000).unref())
    const events = await Promise.race([call(dir, 'GET', '/session/wait'), quiet])
    if (events === '[]') {
      console.log(`[]\n# Rien pour l'instant. Relance : node ${fileURLToPath(import.meta.url)} wait ${dir}${seconds ? ` --timeout ${seconds}` : ''}`)
      process.exit(0)
    }
    if (!events) fail('[{"type":"server-stopped"}]\n# Le serveur est arrêté. Dis-le à l\'utilisateur ; `serve` reprend où il en était.')
    console.log(events)
    // La marche à suivre accompagne chaque évènement : elle ne dépend pas de la mémoire du modèle.
    const self = `node ${fileURLToPath(import.meta.url)}`
    const todo = {
      question: (event) => `question ${event.id}${event.history ? ' (suite d\'une discussion, voir history)' : ''} : réponds à partir du code, avec un cas d'usage concret, puis : ${self} answer ${dir} ${event.id}  (réponse sur stdin)`,
      review: (event) => `review : fais passer la PR ${event.pr} en review par la commande ${event.command}, avec le modèle ${event.model} et l'effort ${event.effort}, sans rien poster ni corriger. Si tu ne peux pas respecter ces trois choix, envoie {"error":"…"} à findings.${event.known?.length ? ` ${event.known.length} constat(s) sont déjà dans la page (known) : n'envoie que les nouveaux.` : ''} Challenge chaque constat contre le code existant, puis : ${self} findings ${dir}  (JSON sur stdin, voir SKILL.md « La review de code »)`,
      finish: (event) => `finish : reformule les ${event.items.length} item(s) en Conventional Comments${event.instructions ? ', en suivant `instructions` (consignes de l\'utilisateur pour ce brouillon)' : ''}, puis : ${self} draft ${dir}  (JSON sur stdin, voir SKILL.md « Le brouillon »)`,
      published: (event) => `published : donne ${event.url} à l'utilisateur. Le serveur s'arrête de lui-même, n'écoute plus.`,
    }
    const list = JSON.parse(events)
    for (const event of list) console.log(`# ${todo[event.type]?.(event) ?? event.type}`)
    if (!list.some((event) => event.type === 'published')) console.log(`# Ensuite, relance aussitôt : ${self} wait ${dir}${seconds ? ` --timeout ${seconds}` : ''}`)
    return
  }
  if (command === 'answer') return console.log(await call(dir, 'POST', '/session/answer', { id: args[1], text: stdin().trim() }))
  if (command === 'findings') return console.log(await call(dir, 'POST', '/session/findings', JSON.parse(stdin())))
  if (command === 'draft') return console.log(await call(dir, 'POST', '/session/draft', JSON.parse(stdin())))
  if (command === 'stop') return call(dir, 'POST', '/session/stop', {}).catch(() => {})
  fail('Usage : server.mjs prepare [pr] | check <dir> | start <dir> [--no-open] | serve <dir> [--no-open] | wait <dir> [--timeout s] | answer <dir> <id> | findings <dir> | draft <dir> | stop <dir> | update')
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch((err) => fail(err.message))
