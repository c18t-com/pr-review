import { parseRows, pairRows, fileZones } from './diff.js'
import { t, plural, lang } from './i18n.js'

const $ = (sel, el = document) => el.querySelector(sel)
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)]
const h = (html) => {
  const tpl = document.createElement('template')
  tpl.innerHTML = html.trim()
  return tpl.content.firstElementChild
}
const esc = (text) => String(text ?? '').replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char])
const inline = (text) =>
  esc(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>')
// Minimal Markdown: code blocks, inline code, bold, paragraphs. Everything else shows as is.
const md = (src) =>
  String(src ?? '')
    .split(/```[^\n]*\n([\s\S]*?)```/)
    .map((part, index) =>
      index % 2
        ? `<pre><code>${esc(part)}</code></pre>`
        : part.trim().split(/\n{2,}/).filter(Boolean).map((para) => `<p>${inline(para)}</p>`).join(''),
    )
    .join('')

const icon = (shape) =>
  `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shape}</svg>`
const I = {
  check: icon('<path d="m3.5 8.5 3 3 6-7"/>'),
  chevron: icon('<path d="m6 4 4 4-4 4"/>'),
  left: icon('<path d="M13 8H3m4-4L3 8l4 4"/>'),
  right: icon('<path d="M3 8h10M9 4l4 4-4 4"/>'),
  up: icon('<path d="M8 13V3M4.5 6.5 8 3l3.5 3.5"/>'),
  down: icon('<path d="M8 3v10m-3.5-3.5L8 13l3.5-3.5"/>'),
  expand: icon('<path d="M8 2.5v11M5 5.5l3-3 3 3m-6 5 3 3 3-3"/>'),
  comment: icon('<path d="M2.5 3.5h11V11H8l-3 2.5V11H2.5z"/>'),
  keys: icon('<rect x="1.5" y="4" width="13" height="8" rx="1.5"/><path d="M4.5 7h.01M7 7h.01M9.5 7h.01M12 7h.01M5 9.5h6"/>'),
}

const BIG = 1500 // changed lines beyond which a diff only loads on demand
const CHUNK = 300 // diff lines laid out per frame
const main = $('#main')
const S = { data: null, files: new Map(), group: 0, view: 'review', split: localStorage.prrSplit === '1', session: 'away' }

// The key comes in the fragment of the link given by the session; without it, the server rejects every request
const fragment = /^#[0-9a-f]{32}$/.test(location.hash) ? location.hash.slice(1) : ''
const KEY = fragment || localStorage.getItem('prr:key') || ''
if (fragment) {
  localStorage.setItem('prr:key', KEY)
  history.replaceState(null, '', location.pathname)
}
async function api(route, body) {
  const res = await fetch(route, { method: body ? 'POST' : 'GET', headers: { 'x-page-key': KEY, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) })
  const data = (res.headers.get('content-type') ?? '').includes('json') ? await res.json() : await res.text()
  if (!res.ok) throw new Error(data.error ?? res.statusText)
  return data
}
const save = (route, body) => api(route, body).catch((err) => toast(t('error.save', { error: err.message }), { error: true }))

let toastTimer
let toastGone = null // what the current toast does when it leaves without its action being used
function toast(text, { error = false, action, run, gone } = {}) {
  const el = $('#toast') ?? document.body.appendChild(h('<div id="toast" role="status"></div>'))
  const leave = () => {
    clearTimeout(toastTimer)
    const last = toastGone
    toastGone = null
    last?.()
  }
  leave()
  el.textContent = text
  el.classList.toggle('err', error)
  toastGone = gone ?? null
  if (action) {
    const button = el.appendChild(h(`<button type="button">${esc(action)}</button>`))
    button.addEventListener('click', () => {
      toastGone = null
      clearTimeout(toastTimer)
      el.textContent = ''
      run()
    })
  }
  toastTimer = setTimeout(() => {
    el.textContent = ''
    leave()
  }, error ? 8000 : 5000)
}
addEventListener('pagehide', () => toastGone?.())

const viewed = (file) => file in S.data.state.viewed
const fid = (file) => `f-${S.files.get(file).index}`
const cardOf = (file) => document.getElementById(fid(file))
const split2 = (file) => {
  const cut = file.lastIndexOf('/') + 1
  return [file.slice(0, cut), file.slice(cut)]
}
const openItems = () => S.data.state.items.filter((item) => !item.published)

// ---------- Sidebar ----------

function updateProgress() {
  const total = S.data.files.length
  const done = S.data.files.filter((file) => viewed(file.path)).length
  const pct = total ? Math.round((done / total) * 100) : 100
  const left = total - done
  $('#pct').textContent = t('percent', { count: pct })
  $('#left').textContent = left ? plural('progress.left', left, { total }) : t('progress.done')
  $('#bar').style.transform = `scaleX(${pct / 100})`
  $('.bar').setAttribute('aria-valuenow', pct)
  document.title = `${t('percent', { count: pct })} · #${S.data.pr.number} ${S.data.pr.title}`
  renderGroups()
}

// Visible in the sidebar whatever the view, as long as the code review is running.
function renderReviewing() {
  const { review } = S.data
  $('#reviewing').hidden = review.status !== 'pending'
  $('#reviewing span').textContent = t('review.running', { command: review.command ?? '' })
}

// Findings stay within reach on every view: a floating button opens the list, a click goes there.
const statePill = (id) => {
  const decision = S.data.state.findings[id]
  return `<span class="pill ${decision ?? 'todo'}">${{ keep: t('finding.kept'), dismiss: t('finding.dismissed') }[decision] ?? t('finding.todo')}</span>`
}

// Folded discussions, kept per PR in this browser
const foldedKey = () => `prr:folded:${S.data.pr.url}`
const foldedIds = () => new Set(JSON.parse(localStorage.getItem(foldedKey()) ?? '[]'))

function renderFab() {
  const list = S.data.findings.filter((item) => S.data.state.findings[item.id] !== 'published')
  const todo = list.filter((item) => !S.data.state.findings[item.id]).length
  $('#fab').hidden = !list.length
  $('#fab-btn').innerHTML = `<span>${t('fab.label')}</span><span class="gc">${todo ? plural('fab.todo', todo) : I.check}</span>`
  const top = $('#fab-list').scrollTop
  $('#fab-list').innerHTML = `<ul>${list
    .map((item) => `<li><button type="button" data-id="${esc(item.id)}" ${item.id === S.lastFinding ? 'aria-current="true"' : ''}><span class="where">${esc(split2(item.path)[1])}${item.line ? ` · L${esc(item.line)}` : ''}</span><span class="what">${inline(item.body)}</span>${statePill(item.id)}</button></li>`)
    .join('')}</ul>`
  $('#fab-list').scrollTop = top
}

function gotoFinding(id) {
  const finding = S.data.findings.find((item) => item.id === id)
  if (!finding) return
  S.lastFinding = id
  renderFab()
  return gotoCard(finding.path, `[data-finding="${CSS.escape(id)}"]`)
}

// Opens the group and the file, then brings the given card (finding or remark) on screen
async function gotoCard(path, selector) {
  const index = S.files.get(path).group
  if (S.view !== 'review' || S.group !== index) showGroup(index)
  const card = cardOf(path)
  setOpen(card, true)
  card.scrollIntoView({ block: 'start' })
  // The finding only exists in the page once the diff is loaded then rendered, chunk by chunk
  const find = () => card.querySelector(selector)
  for (let tries = 0; tries < 300 && card.isConnected && !find(); tries++) await new Promise(requestAnimationFrame)
  const el = find()
  if (!el) return
  el.scrollIntoView({ block: 'center' })
  // Diffs above load as they reach the screen and push the finding down: realign once the page is stable
  for (let tries = 0, last = NaN; tries < 20 && el.isConnected; tries++) {
    await new Promise((done) => setTimeout(done, 100))
    const top = el.getBoundingClientRect().top
    if (top === last) break
    last = top
    el.scrollIntoView({ block: 'center' })
  }
  el.classList.remove('flash')
  void el.offsetWidth
  el.classList.add('flash')
}

function renderGroups() {
  renderReviewing()
  renderFab()
  updateFinish()
  $('#groups').innerHTML = `<button type="button" class="g" data-g="home" ${S.view === 'home' ? 'aria-current="true"' : ''}><span class="gt">${t('nav.home')}</span></button><ol>${S.data.groups
    .map((group, index) => {
      const done = group.files.filter((file) => viewed(file.path)).length
      const current = index === S.group && S.view === 'review'
      const count = done === group.files.length ? `<span class="gc done">${I.check}<span class="sr">${t('viewed')}</span></span>` : `<span class="gc">${done}/${group.files.length}</span>`
      const files = group.files
        .map((file) => `<li><a href="#${fid(file.path)}" title="${esc(file.path)}" class="${viewed(file.path) ? 'seen' : ''}">${viewed(file.path) ? I.check : ''}<span>${esc(split2(file.path)[1])}</span></a></li>`)
        .join('')
      return `<li><button type="button" class="g" data-g="${index}" ${current ? 'aria-current="true"' : ''}>${badge(index)}<span class="gt">${esc(group.title)}</span>${count}</button>${current ? `<ul>${files}</ul>` : ''}</li>`
    })
    .join('')}</ol>`
}

function updateFinish() {
  const status = S.data.state.draft.status
  const button = $('#finish')
  button.textContent = status === 'ready' ? t('finish.view') : status === 'pending' ? t('finish.pending') : t('finish.start')
  button.classList.toggle('primary', S.view !== 'draft' && (status !== 'none' || S.data.files.every((file) => viewed(file.path))))
  button.toggleAttribute('aria-current', S.view === 'draft')
}

function setSession(status) {
  S.session = status
  $('#session').dataset.status = status
  $('#session span').textContent = t(`session.${status}`)
}

// ---------- Group and files ----------

function countsFor(file) {
  const state = S.data.state
  return (
    S.data.threads.filter((thread) => thread.path === file && !thread.isResolved).length +
    S.data.findings.filter((item) => item.path === file && !state.findings[item.id]).length +
    openItems().filter((item) => item.anchor.path === file).length
  )
}

function cardHtml(file, shut) {
  const [dir, name] = split2(file.path)
  const badge = { added: t('file.added'), deleted: t('file.deleted'), renamed: t('file.renamed') }[file.status]
  return `<section class="file${shut ? ' shut' : ''}" id="${fid(file.path)}" data-path="${esc(file.path)}">
    <header class="fh">
      <button class="tw" type="button" data-act="toggle" aria-expanded="${!shut}" aria-label="${t('file.expand', { path: esc(file.path) })}">${I.chevron}</button>
      <h3 class="path"><span class="dir">${esc(dir)}</span>${esc(name)}</h3>
      ${badge ? `<span class="badge" ${file.oldPath ? `title="${t('file.before', { path: esc(file.oldPath) })}"` : ''}>${badge}</span>` : ''}
      <span class="counts"></span>
      <span class="stat"><b class="a">+${file.add}</b><b class="d">−${file.del}</b></span>
      <button class="btn icon" type="button" data-act="comment-file" aria-label="${t('file.comment')}" title="${t('file.comment')}">${I.comment}</button>
      <label class="vw"><input type="checkbox" data-act="viewed" ${viewed(file.path) ? 'checked' : ''} /> ${t('file.viewed')}</label>
    </header>
    ${file.note ? `<p class="note">${inline(file.note)}</p>` : ''}
    <div class="fb"><div class="inl fa"></div><div class="diff"></div></div>
  </section>`
}

const lazy = new IntersectionObserver(
  (entries) => entries.forEach((entry) => entry.isIntersecting && !entry.target.classList.contains('shut') && loadDiff(entry.target)),
  { rootMargin: '900px 0px' },
)

// Browser history: each view (home, group, draft) is a step, so Back and Forward work
history.scrollRestoration = 'manual'
let restoring = false
function remember(state) {
  const now = history.state
  if (!now || now.view !== state.view || now.group !== state.group) main.focus({ preventScroll: true })
  if (restoring) return
  if (!now) return history.replaceState(state, '')
  if (now.view === state.view && now.group === state.group) return
  history.replaceState({ ...now, y: scrollY }, '') // where we were, to come back to it
  history.pushState(state, '')
}
addEventListener('popstate', ({ state }) => {
  if (!state || !S.data) return
  restoring = true
  if (state.view === 'review') showGroup(Math.min(state.group, S.data.groups.length - 1))
  else if (state.view === 'draft') finish()
  else showHome()
  restoring = false
  scrollTo(0, state.y ?? 0)
})

function showGroup(index) {
  remember({ view: 'review', group: index })
  S.view = 'review'
  S.group = index
  const group = S.data.groups[index]
  const total = S.data.groups.length
  const next = S.data.groups[index + 1]
  lazy.disconnect()
  main.innerHTML = `
    <div class="bar-top">
      <div class="pager">
        <button class="btn icon" type="button" data-act="prev" aria-label="${t('group.prev')}" ${index ? '' : 'disabled'}>${I.left}</button>
        <span>${t('group.position', { index: index + 1, total })}</span>
        <button class="btn icon" type="button" data-act="next" aria-label="${t('group.next')}" ${next ? '' : 'disabled'}>${I.right}</button>
      </div>
      <div class="seg" role="group" aria-label="${t('diff.view')}">
        <button type="button" data-act="unified" aria-pressed="${!S.split}">${t('diff.unified')}</button>
        <button type="button" data-act="split" aria-pressed="${S.split}">${t('diff.split')}</button>
      </div>
    </div>
    <header class="gh">
      <h2>${badge(index)} ${esc(group.title)}</h2>
      <div class="prose">${md(group.intro)}</div>
    </header>
    ${group.useCase ? `<section class="part usecase"><h3>${t('usecase')}</h3>${useCaseHtml(group.useCase)}${diagramsHtml(group)}</section>` : ''}
    ${checksHtml(group)}
    <section class="part">
      <div class="part-head"><h3>${plural('files', group.files.length)}</h3><div class="gh-actions">
        <button class="btn" type="button" data-act="general">${I.comment} ${t('group.general')}</button>
        <button class="btn" type="button" data-act="all">${I.check} <span></span></button>
        <button class="btn" type="button" data-act="fold">${I.expand} <span></span></button>
      </div></div>
      <div class="inl general"></div>
    </section>
    ${group.files.map((ref) => cardHtml(S.files.get(ref.path), viewed(ref.path) || group.collapsed)).join('')}
    <footer class="gf">${
      next
        ? `<button class="btn primary" type="button" data-act="next-viewed">${t('group.nextViewed', { title: esc(next.title) })} ${I.right}</button>`
        : `<button class="btn primary" type="button" data-act="finish-viewed">${t('group.finishViewed')} ${I.right}</button>`
    }</footer>`
  $$('.file', main).forEach((card) => {
    updateCounts(card)
    lazy.observe(card)
  })
  mountGeneral()
  watchDiagrams(main)
  updateAllLabel()
  updateFoldLabel()
  renderGroups()
  scrollTo(0, 0)
}

function markGroupViewed() {
  const rest = S.data.groups[S.group].files.map((file) => file.path).filter((file) => !viewed(file))
  if (rest.length) setViewed(rest, true)
}

// A use case: the situation, then what happened before and what happens after, side by side
const useCaseHtml = (useCase) =>
  `<div class="body">${md(useCase.situation)}</div><dl class="ba"><div class="was"><dt>${t('usecase.before')}</dt><dd>${md(useCase.before)}</dd></div><div class="now"><dt>${t('usecase.after')}</dt><dd>${md(useCase.after)}</dd></div></dl>`

// Behaviour checks: one line per claim of the use case, the ones that do not hold can become a remark
const checkPill = (check) => `<span class="pill ${esc(check.verdict)}">${t(`check.${check.verdict}`)}</span>`
// What needs a look comes first and open; what is proven folds to its claim, the proof one click away
const CHECK_ORDER = ['contradicted', 'unproven', 'proven']
const checkHtml = (check, at) =>
  `<li class="check"><details ${check.verdict === 'proven' ? '' : 'open'}><summary>${checkPill(check)}<span>${inline(check.claim)}</span></summary><div class="body proof">${md(check.proof)}</div>${check.refs?.length ? `<details class="refs"><summary>${plural('check.refs', check.refs.length)}</summary><ul>${check.refs.map((ref) => `<li>${esc(ref)}</li>`).join('')}</ul></details>` : ''}<p class="acts"><button class="link" type="button" data-act="check-discuss" data-at="${at}">${t('check.discuss')}</button>${check.verdict === 'proven' ? '' : `<button class="link" type="button" data-act="check-remark" data-at="${at}">${t('check.toRemark')}</button>`}</p></details><div class="inl" data-check="${at}"></div></li>`
const checksHtml = (group) =>
  group.checks?.length
    ? `<section class="part checks"><h3>${t('checks.title')}</h3><ul class="rows">${group.checks
        .map((check, at) => [check, at])
        .sort(([one], [two]) => CHECK_ORDER.indexOf(one.verdict) - CHECK_ORDER.indexOf(two.verdict))
        .map(([check, at]) => checkHtml(check, at))
        .join('')}</ul></section>`
    : ''

// Each group has its colour and number, the same in the sidebar, the group header and the matrix
const tint = (index) => {
  const hue = Math.round(195 + (index * 140) / Math.max(S.data.groups.length - 1, 1))
  return `--c: light-dark(oklch(0.52 0.14 ${hue}), oklch(0.76 0.12 ${hue}))`
}
const badge = (index) => `<b class="num" style="${tint(index)}">${index + 1}</b>`

// Groups × repo zones: what each change goes through, and how far the reading is
function matrixHtml() {
  const { files, groups } = S.data
  const zones = (S.zones = fileZones(files.map((file) => file.path)))
  const names = [...new Set(files.map((file) => zones.get(file.path)))].sort((one, two) => one.startsWith('(') - two.startsWith('(') || one.localeCompare(two))
  const rows = groups
    .map((group, index) => {
      const done = group.files.filter((file) => viewed(file.path)).length
      const cells = names
        .map((name) => {
          const inside = group.files.map((ref) => S.files.get(ref.path)).filter((file) => zones.get(file.path) === name)
          const dots = inside
            .map((file) => {
              const side = Math.round(Math.max(8, Math.min(22, Math.sqrt(file.add + file.del) * 1.6)))
              const label = `${file.path}, +${file.add} −${file.del}${viewed(file.path) ? `, ${t('viewed')}` : ''}`
              return `<i class="dot ${viewed(file.path) ? 'seen' : ''}" title="${esc(label)}" style="width:${side}px;height:${side}px"></i>`
            })
            .join('')
          // The cell first opens large; that is where you go to a file from
          return inside.length
            ? `<td class="hit"><button type="button" class="cell" data-act="cell" data-g="${index}" data-zone="${esc(name)}" aria-label="${esc(t('matrix.cell', { group: group.title, zone: name, files: plural('files', inside.length) }))}"><span class="dots">${dots}</span></button></td>`
            : '<td></td>'
        })
        .join('')
      return `<tr style="${tint(index)}"><th scope="row"><button type="button" data-act="open-group" data-g="${index}">${badge(index)}<span>${esc(group.title)}</span><span class="gc">${done === group.files.length ? I.check : `${done}/${group.files.length}`}</span></button></th>${cells}</tr>`
    })
    .join('')
  return `<div class="mx"><table class="matrix"><thead><tr><th></th>${names.map((name) => `<th scope="col">${esc(name).replace('/', '/<wbr>')}</th>`).join('')}</tr></thead><tbody>${rows}</tbody>
    <tfoot><tr><td>${t('matrix.total')}</td>${names.map((name) => `<td>${files.filter((file) => zones.get(file.path) === name).length}</td>`).join('')}</tr></tfoot></table></div>`
}

function showHome() {
  remember({ view: 'home' })
  S.view = 'home'
  lazy.disconnect()
  const { pr, files, groups, review, reviewOptions: options } = S.data
  const sum = (key) => files.reduce((total, file) => total + file[key], 0)
  const firstOpen = Math.max(groups.findIndex((group) => group.files.some((file) => !viewed(file.path))), 0)
  const good = review.findings.filter((item) => item.verdict === 'justified')
  const bad = review.findings.filter((item) => item.verdict !== 'justified')
  // One row per setting: label on the left, choice on the right, hint below
  const pick = (name, legend, options, hint = '') => {
    const stored = localStorage.getItem(`prr:${name}`)
    const chosen = [stored, review[name]].find((value) => value in options) ?? Object.keys(options)[0]
    return `<div class="opt"><span class="lbl" id="lbl-${name}">${legend}</span><div><div class="seg" role="radiogroup" aria-labelledby="lbl-${name}">${Object.entries(options)
      .map(([value, text]) => `<label><input type="radio" name="${name}" value="${esc(value)}" ${chosen === value ? 'checked' : ''} /><span>${esc(text)}</span></label>`)
      .join('')}</div>${hint ? `<p class="hint">${hint}</p>` : ''}</div></div>`
  }
  const launch = (label) => `<form class="launch">
    ${review.error ? `<p class="prose err" role="alert">${t('launch.error', { error: esc(review.error) })}</p>` : ''}
    ${pick('command', t('launch.command'), Object.fromEntries(options.commands.map((item) => [item.id, item.id])), options.commands.filter((item) => item.hint).map((item) => `<code>${esc(item.id)}</code>: ${esc(item.hint)}`).join(' · '))}
    ${pick('model', t('launch.model'), Object.fromEntries(options.models.map((name) => [name, name])))}
    ${pick('effort', t('launch.effort'), Object.fromEntries(options.efforts.map((level) => [level, level])), t('launch.effortHint'))}
    <div class="gh-actions"><button class="btn tonal" type="button" data-act="code-review">${label}</button><button class="link" type="button" data-act="edit-config">${t('launch.edit')}</button></div></form>`
  const field = (label, name, value, hint) => `<label class="fld"><span>${label}</span><input type="text" name="${name}" value="${esc(value)}" />${hint ? `<small class="hint">${hint}</small>` : ''}</label>`
  const commandRow = (item) => `<li><input type="text" name="id" value="${esc(item.id)}" placeholder="${t('config.commandNameHint')}" aria-label="${t('config.commandName')}" /><input type="text" name="hint" value="${esc(item.hint)}" placeholder="${t('config.commandGoalHint')}" aria-label="${t('config.commandGoal')}" /><button class="btn" type="button" data-act="del-command">${t('config.remove')}</button></li>`
  S.commandRow = commandRow
  const configHtml = `<form class="config">
    <p class="prose">${options.source ? t('config.intro') : t('config.introFirst')}</p>
    <fieldset><legend>${t('config.commands')}</legend><ul class="cmds">${options.commands.map(commandRow).join('')}</ul>
      <button class="btn" type="button" data-act="add-command">${t('config.add')}</button></fieldset>
    ${field(t('config.models'), 'models', options.models.join(', '), t('config.modelsHint'))}
    ${field(t('config.efforts'), 'efforts', options.efforts.join(', '), t('config.effortsHint'))}
    <fieldset><legend>${t('config.where')}</legend><div class="seg" role="radiogroup">
      <label><input type="radio" name="target" value="personal" ${options.source === 'repo' ? '' : 'checked'} /><span>${t('config.personal')}</span></label>
      <label><input type="radio" name="target" value="repo" ${options.source === 'repo' ? 'checked' : ''} /><span>${t('config.repo')}</span></label></div>
      <p class="hint">${t('config.paths', { personal: esc(options.paths.personal), repo: esc(options.paths.repo) })}</p></fieldset>
    <div class="row"><p class="err" role="alert"></p>${options.source ? `<button class="btn" type="button" data-act="cancel-config">${t('cancel')}</button>` : ''}<button class="btn primary" type="button" data-act="save-config">${t('save')}</button></div>
  </form>`
  const used = review.model ? ` ${t('review.used', { command: review.command, model: review.model, effort: review.effort })}` : ''
  const place = (item) => `${esc(item.path)}${item.line ? ` · L${esc(item.line)}` : ''}`
  const rowsHtml = `<ul class="rows">${good.map((item) => `<li><div><p class="where">${place(item)} ${statePill(item.id)}</p><div class="body">${md(item.body)}</div></div><button class="btn" type="button" data-act="goto-finding" data-id="${esc(item.id)}">${t('view')} ${I.right}</button></li>`).join('')}</ul>`
  const reviewHtml =
    review.status !== 'pending' && (!options.source || S.editConfig)
      ? configHtml
      : review.status === 'pending'
      ? `<p class="prose">${t('review.pending', { used: esc(used) })}${good.length ? ` ${plural('review.pendingKept', good.length)}` : ''}</p>
         ${rowsHtml}
         ${S.session === 'away' || S.session === 'down' ? `<p class="prose err">${t('session.silent')}</p>` : '<i class="sk block"></i>'}`
      : review.status === 'done'
        ? `<p class="prose">${good.length ? plural('review.done', good.length) : t('review.doneNone')}${bad.length ? `, ${plural('review.rejected', bad.length)}` : ''}.${good.some((item) => !S.data.state.findings[item.id]) ? ` ${t('review.decide')}` : ''}</p>
           ${review.model ? `<p class="hint by-run">${t('review.runWith', { command: esc(review.command), model: esc(review.model), effort: esc(review.effort) })}</p>` : ''}
           ${rowsHtml}
           ${bad.length ? `<details class="card"><summary><span class="tag">${plural('review.rejectedTitle', bad.length)}</span></summary>${bad.map((item) => `<div class="msg"><p class="where">${place(item)}</p><div class="body">${md(item.body)}</div><div class="uc"><p class="by"><b>${t('review.whyNot')}</b></p><div class="body">${md(item.proof)}</div></div></div>`).join('')}</details>` : ''}
           <details class="again"><summary>${t('review.again')}</summary>${launch(t('review.rerun'))}</details>`
        : `<p class="prose">${t('review.intro')}</p>
           ${launch(t('review.run'))}`
  const left = files.filter((file) => !viewed(file.path)).length
  const doubts = groups.flatMap((group, index) => (group.checks ?? []).filter((check) => check.verdict !== 'proven').map((check) => [index, check]))
  main.innerHTML = `<section class="home">
    <div class="home-head">
      <div><h2>${esc(pr.title)}</h2>
        <p class="facts"><span>${plural('files', files.length)}</span><span>${plural('groups', groups.length)}</span><span><b class="a">+${sum('add')}</b> <b class="d">−${sum('del')}</b></span><span>${esc(pr.author)}</span><span>${left ? t('home.left', { count: left }) : t('home.allViewed')}</span></p>
        <div class="summary body">${md(S.data.summary ?? '')}</div></div>
      <button class="btn primary" type="button" data-act="open-group" data-g="${firstOpen}">${Object.keys(S.data.state.viewed).length ? t('home.resume') : t('home.start')} ${I.right}</button>
    </div>
    ${doubts.length ? `<h3>${t('home.checks')}</h3><ul class="rows">${doubts.map(([index, check]) => `<li><div><p class="where">${badge(index)} ${esc(groups[index].title)} ${checkPill(check)}</p><div class="body">${md(check.claim)}</div></div><button class="btn" type="button" data-act="open-group" data-g="${index}">${t('view')} ${I.right}</button></li>`).join('')}</ul>` : ''}
    <h3>${t('review.title')}</h3>
    ${reviewHtml}
    <h3>${t('home.path')}</h3>
    ${matrixHtml()}
    <p class="key"><span><i class="dot"></i>${t('legend.todo')}</span><span><i class="dot seen"></i>${t('viewed')}</span><span>${t('legend.hint')}</span></p>
  </section>`
  renderGroups()
  scrollTo(0, 0)
}

function updateAllLabel() {
  const label = $('[data-act="all"] span', main)
  if (label) label.textContent = S.data.groups[S.group].files.every((file) => viewed(file.path)) ? t('group.unviewAll') : t('group.viewAll')
}

const anyOpen = () => $$('.file:not(.shut)', main).length > 0
function updateFoldLabel() {
  const label = $('[data-act="fold"] span', main)
  if (label) label.textContent = anyOpen() ? t('fold.collapse') : t('fold.expand')
}

// Collapses all if a file is open, otherwise expands all. Diffs only load when nearing the screen.
function foldAll() {
  const open = !anyOpen()
  for (const card of $$('.file', main)) {
    card.classList.toggle('shut', !open)
    $('.tw', card).setAttribute('aria-expanded', open)
    lazy.unobserve(card)
    lazy.observe(card)
  }
  updateFoldLabel()
}

function updateCounts(card) {
  const count = countsFor(card.dataset.path)
  $('.counts', card).innerHTML = count ? `${I.comment}<span>${count}</span><span class="sr">${plural('file.counts', count)}</span>` : ''
}

function setOpen(card, open) {
  card.classList.toggle('shut', !open)
  $('.tw', card).setAttribute('aria-expanded', open)
  if (open) loadDiff(card)
  updateFoldLabel()
}

function setViewed(files, on) {
  for (const file of files) {
    if (on) S.data.state.viewed[file] = 1
    else delete S.data.state.viewed[file]
    const card = cardOf(file)
    if (!card) continue
    $('[data-act="viewed"]', card).checked = on
    setOpen(card, !on && !S.data.groups[S.group].collapsed)
    if (on && card.getBoundingClientRect().top < 0) card.scrollIntoView({ block: 'start' })
  }
  save('/api/viewed', { paths: files, viewed: on })
  updateProgress()
  updateAllLabel()
}

// ---------- Diff ----------

const LANGS = { go: 'go', templ: 'go', ts: 'typescript', tsx: 'typescript', mts: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', json: 'json', yml: 'yaml', yaml: 'yaml', sql: 'sql', md: 'markdown', css: 'css', scss: 'scss', html: 'xml', xml: 'xml', svg: 'xml', sh: 'bash', bash: 'bash', zsh: 'bash', py: 'python', rb: 'ruby', rs: 'rust', java: 'java', kt: 'kotlin', swift: 'swift', toml: 'ini', ini: 'ini', php: 'php', c: 'c', h: 'c', cpp: 'cpp', cs: 'csharp', lua: 'lua', graphql: 'graphql' }
const langOf = (file) => {
  const lang = LANGS[file.slice(file.lastIndexOf('.') + 1).toLowerCase()]
  return lang && window.hljs?.getLanguage(lang) ? lang : null
}
// shortcut: line-by-line highlighting, a multi-line comment or string loses its colour; move to one state per hunk if it gets in the way
const paint = (text, lang) => {
  if (!lang || text.length > 500) return esc(text)
  try {
    return hljs.highlight(text, { language: lang, ignoreIllegals: true }).value
  } catch {
    return esc(text)
  }
}

function gapHtml(gap) {
  const size = gap.to ? gap.to - gap.from + 1 : 0
  const inner = !gap.to
    ? `<button type="button" data-act="gap-down">${I.down} ${t('gap.rest')}</button>`
    : size <= 60
      ? `<button type="button" data-act="gap-all">${I.expand} ${plural('gap.all', size)}</button>`
      : `<button type="button" data-act="gap-down">${I.down} ${t('gap.step')}</button><span>${t('gap.hidden', { count: size })}</span><button type="button" data-act="gap-up">${I.up} ${t('gap.step')}</button>`
  return `<div class="gap" data-gid="${gap.id}">${inner}</div>`
}

function rowHtml(row, lang) {
  const num = (side, value, on) => (value == null ? '<i class="n"></i>' : `<i class="n${on ? ' on' : ''}" data-v="${value}"${on ? ` data-s="${side}" data-l="${value}" role="button" tabindex="-1" aria-label="${t('line.comment', { line: value })}"` : ''}></i>`)
  if (row.t === 'gap') return gapHtml(row)
  if (row.t === 'h') return `<div class="hh">${esc(row.s)}</div>`
  if (row.t === '2') {
    const half = (cell, side) => {
      if (!cell) return '<i class="n"></i><code class="emp"></code>'
      const cls = cell.t === '+' ? 'add' : cell.t === '-' ? 'del' : ''
      return `${num(side, side === 'LEFT' ? cell.o : cell.n, cell.t !== 'x')}<code class="${cls}">${paint(cell.s, lang)}</code>`
    }
    return `<div class="r2${row.l?.t === 'x' ? ' x' : ''}">${half(row.l, 'LEFT')}${half(row.r, 'RIGHT')}</div>`
  }
  const cls = { '+': ' add', '-': ' del', x: ' x' }[row.t] ?? ''
  const live = row.t !== 'x'
  return `<div class="r${cls}">${num('LEFT', row.o, live && row.t === '-')}${num('RIGHT', row.n, live && row.t !== '-')}<code>${paint(row.s, lang)}</code></div>`
}

async function loadDiff(card, force) {
  if (card.dataset.loaded && !force) return
  card.dataset.loaded = '1'
  const file = S.files.get(card.dataset.path)
  const box = $('.diff', card)
  const say = (html) => {
    box.innerHTML = `<p class="empty">${html}</p>`
    placeInline(card)
  }
  if (file.binary) return say(t('diff.binary'))
  if (file.add + file.del > BIG && !force) return say(`${t('diff.large', { count: file.add + file.del })} <button class="btn" type="button" data-act="force">${t('diff.show')}</button>`)
  box.innerHTML = '<i class="sk rows"></i>'
  try {
    card.rows = parseRows(await api(`/api/diff?path=${encodeURIComponent(file.path)}`), file.status)
  } catch (err) {
    return say(`${t('diff.error', { error: esc(err.message) })} <button class="btn" type="button" data-act="force">${t('retry')}</button>`)
  }
  if (!card.rows.length) return say(file.status === 'renamed' ? t('diff.renamed') : t('diff.empty'))
  renderRows(card)
}

function renderRows(card) {
  const box = $('.diff', card)
  const lang = langOf(card.dataset.path)
  const list = S.split ? pairRows(card.rows) : card.rows
  const token = (card.token = {})
  let index = 0
  box.innerHTML = ''
  const step = () => {
    if (card.token !== token || !card.isConnected) return
    let html = ''
    for (const end = Math.min(index + CHUNK, list.length); index < end; index++) html += rowHtml(list[index], lang)
    box.insertAdjacentHTML('beforeend', html)
    if (index < list.length) requestAnimationFrame(step)
    else {
      $('.n.on', box)?.setAttribute('tabindex', 0) // one tab stop per diff, arrows move from there
      placeInline(card)
    }
  }
  step()
}

async function expandGap(button, card, act) {
  const el = button.closest('.gap')
  const rows = card.rows
  const at = rows.findIndex((row) => row.id === +el.dataset.gid)
  const gap = rows[at]
  const [start, end] = act === 'gap-all' ? [gap.from, gap.to] : act === 'gap-up' ? [Math.max(gap.from, gap.to - 29), gap.to] : [gap.from, gap.to ? Math.min(gap.to, gap.from + 29) : gap.from + 29]
  let res
  try {
    res = await api(`/api/context?path=${encodeURIComponent(card.dataset.path)}&start=${start}&end=${end}`)
  } catch (err) {
    return toast(t('error.lines', { error: err.message }))
  }
  const added = res.lines.map((text, offset) => ({ t: 'x', n: res.start + offset, o: res.start + offset + gap.d, s: text }))
  const lang = langOf(card.dataset.path)
  const html = (S.split ? pairRows(added) : added).map((row) => rowHtml(row, lang)).join('')
  if (act === 'gap-up') {
    const header = rows[at + 1]?.t === 'h'
    gap.to = start - 1
    ;(header ? el.nextElementSibling : el).insertAdjacentHTML('afterend', html)
    rows.splice(at + (header ? 2 : 1), 0, ...added)
  } else {
    gap.from = res.start + res.lines.length
    el.insertAdjacentHTML('beforebegin', html)
    rows.splice(at, 0, ...added)
  }
  if (gap.to ? gap.from > gap.to : gap.from > res.total) {
    rows.splice(rows.indexOf(gap), 1)
    el.remove()
  } else el.outerHTML = gapHtml(gap)
}

// ---------- Discussion: GitHub threads, findings, remarks, questions ----------

const where = (anchor) =>
  anchor.type === 'line' ? (anchor.startLine ? `L${anchor.startLine}–${anchor.line}` : `L${anchor.line}`) : anchor.type === 'file' ? t('anchor.file') : anchor.type === 'thread' ? t('anchor.thread') : ''

function threadCard(thread) {
  const comments = thread.comments.nodes
  const state = thread.isResolved ? t('thread.resolved') : thread.isOutdated ? t('thread.outdated') : ''
  return h(`<article class="card thread" data-thread="${esc(thread.id)}"><details ${thread.isResolved ? '' : 'open'}>
    <summary><span class="tag">${t('thread.title')}</span>${state ? `<span class="state">${state}</span>` : ''}<span class="who">${plural('thread.messages', comments.length)}</span></summary>
    ${comments.map((comment) => `<div class="msg"><p class="by"><b>${esc(comment.author?.login ?? t('thread.deleted'))}</b> <time>${new Date(comment.createdAt).toLocaleDateString(lang, { day: 'numeric', month: 'short' })}</time></p><div class="body">${md(comment.body)}</div></div>`).join('')}
    <div class="acts"><button class="btn" type="button" data-act="reply">${t('thread.reply')}</button></div>
  </details></article>`)
}

// Animated sequence diagram: actors in columns, steps played one after the other.
function diagramHtml(diagram) {
  const actors = diagram.actors ?? []
  const steps = diagram.steps ?? []
  const col = 172
  const row = 38
  const x = (actor) => col * (Math.max(actors.indexOf(actor), 0) + 0.5)
  const height = 44 + steps.length * row
  const spoken = steps.map((step) => (step.to && step.to !== step.from ? t('diagram.step', { from: step.from, to: step.to, label: step.label }) : t('diagram.self', { from: step.from, label: step.label }))).join('. ')
  const body = steps
    .map((step, index) => {
      const y = 62 + index * row
      const cls = step.fail ? ' fail' : step.ok ? ' ok' : ''
      const from = x(step.from)
      if (!step.to || step.to === step.from) return `<g class="st${cls}" style="--i:${index}"><circle cx="${from}" cy="${y}" r="4"/><text x="${from}" y="${y - 12}">${esc(step.label)}</text></g>`
      const to = x(step.to)
      const dir = to > from ? 1 : -1
      return `<g class="st${cls}" style="--i:${index}"><line pathLength="1" x1="${from}" y1="${y}" x2="${to - dir * 7}" y2="${y}"/><path class="hd" d="M${to} ${y}l${-dir * 9} -4.5v9z"/><text x="${(from + to) / 2}" y="${y - 8}">${esc(step.label)}</text></g>`
    })
    .join('')
  return `<figure class="dg"><figcaption><span>${esc(diagram.title ?? t('diagram.title'))}</span><button class="link" type="button" data-act="replay">${t('diagram.replay')}</button></figcaption>
    <svg viewBox="0 0 ${col * actors.length} ${height}" style="max-width:${col * actors.length}px" role="img" aria-label="${esc(spoken)}">
      ${actors.map((actor) => `<line class="life" x1="${x(actor)}" y1="30" x2="${x(actor)}" y2="${height - 6}"/><text class="actor" x="${x(actor)}" y="18">${esc(actor)}</text>`).join('')}
      ${body}</svg></figure>`
}
const diagramsHtml = (owner) => (owner.diagrams?.length ? `<div class="dgs">${owner.diagrams.map(diagramHtml).join('')}</div>` : '')
const playOnSight = new IntersectionObserver((entries) => entries.forEach((entry) => entry.isIntersecting && (entry.target.classList.add('play'), playOnSight.unobserve(entry.target))), { threshold: 0.4 })
const watchDiagrams = (root) => $$('.dg:not(.play)', root).forEach((el) => playOnSight.observe(el))

// Reading aid: never sent to GitHub.
// Question about a card (finding, explanation): anchored where the card is shown, with its text as context
function askAbout(el, item, excerpt) {
  const box = el.closest('.inl')
  const anchor = box.matches('.fa') ? { type: 'file', path: item.path } : { type: 'line', path: item.path, side: item.side, line: item.line }
  openComposer(box, anchor, { kind: 'question', excerpt })
  $('textarea', box).focus()
}

const explainCard = (item) =>
  h(`<article class="card explain" data-explain="${S.data.explains.indexOf(item)}"><header><span class="tag">${t('explain.title')}</span><span class="where">L${esc(item.line)}</span></header>
    <div class="body">${md(item.body)}</div>
    ${item.useCase ? `<div class="uc"><p class="by"><b>${t('usecase')}</b></p><div class="body">${md(item.useCase)}</div>${diagramsHtml(item)}</div>` : ''}
    <div class="acts"><button class="btn" type="button" data-act="ask-explain">${t('ask')}</button></div></article>`)

function findingCard(finding) {
  const decision = S.data.state.findings[finding.id]
  if (decision === 'published') return null
  if (decision === 'dismiss')
    return h(`<article class="card finding off" data-finding="${esc(finding.id)}"><p>${t('finding.off')} <button class="link" type="button" data-act="finding" data-d="">${t('finding.restore')}</button></p></article>`)
  const acts = decision === 'keep'
    ? `<button class="btn" type="button" data-act="finding" data-d="">${t('finding.unkeep')}</button>`
    : `<button class="btn tonal" type="button" data-act="finding" data-d="keep">${t('finding.keep')}</button><button class="btn" type="button" data-act="finding" data-d="dismiss">${t('finding.dismiss')}</button>`
  return h(`<article class="card finding" data-finding="${esc(finding.id)}">
    <header><span class="tag">${t('review.title')}</span><span class="where">L${esc(finding.line)}</span>${decision === 'keep' ? statePill(finding.id) : ''}</header>
    <div class="body">${md(finding.body)}</div>
    ${finding.proof ? `<div class="uc"><p class="by"><b>${t('finding.proof')}</b></p><div class="body">${md(finding.proof)}</div></div>` : ''}
    <div class="acts">${acts}<button class="btn" type="button" data-act="ask-finding">${t('ask')}</button></div></article>`)
}

function itemCard(item) {
  const question = item.kind === 'question'
  const said = (text) => (text != null ? `<div class="answer"><p class="by"><b>Claude</b></p><div class="body">${md(text)}</div></div>` : `<div class="answer wait" role="status"><i class="sk"></i><span>${S.session === 'listening' || S.session === 'busy' ? t('answer.reading') : t('answer.waiting')}</span></div>`)
  const turns = item.turns ?? []
  const waiting = item.answer == null || turns.some((turn) => turn.a == null)
  // The discussion goes on as long as you like: each answer reopens an input
  const answer = !question
    ? ''
    : `${said(item.answer)}${turns.map((turn) => `<div class="answer"><p class="by"><b class="me">${t('you')}</b></p><div class="body plain">${esc(turn.q)}</div></div>${said(turn.a)}`).join('')}${
        waiting
          ? ''
          : `<form class="follow"><textarea name="text" rows="1" placeholder="${t('follow.placeholder')}" aria-label="${t('follow.label')}"></textarea><div class="acts"><button class="btn tonal" type="submit">${t('send')}</button><button class="btn" type="button" data-act="to-remark" ${item.remarkPending ? 'disabled' : ''}>${t(item.remarkPending ? 'follow.remarkPending' : 'follow.toRemark')}</button></div></form>`
      }`
  const folded = foldedIds().has(item.id)
  const replies = question ? 1 + turns.length * 2 : 0
  return h(`<article class="card item ${folded ? 'folded' : ''}" data-item="${esc(item.id)}">
    <header><button class="fold" type="button" data-act="fold-item" aria-expanded="${!folded}" aria-label="${t('item.fold')}">${I.chevron}</button><span class="tag">${question ? t('item.question') : t('item.remark')}</span><span class="where">${where(item.anchor)}</span>${replies ? `<span class="where count">${plural('item.messages', replies)}</span>` : ''}<span class="sp"></span>
      ${question ? '' : `<button class="link" type="button" data-act="edit">${t('edit')}</button>`}<button class="link" type="button" data-act="delete">${t('delete')}</button></header>
    <div class="body plain">${esc(item.text)}</div>${answer}</article>`)
}

// The discussion container under a line; with no visible line, the file area.
function slot(card, at) {
  const gutter = at && card.querySelector(`i[data-s="${CSS.escape(String(at.side))}"][data-l="${CSS.escape(String(at.line))}"]`)
  if (!gutter) return $('.fa', card)
  const row = gutter.parentElement
  if (row.nextElementSibling?.classList.contains('inl')) return row.nextElementSibling
  row.after(h('<div class="inl"></div>'))
  return row.nextElementSibling
}
const put = (box, node) => node && box.insertBefore(node, $(':scope > .composer', box))

function placeInline(card) {
  const file = card.dataset.path
  $$('.inl > .card', card).forEach((el) => el.remove())
  for (const thread of S.data.threads.filter((item) => item.path === file))
    put(slot(card, thread.subjectType === 'FILE' || thread.line == null ? null : { side: thread.diffSide, line: thread.line }), threadCard(thread))
  for (const item of (S.data.explains ?? []).filter((entry) => entry.path === file)) put(slot(card, item), explainCard(item))
  for (const finding of S.data.findings.filter((item) => item.path === file)) put(slot(card, finding), findingCard(finding))
  for (const item of openItems().filter((entry) => entry.anchor.path === file)) {
    const { type, threadId, side, line } = item.anchor
    const box = type === 'thread' ? (card.querySelector(`[data-thread="${CSS.escape(threadId)}"]`)?.parentElement ?? $('.fa', card)) : slot(card, type === 'line' ? { side, line } : null)
    put(box, itemCard(item))
  }
  $$('.inl:not(.fa):empty', card).forEach((el) => el.remove())
  watchDiagrams(card)
  updateCounts(card)
}

function mountGeneral() {
  const box = $('.inl.general', main)
  if (!box) return
  const ids = new Set(S.data.groups.map((group) => group.id))
  const here = S.data.groups[S.group].id
  $$(':scope > .card', box).forEach((el) => el.remove())
  $$('.checks .inl > .card', main).forEach((el) => el.remove())
  for (const item of openItems().filter((entry) => entry.anchor.type === 'general'))
    if (ids.has(item.anchor.group) ? item.anchor.group === here : S.group === 0) {
      const under = item.anchor.group === here && $(`.checks .inl[data-check="${item.anchor.check}"]`, main)
      if (under) under.previousElementSibling.open = true
      put(under || box, itemCard(item))
    }
}

function refresh(anchor) {
  if (anchor.type === 'general') return mountGeneral()
  const card = cardOf(anchor.path)
  if (card) placeInline(card)
}

function openComposer(box, anchor, { kind = 'remark', text, editId, excerpt = '', at } = {}) {
  $(':scope > .composer', box)?.remove()
  const key = `prr:${S.data.pr.url}:${JSON.stringify(anchor)}`
  const form = h(`<form class="composer">
    ${editId ? '' : `<div class="seg" role="radiogroup" aria-label="${t('composer.kind')}">
      <label><input type="radio" name="kind" value="remark" ${kind === 'remark' ? 'checked' : ''} /><span>${t('item.remark')}</span></label>
      <label><input type="radio" name="kind" value="question" ${kind === 'question' ? 'checked' : ''} /><span>${t('item.question')}</span></label></div>`}
    <textarea name="text" rows="3" aria-label="${t('composer.text')}"></textarea>
    <div class="row"><p class="hint"></p><button class="btn" type="button" data-cancel>${t('cancel')}</button><button class="btn tonal" type="submit"></button></div>
  </form>`)
  const area = form.elements.text
  const chosen = () => form.elements.kind?.value ?? 'remark'
  const sync = () => {
    const question = chosen() === 'question'
    area.placeholder = question ? t('composer.questionPlaceholder') : t('composer.remarkPlaceholder')
    $('.hint', form).textContent = `${where(anchor) ? `${where(anchor)} · ` : ''}${question ? t('composer.questionHint') : t('composer.remarkHint')}`
    $('[type="submit"]', form).textContent = editId ? t('save') : question ? t('send') : t('composer.add')
  }
  const close = () => {
    localStorage.removeItem(key)
    form.remove()
    $$('.sel', main).forEach((el) => el.classList.remove('sel'))
    if (at) at.hidden = false
    if (!box.children.length && !box.matches('.fa, .general, [data-check]')) box.remove()
  }
  area.value = text ?? localStorage.getItem(key) ?? ''
  form.addEventListener('input', () => {
    localStorage.setItem(key, area.value)
    sync()
  })
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) form.requestSubmit()
    if (event.key === 'Escape') close()
  })
  $('[data-cancel]', form).addEventListener('click', close)
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const value = area.value.trim()
    if (!value) return area.focus()
    if (editId) {
      S.data.state.items.find((item) => item.id === editId).text = value
      save('/api/items', { id: editId, text: value })
    } else {
      const item = { id: crypto.randomUUID().slice(0, 8), kind: chosen(), anchor, text: value, excerpt }
      S.data.state.items.push(item)
      save('/api/items', item)
    }
    close()
    refresh(anchor)
  })
  // Editing replaces the card with the field, a new entry goes at the end
  if (at) {
    at.hidden = true
    at.after(form)
  } else box.append(form)
  sync()
  area.focus()
}

// ---------- Line selection ----------

let drag = null
const rowSide = (row, gutter) => (row.classList.contains('r2') ? gutter.dataset.s : row.classList.contains('del') ? 'LEFT' : 'RIGHT')

// Commentable lines between the two ends, without crossing a hunk or expanded context (GitHub rejects it).
function rangeRows({ start, end }) {
  const [first, last] = start.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_PRECEDING ? [end, start] : [start, end]
  const rows = []
  for (let el = first; el; el = el.nextElementSibling) {
    if (el.matches('.inl')) continue
    if (!el.matches('.r, .r2') || el.matches('.x')) break
    rows.push(el)
    if (el === last) break
  }
  return rows.includes(start) ? rows : [start]
}

function paintRange() {
  $$('.sel', main).forEach((el) => el.classList.remove('sel'))
  rangeRows(drag).forEach((row) => row.classList.add('sel'))
}

function commentRange(range) {
  const points = rangeRows(range)
    .map((row) => {
      const gutter = row.classList.contains('r2') ? $(`i[data-s="${range.side}"]`, row) : $('i.on', row)
      const code = gutter?.nextElementSibling?.matches('code') ? gutter.nextElementSibling : $('code', row)
      const sign = row.classList.contains('add') || code.classList.contains('add') ? '+' : row.classList.contains('del') || code.classList.contains('del') ? '-' : ' '
      return gutter && { row, side: gutter.dataset.s, line: +gutter.dataset.l, text: sign + code.textContent }
    })
    .filter(Boolean)
  if (!points.length) return
  const first = points[0]
  const last = points.at(-1)
  const card = last.row.closest('.file')
  const anchor = { type: 'line', path: card.dataset.path, line: last.line, side: last.side }
  if (first !== last) Object.assign(anchor, { startLine: first.line, startSide: first.side })
  openComposer(slot(card, last), anchor, { excerpt: points.map((point) => point.text).join('\n') })
}

main.addEventListener('pointerdown', (event) => {
  const gutter = event.target.closest('.diff i.n')
  if (!gutter || event.button) return
  const row = gutter.parentElement
  const side = rowSide(row, gutter)
  if (row.matches('.x') || !side) return
  event.preventDefault()
  drag = { start: row, end: row, side }
  paintRange()
})
main.addEventListener('pointerover', (event) => {
  const row = drag && event.target.closest('.r, .r2')
  if (!row || row.parentElement !== drag.start.parentElement) return
  drag.end = row
  paintRange()
})
addEventListener('pointerup', () => {
  if (!drag) return
  const range = drag
  drag = null
  commentRange(range)
})
// Keyboard: arrows move along the line numbers, Shift extends the range, Enter comments
let keyRange = null
main.addEventListener('keydown', (event) => {
  const gutter = event.target.closest?.('.diff i.n.on')
  if (!gutter) return
  const row = gutter.parentElement
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
  if (step) {
    event.preventDefault()
    const all = $$(`i.n.on[data-s="${gutter.dataset.s}"]`, gutter.closest('.diff'))
    const next = all[all.indexOf(gutter) + step]
    if (!next) return
    keyRange = event.shiftKey ? { start: keyRange?.start ?? row, end: next.parentElement, side: rowSide(row, gutter) } : null
    $$('.sel', main).forEach((el) => el.classList.remove('sel'))
    if (keyRange) rangeRows(keyRange).forEach((el) => el.classList.add('sel'))
    next.focus()
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    commentRange(keyRange ?? { start: row, end: row, side: rowSide(row, gutter) })
    keyRange = null
  }
})

// ---------- Actions ----------

const itemOf = (el) => S.data.state.items.find((item) => item.id === el.closest('[data-item]').dataset.item)
const acts = {
  prev: () => S.group > 0 && showGroup(S.group - 1),
  next: () => S.group < S.data.groups.length - 1 && showGroup(S.group + 1),
  // The bottom button means "I have read this group"; the top arrow and the n key mark nothing.
  'next-viewed': () => {
    markGroupViewed()
    acts.next()
  },
  'finish-viewed': () => {
    markGroupViewed()
    finish()
  },
  unified: () => setSplit(false),
  split: () => setSplit(true),
  finish: () => finish(),
  'open-group': (el) => showGroup(+el.dataset.g),
  'goto-finding': (el) => gotoFinding(el.dataset.id),
  cell: (el) => {
    const index = +el.dataset.g
    const group = S.data.groups[index]
    const inside = group.files.map((ref) => S.files.get(ref.path)).filter((file) => S.zones.get(file.path) === el.dataset.zone)
    const pop = $('#cell-pop')
    pop.style.cssText = tint(index)
    pop.innerHTML = `<p class="head">${badge(index)}<span>${esc(group.title)}</span></p><p class="zone">${esc(el.dataset.zone)} · ${plural('files', inside.length)}</p><ul>${inside
      .map((file) => {
        const side = Math.round(Math.max(10, Math.min(26, Math.sqrt(file.add + file.del) * 1.9)))
        const [dir, name] = split2(file.path)
        return `<li><button type="button" data-path="${esc(file.path)}"><span class="sq"><i class="dot ${viewed(file.path) ? 'seen' : ''}" style="width:${side}px;height:${side}px"></i></span><span class="nm"><b>${esc(name)}</b><small>${esc(dir)}</small></span><span class="ct"><b class="a">+${file.add}</b> <b class="d">−${file.del}</b>${viewed(file.path) ? `<small>${t('viewed')}</small>` : ''}</span></button></li>`
      })
      .join('')}</ul>`
    pop.showPopover()
    // Placed under the cell, brought back into the window if it overflows
    const at = el.getBoundingClientRect()
    pop.style.left = `${Math.max(8, Math.min(at.left, innerWidth - pop.offsetWidth - 8))}px`
    pop.style.top = `${at.bottom + 6 + pop.offsetHeight > innerHeight ? Math.max(8, at.top - pop.offsetHeight - 6) : at.bottom + 6}px`
    $('button', pop).focus()
  },
  'goto-file': (el) => {
    showGroup(S.files.get(el.dataset.path).group)
    const card = cardOf(el.dataset.path)
    setOpen(card, true)
    card.scrollIntoView({ block: 'start' })
  },
  'goto-item': (el) => gotoCard(el.dataset.path, `[data-item="${CSS.escape(el.dataset.id)}"]`),
  // The question anchors where the finding is shown, and carries its text so the session knows what it is about
  'ask-finding': (el) => {
    const finding = S.data.findings.find((item) => item.id === el.closest('[data-finding]').dataset.finding)
    askAbout(el, finding, t('excerpt.finding', { place: `${finding.path}${finding.line ? `:${finding.line}` : ''}`, body: finding.body, proof: finding.proof ?? '' }))
  },
  'ask-explain': (el) => {
    const item = S.data.explains[+el.closest('[data-explain]').dataset.explain]
    askAbout(el, item, t('excerpt.explain', { place: `${item.path}${item.line ? `:${item.line}` : ''}`, body: item.body, useCase: item.useCase ?? '' }))
  },
  'edit-config': () => {
    S.editConfig = true
    showHome()
  },
  'cancel-config': () => {
    S.editConfig = false
    showHome()
  },
  'add-command': (el) => {
    const row = h(S.commandRow({ id: '', hint: '' }))
    el.previousElementSibling.append(row)
    $('input', row).focus()
  },
  'del-command': (el) => el.closest('li').remove(),
  'save-config': async (el) => {
    const form = el.closest('form')
    const csv = (name) => form.elements[name].value.split(',')
    const commands = $$('.cmds li', form).map((row) => ({ id: $('[name="id"]', row).value, hint: $('[name="hint"]', row).value }))
    try {
      S.data.reviewOptions = await api('/api/config', { target: form.elements.target.value, commands, models: csv('models'), efforts: csv('efforts') })
    } catch (err) {
      return ($('.err', form).textContent = err.message)
    }
    S.editConfig = false
    showHome()
  },
  'code-review': async (el) => {
    const form = el.closest('form')
    const choice = { command: form.elements.command.value, model: form.elements.model.value, effort: form.elements.effort.value }
    if (!choice.command || !choice.model || !choice.effort) return toast(t('launch.missing'))
    localStorage.setItem('prr:command', choice.command)
    localStorage.setItem('prr:model', choice.model)
    localStorage.setItem('prr:effort', choice.effort)
    try {
      S.data.review = await api('/api/code-review', choice)
      renderReviewing()
      renderFab()
    } catch (err) {
      return toast(t('error.send', { error: err.message }))
    }
    showHome()
  },
  fold: foldAll,
  all: () => {
    const files = S.data.groups[S.group].files.map((file) => file.path)
    setViewed(files, !files.every(viewed))
  },
  general: () => openComposer($('.inl.general', main), { type: 'general', group: S.data.groups[S.group].id }),
  // Tell Claude what it could not know: it verifies it in the code and revises the check
  'check-discuss': (el) => {
    const group = S.data.groups[S.group]
    const check = group.checks[+el.dataset.at]
    const box = $('.inl', el.closest('li'))
    // one discussion per check: the button goes back to it when it exists
    if ($('.card textarea', box)) return $('.card textarea', box).focus()
    openComposer(box, { type: 'general', group: group.id, check: +el.dataset.at }, { kind: 'question', excerpt: `${check.claim}\n\n${check.proof}\n\n${(check.refs ?? []).join('\n')}` })
    $('.composer textarea', box).focus()
  },
  'check-remark': (el) => {
    const check = S.data.groups[S.group].checks[+el.dataset.at]
    openComposer($('.inl.general', main), { type: 'general', group: S.data.groups[S.group].id }, { text: `${check.claim}\n\n${check.proof}` })
  },
  toggle: (el, card) => setOpen(card, card.classList.contains('shut')),
  force: (el, card) => loadDiff(card, true),
  'comment-file': (el, card) => {
    setOpen(card, true)
    openComposer($('.fa', card), { type: 'file', path: card.dataset.path })
  },
  'gap-all': expandGap,
  'gap-up': expandGap,
  'gap-down': expandGap,
  reply: (el, card) => {
    const thread = el.closest('[data-thread]')
    openComposer(thread.parentElement, { type: 'thread', path: card.dataset.path, threadId: thread.dataset.thread })
  },
  finding: (el, card) => {
    const id = el.closest('[data-finding]').dataset.finding
    if (el.dataset.d) S.data.state.findings[id] = el.dataset.d
    else delete S.data.state.findings[id]
    save('/api/finding', { id, decision: el.dataset.d || null })
    placeInline(card)
    renderFab()
  },
  edit: (el) => {
    const item = itemOf(el)
    openComposer(el.closest('.inl'), item.anchor, { text: item.text, editId: item.id, at: el.closest('.card') })
  },
  delete: (el) => {
    const item = itemOf(el)
    const at = S.data.state.items.indexOf(item)
    S.data.state.items.splice(at, 1)
    refresh(item.anchor)
    toast(t('item.deleted'), {
      action: t('undo'),
      run: () => {
        S.data.state.items.splice(at, 0, item)
        refresh(item.anchor)
      },
      gone: () => fetch('/api/items', { method: 'POST', keepalive: true, headers: { 'x-page-key': KEY, 'content-type': 'application/json' }, body: JSON.stringify({ id: item.id, deleted: true }) }).catch(() => {}),
    })
  },
  'fold-item': (el) => {
    const card = el.closest('.item')
    const ids = foldedIds()
    const folded = card.classList.toggle('folded')
    ids[folded ? 'add' : 'delete'](card.dataset.item)
    localStorage.setItem(foldedKey(), JSON.stringify([...ids]))
    el.setAttribute('aria-expanded', !folded)
  },
  'to-remark': (el) => {
    const item = itemOf(el)
    item.remarkPending = true // page-only: a reload offers the button again if the session never answered
    save('/api/items', { id: item.id, toRemark: true })
    refresh(item.anchor)
  },
  back: () => showGroup(S.group),
  replay: (el) => {
    const figure = el.closest('.dg')
    figure.classList.remove('play')
    void figure.offsetWidth // restarts the animation
    figure.classList.add('play')
  },
  regen: (el) => {
    if (!S.draftEdited || el.dataset.armed) return finish(true)
    el.dataset.armed = '1'
    el.textContent = t('draft.regenConfirm')
    setTimeout(() => el.isConnected && (delete el.dataset.armed, (el.textContent = t('draft.regen'))), 5000)
  },
  publish: (el) => publish(el),
}

main.addEventListener('click', (event) => {
  const el = event.target.closest('[data-act]')
  if (el && acts[el.dataset.act]) acts[el.dataset.act](el, el.closest('.file'), el.dataset.act)
})
main.addEventListener('submit', async (event) => {
  const form = event.target.closest('form.follow')
  if (!form) return
  event.preventDefault()
  const text = form.elements.text.value.trim()
  if (!text) return form.elements.text.focus()
  const item = S.data.state.items.find((entry) => entry.id === form.closest('[data-item]').dataset.item)
  try {
    await api('/api/items', { id: item.id, followup: text })
  } catch (err) {
    return toast(t('error.send', { error: err.message }))
  }
  ;(item.turns ??= []).push({ q: text })
  refresh(item.anchor)
})
main.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && event.target.closest('form.follow')) event.target.form.requestSubmit()
})
main.addEventListener('change', (event) => {
  if (event.target.dataset.act === 'viewed') setViewed([event.target.closest('.file').dataset.path], event.target.checked)
})
$('#groups').addEventListener('click', (event) => {
  const button = event.target.closest('.g')
  if (button) button.dataset.g === 'home' ? showHome() : showGroup(+button.dataset.g)
})
$('#finish').addEventListener('click', () => finish())
$('#cell-pop').addEventListener('click', (event) => {
  const button = event.target.closest('[data-path]')
  if (!button) return
  $('#cell-pop').hidePopover()
  acts['goto-file'](button)
})

// Narrow layout: the sidebar is a sticky bar on top, file headers stick right under it
new ResizeObserver(() => document.documentElement.style.setProperty('--top', `${getComputedStyle($('#side')).borderBottomWidth === '0px' ? 0 : $('#side').offsetHeight}px`)).observe($('#side'))

// Sidebar width: by mouse, by keyboard (arrows), remembered; double-click to reset
{
  const handle = $('#resize')
  const setSide = (px) => {
    if (px == null) {
      localStorage.removeItem('prr:side')
      return document.documentElement.style.removeProperty('--side')
    }
    const width = Math.round(Math.max(224, Math.min(px, 640, innerWidth * 0.6)))
    document.documentElement.style.setProperty('--side', `${width}px`)
    localStorage.setItem('prr:side', width)
  }
  if (localStorage.getItem('prr:side')) setSide(+localStorage.getItem('prr:side'))
  handle.addEventListener('pointerdown', (event) => {
    handle.setPointerCapture(event.pointerId)
    handle.classList.add('on')
    event.preventDefault()
  })
  handle.addEventListener('pointermove', (event) => handle.hasPointerCapture(event.pointerId) && setSide(event.clientX))
  handle.addEventListener('pointerup', () => handle.classList.remove('on'))
  handle.addEventListener('dblclick', () => setSide(null))
  handle.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: -16, ArrowRight: 16 }[event.key]
    if (step) setSide($('#side').offsetWidth + step)
  })
}
$('#fab-list').addEventListener('click', (event) => {
  const button = event.target.closest('[data-id]')
  if (!button) return
  gotoFinding(button.dataset.id)
})

function setSplit(on) {
  S.split = on
  localStorage.prrSplit = on ? '1' : '0'
  $('[data-act="unified"]', main)?.setAttribute('aria-pressed', !on)
  $('[data-act="split"]', main)?.setAttribute('aria-pressed', on)
  $$('.file', main).forEach((card) => card.rows && renderRows(card))
}

const currentCard = () => $$('.file', main).find((card) => card.getBoundingClientRect().bottom > 56)
addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey || event.target.closest?.('textarea, input, [popover]')) return
  if (event.key === '?') return $('#help').togglePopover()
  if (S.view !== 'review') return
  const cards = $$('.file', main)
  const card = currentCard()
  const at = cards.indexOf(card)
  const go = (target) => target?.scrollIntoView({ block: 'start' })
  const keys = {
    j: () => go(cards[at + 1]),
    k: () => go(card && card.getBoundingClientRect().top < -4 ? card : cards[at - 1]),
    v: () => card && setViewed([card.dataset.path], !viewed(card.dataset.path)),
    c: () => card && acts['comment-file'](null, card),
    n: acts.next,
    p: acts.prev,
    s: () => setSplit(!S.split),
    e: foldAll,
  }
  if (keys[event.key]) {
    event.preventDefault()
    keys[event.key]()
  }
})

// ---------- Draft and publishing ----------

// Free-form instructions for writing the draft, kept from one screen to the next
const instructionsKey = () => `prr:instructions:${S.data.pr.url}`
const instructionsHtml = () => `<label class="fld instr"><span>${t('draft.instructions')}</span>
  <textarea name="instructions" rows="2" placeholder="${t('draft.instructionsHint')}">${esc(localStorage.getItem(instructionsKey()) ?? '')}</textarea></label>`

// What will go to GitHub: the user's remarks and the findings they kept
function recapHtml() {
  const remarks = openItems().filter((item) => item.kind === 'remark')
  const kept = S.data.findings.filter((item) => S.data.state.findings[item.id] === 'keep')
  const open = S.data.findings.filter((item) => !S.data.state.findings[item.id])
  const undecided = open.length
  const row = (place, text, button) => `<li><div><p class="where">${place}</p><div class="body">${md(text)}</div></div>${button}</li>`
  const list = (title, rows, empty) => `<h3>${title}</h3>${rows.length ? `<ul class="rows">${rows.join('')}</ul>` : `<p class="prose muted">${empty}</p>`}`
  return `${list(
    t('recap.remarks', { count: remarks.length }),
    remarks.map((item) =>
      row(
        item.anchor.type === 'general' ? t('recap.general') : `${esc(item.anchor.path)}${where(item.anchor) ? ` · ${where(item.anchor)}` : ''}`,
        item.text,
        item.anchor.path ? `<button class="btn" type="button" data-act="goto-item" data-path="${esc(item.anchor.path)}" data-id="${esc(item.id)}">${t('view')} ${I.right}</button>` : '',
      ),
    ),
    t('recap.noRemarks'),
  )}
  ${list(
    t('recap.findings', { count: kept.length }),
    kept.map((item) => row(`${esc(item.path)}${item.line ? ` · L${esc(item.line)}` : ''}`, item.body, `<button class="btn" type="button" data-act="goto-finding" data-id="${esc(item.id)}">${t('view')} ${I.right}</button>`)),
    t('recap.noFindings'),
  )}
  ${undecided ? `<p class="prose err">${plural('recap.undecided', undecided)} <button class="link" type="button" data-act="goto-finding" data-id="${esc(open[0].id)}">${t('recap.decide')}</button></p>` : ''}`
}

async function finish(again) {
  const draft = S.data.state.draft
  // Before sending anything to the session, show what is kept
  if (draft.status === 'none' && !again) {
    remember({ view: 'draft' })
    S.view = 'draft'
    renderGroups()
    const left = S.data.files.filter((file) => !viewed(file.path)).length
    scrollTo(0, 0)
    return (main.innerHTML = `<section class="draft"><div class="bar-top"><button class="btn" type="button" data-act="back">${I.left} ${t('draft.back')}</button></div>
      <h2>${t('draft.recapTitle')}</h2>
      <p class="prose">${t('draft.recapIntro')}${left ? ` ${plural('draft.left', left)}` : ''}</p>
      ${recapHtml()}
      ${instructionsHtml()}
      <div class="gh-actions"><button class="btn primary" type="button" data-act="regen">${t('draft.write')} ${I.right}</button></div></section>`)
  }
  if (draft.status === 'none' || again) {
    try {
      const instructions = $('[name="instructions"]', main)?.value ?? localStorage.getItem(instructionsKey()) ?? ''
      localStorage.setItem(instructionsKey(), instructions)
      S.data.state.draft = await api('/api/finish', { instructions })
    } catch (err) {
      return toast(t('error.send', { error: err.message }))
    }
  }
  showDraft()
}

function showDraft(publishedUrl) {
  remember({ view: 'draft' })
  S.view = 'draft'
  renderGroups()
  updateFinish()
  const draft = S.data.state.draft
  const left = S.data.files.filter((file) => !viewed(file.path)).length
  const back = `<div class="bar-top"><button class="btn" type="button" data-act="back">${I.left} ${t('draft.back')}</button></div>`
  scrollTo(0, 0)
  if (publishedUrl)
    return (main.innerHTML = `<section class="draft">${back}<h2>${t('draft.published')}</h2>
      <div class="done-panel"><p>${t('draft.live')} <a href="${esc(publishedUrl)}" target="_blank" rel="noreferrer">${esc(publishedUrl)}</a></p></div></section>`)
  if (draft.status !== 'ready')
    return (main.innerHTML = `<section class="draft">${back}<h2>${t('draft.writing')}</h2>
      <p class="prose">${t('draft.writingIntro')}${left ? ` ${plural('draft.left', left)}` : ''}</p>
      ${S.session === 'away' || S.session === 'down' ? `<p class="prose err">${t('session.silentDraft')}</p>` : '<i class="sk block"></i><i class="sk block"></i>'}
      ${recapHtml()}</section>`)
  const verdicts = { COMMENT: t('verdict.COMMENT'), APPROVE: t('verdict.APPROVE'), REQUEST_CHANGES: t('verdict.REQUEST_CHANGES') }
  const label = (anchor) => (anchor.type === 'general' ? t('recap.generalDraft') : `${anchor.path}${where(anchor) ? ` · ${where(anchor)}` : ''}`)
  main.innerHTML = `<form class="draft">${back}
    <h2>${t('draft.title')}</h2>
    <p class="prose">${t('draft.intro', { viewer: esc(S.data.viewer) })}</p>
    <fieldset><legend>${t('draft.verdict')}</legend><div class="seg" role="radiogroup">${Object.entries(verdicts)
      .map(([value, text]) => `<label><input type="radio" name="verdict" value="${value}" ${draft.verdict === value ? 'checked' : ''} /><span>${text}</span></label>`)
      .join('')}</div>${draft.suggested ? `<p class="hint">${t('draft.suggested', { verdict: verdicts[draft.suggested.verdict] })} ${esc(draft.suggested.reason)}</p>` : ''}</fieldset>
    <label class="fld"><span>${t('draft.body')}</span><textarea name="body" rows="4">${esc(draft.body)}</textarea></label>
    <h3>${draft.items.length ? plural('draft.comments', draft.items.length) : t('draft.noComments')}</h3>
    ${draft.items
      .map(
        (item) => `<article class="card d-item" data-id="${esc(item.id)}">
        <header><span class="where">${esc(label(item.anchor))}</span><span class="sp"></span><label><input type="checkbox" class="keep" ${item.drop ? '' : 'checked'} /> ${t('draft.include')}</label></header>
        ${item.excerpt ? `<pre class="excerpt">${esc(item.excerpt)}</pre>` : ''}
        <textarea rows="3" aria-label="${t('draft.comment')}">${esc(item.body)}</textarea>
        <p class="orig">${t('draft.original', { text: esc(item.original) })}</p></article>`,
      )
      .join('')}
    <p class="sending" role="status"></p>
    <div class="row"><p class="err" role="alert"></p><span class="hint saved" role="status"></span><button class="btn primary" type="button" data-act="publish">${t('draft.publish')}</button></div>
    <details class="again"><summary>${t('draft.rewrite')}</summary>${instructionsHtml()}
      <div class="gh-actions"><button class="btn" type="button" data-act="regen">${t('draft.regen')}</button></div></details>
  </form>`
  S.draftEdited = false
  const form = $('.draft', main)
  // What Publish sends, kept in step with the form
  const sum = () => {
    const kept = $$('.d-item .keep:checked', form).length
    $('.sending', form).innerHTML = [`<b>${verdicts[form.elements.verdict.value] ?? verdicts.COMMENT}</b>`, plural('draft.comments', kept), t('draft.as', { viewer: esc(S.data.viewer), pr: `${esc(S.data.repo)} #${S.data.pr.number}` }), left ? `<span class="warn">${plural('draft.left', left)}</span>` : ''].filter(Boolean).join(' · ')
  }
  sum()
  let timer
  form.addEventListener('submit', (event) => event.preventDefault())
  form.addEventListener('input', (event) => {
    sum()
    if (event.target.name === 'instructions') return
    S.draftEdited = true
    $('.saved', form).textContent = ''
    clearTimeout(timer)
    timer = setTimeout(() => saveDraft().then(() => form.isConnected && ($('.saved', form).textContent = t('draft.saved')), (err) => toast(t('error.save', { error: err.message }), { error: true })), 400)
  })
}

function saveDraft() {
  const form = $('form.draft', main)
  if (!form) return
  const draft = S.data.state.draft
  draft.verdict = form.elements.verdict.value
  draft.body = form.elements.body.value
  for (const el of $$('.d-item', form)) Object.assign(draft.items.find((item) => item.id === el.dataset.id), { body: $('textarea', el).value, drop: !$('.keep', el).checked })
  return api('/api/draft', draft)
}

async function publish(button) {
  const error = $('.err', main)
  error.textContent = ''
  button.disabled = true
  button.textContent = t('draft.publishing')
  try {
    await saveDraft()
    const { url } = await api('/api/publish', {})
    const sent = new Set(S.data.state.draft.items.map((item) => item.id))
    S.data.state.items.forEach((item) => sent.has(item.id) && (item.published = true))
    for (const id of sent) if (id in S.data.state.findings) S.data.state.findings[id] = 'published'
    S.data.state.draft = { status: 'none' }
    renderFab()
    showDraft(url)
    // The review is sent and the server stops: close the tab, or replace it with the published review if the browser refuses
    window.close()
    if (/^https:\/\//.test(url)) setTimeout(() => location.replace(url), 400)
  } catch (err) {
    error.textContent = t('draft.refused', { error: err.message })
    button.disabled = false
    button.textContent = t('draft.publish')
  }
}

// ---------- Startup and server events ----------

function listen() {
  const source = new EventSource(`/api/events?key=${KEY}`)
  let lost = false
  source.addEventListener('session', (event) => setSession(JSON.parse(event.data)))
  source.addEventListener('answer', (event) => {
    const { id, answer, turns } = JSON.parse(event.data)
    const item = S.data.state.items.find((entry) => entry.id === id)
    if (!item) return
    Object.assign(item, { answer, turns })
    refresh(item.anchor)
  })
  source.addEventListener('check', (event) => {
    const { group, at, check } = JSON.parse(event.data)
    const index = S.data.groups.findIndex((entry) => entry.id === group)
    if (index < 0) return
    S.data.groups[index].checks[at] = check
    toast(t('check.revised', { verdict: t(`check.${check.verdict}`) }))
    if (S.view === 'home') return showHome()
    if (S.view === 'review' && S.group === index) {
      // only the verdict and the proof change: the discussion under the check stays as it is
      const old = $(`.checks .inl[data-check="${at}"]`, main)?.previousElementSibling
      const fresh = $('details', h(checkHtml(check, at)))
      fresh.open = true
      old?.replaceWith(fresh)
    }
  })
  source.addEventListener('remark', (event) => {
    const { from, item } = JSON.parse(event.data)
    const asked = S.data.state.items.find((entry) => entry.id === from)
    if (asked) asked.remarkPending = false
    S.data.state.items.push(item)
    refresh(item.anchor)
  })
  source.addEventListener('review', (event) => {
    S.data.review = JSON.parse(event.data)
    S.data.findings = S.data.review.findings.filter((item) => item.verdict === 'justified')
    renderReviewing()
    renderFab()
    if (S.view === 'home') return showHome()
    if (S.view === 'review') $$('.file', main).forEach((card) => (card.dataset.loaded ? placeInline(card) : updateCounts(card)))
    toast(plural('toast.reviewDone', S.data.findings.length))
  })
  source.addEventListener('draft', (event) => {
    S.data.state.draft = JSON.parse(event.data)
    updateFinish()
    if (S.view === 'draft') showDraft()
    else toast(t('toast.draftReady'))
  })
  source.onerror = () => {
    lost = true
    setSession('down')
  }
  source.onopen = () => {
    if (!lost) return
    // Server restarted: plan and diff may have changed. Text being typed is not lost, it is in localStorage.
    if ($$('.composer textarea', main).some((area) => area.value.trim())) toast(t('toast.restarted'))
    else location.reload()
  }
}

// Static text of index.html: data-i18n fills the text, data-i18n-attr="attr:key,attr:key" fills attributes
function localize() {
  document.documentElement.lang = lang
  $$('[data-i18n]').forEach((el) => (el.textContent = t(el.dataset.i18n)))
  for (const el of $$('[data-i18n-attr]'))
    for (const pair of el.dataset.i18nAttr.split(',')) el.setAttribute(pair.split(':')[0], t(pair.split(':')[1]))
}

async function init() {
  localize()
  $('#help-btn').innerHTML = I.keys
  if (!/Mac|iPhone|iPad/.test(navigator.platform)) $$('#help kbd').forEach((key) => key.textContent === '⌘' && (key.textContent = 'Ctrl'))
  try {
    S.data = await api('/api/review')
  } catch (err) {
    document.body.classList.add('dead')
    $('#pr-title').textContent = t('init.unavailable')
    return (main.innerHTML = `<p class="prose err" role="alert">${t('init.unreachable', { error: esc(err.message) })}</p>`)
  }
  const { pr, repo, files, groups } = S.data
  // The group the server creates for generated files is the only plan text that is not data
  for (const group of groups) if (group.id === 'generated') Object.assign(group, { title: t('group.generated.title'), intro: t('group.generated.intro') })
  files.forEach((file, index) => S.files.set(file.path, Object.assign(file, { index })))
  groups.forEach((group, index) => group.files.forEach((ref) => Object.assign(S.files.get(ref.path), { note: ref.note, group: index })))
  $('#pr-link').textContent = `${repo} #${pr.number}`
  $('#pr-link').href = pr.url
  $('#pr-title').textContent = pr.title
  $('#pr-meta').textContent = t('pr.meta', { author: pr.author, head: pr.head, base: pr.base })
  setSession(S.data.session)
  $('#reviewing').addEventListener('click', showHome)
  updateFinish()
  const firstOpen = groups.findIndex((group) => group.files.some((file) => !viewed(file.path)))
  // A review already started resumes where it was; otherwise home.
  if (Object.keys(S.data.state.viewed).length) showGroup(Math.max(firstOpen, 0))
  else showHome()
  updateProgress()
  listen()
}

init()
