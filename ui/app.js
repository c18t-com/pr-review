import { parseRows, pairRows, fileZones } from './diff.js'

const $ = (sel, el = document) => el.querySelector(sel)
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)]
const h = (html) => {
  const tpl = document.createElement('template')
  tpl.innerHTML = html.trim()
  return tpl.content.firstElementChild
}
const esc = (text) => String(text ?? '').replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char])
const plural = (count, word) => `${count} ${word}${count > 1 ? 's' : ''}`
const inline = (text) =>
  esc(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>')
// Markdown minimal : blocs de code, code en ligne, gras, paragraphes. Le reste s'affiche tel quel.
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

const BIG = 1500 // lignes modifiées au-delà desquelles un diff ne se charge qu'à la demande
const CHUNK = 300 // lignes de diff posées par image
const main = $('#main')
const S = { data: null, files: new Map(), group: 0, view: 'review', split: localStorage.prrSplit === '1', session: 'away' }

// La clé arrive dans le fragment du lien donné par la session ; sans elle, le serveur refuse toute requête
const KEY = location.hash.slice(1) || localStorage.getItem('prr:key') || ''
if (location.hash) {
  localStorage.setItem('prr:key', KEY)
  history.replaceState(null, '', location.pathname)
}
async function api(route, body) {
  const res = await fetch(route, { method: body ? 'POST' : 'GET', headers: { 'x-page-key': KEY, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) })
  const data = (res.headers.get('content-type') ?? '').includes('json') ? await res.json() : await res.text()
  if (!res.ok) throw new Error(data.error ?? res.statusText)
  return data
}
const save = (route, body) => api(route, body).catch((err) => toast(`Enregistrement impossible : ${err.message}`))

let toastTimer
function toast(text) {
  const el = $('#toast') ?? document.body.appendChild(h('<div id="toast" role="status"></div>'))
  el.textContent = text
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (el.textContent = ''), 5000)
}

const viewed = (file) => file in S.data.state.viewed
const fid = (file) => `f-${S.files.get(file).index}`
const cardOf = (file) => document.getElementById(fid(file))
const split2 = (file) => {
  const cut = file.lastIndexOf('/') + 1
  return [file.slice(0, cut), file.slice(cut)]
}
const openItems = () => S.data.state.items.filter((item) => !item.published)

// ---------- Barre latérale ----------

function updateProgress() {
  const total = S.data.files.length
  const done = S.data.files.filter((file) => viewed(file.path)).length
  const pct = total ? Math.round((done / total) * 100) : 100
  const left = total - done
  $('#pct').textContent = `${pct} %`
  $('#left').textContent = left ? `${plural(left, 'fichier')} ${left > 1 ? 'restants' : 'restant'} sur ${total}` : 'Tout est relu'
  $('#bar').style.transform = `scaleX(${pct / 100})`
  $('.bar').setAttribute('aria-valuenow', pct)
  document.title = `${pct} % · #${S.data.pr.number} ${S.data.pr.title}`
  renderGroups()
}

// Visible dans la barre latérale quelle que soit la vue, tant que la review de code tourne.
function renderReviewing() {
  const { review } = S.data
  $('#reviewing').hidden = review.status !== 'pending'
  $('#reviewing span').textContent = `Review de code en cours · ${review.command ?? ''}`
}

// Les constats restent à portée sur toutes les vues : un bouton flottant ouvre la liste, un clic y mène.
const statePill = (id) => {
  const decision = S.data.state.findings[id]
  return `<span class="pill ${decision ?? 'todo'}">${{ keep: 'Gardé pour la review', dismiss: 'Écarté' }[decision] ?? 'À trancher'}</span>`
}

// Un constat est « vu » dès qu'on agit dessus (garder, écarter, question) ou qu'il reste 3 s à l'écran. Gardé dans le navigateur, par PR.
const seenKey = () => `prr:seen:${S.data.pr.url}`
const seenIds = () => new Set(JSON.parse(localStorage.getItem(seenKey()) ?? '[]'))
function markSeen(id) {
  localStorage.setItem(seenKey(), JSON.stringify([...seenIds().add(id)]))
  renderFab()
}

// Trois secondes d'affilée à l'écran, sans défilement, onglet visible : le constat a été lu
const dwell = new Map()
const startDwell = (target) => {
  const id = target.dataset.finding
  clearTimeout(dwell.get(id)?.timer)
  dwell.set(id, { target, timer: setTimeout(() => (dwell.delete(id), target.isConnected && !document.hidden && markSeen(id)), 3000) })
}
const seenWatch = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      const id = target.dataset.finding
      clearTimeout(dwell.get(id)?.timer)
      dwell.delete(id)
      if (isIntersecting && !seenIds().has(id)) startDwell(target)
    }
  },
  { threshold: 0.6 },
)
// Tant que la page défile, on passe sur le constat sans le lire : le compte repart de zéro
addEventListener('scroll', () => dwell.forEach(({ target }) => startDwell(target)), { passive: true })

function renderFab() {
  const list = S.data.findings.filter((item) => S.data.state.findings[item.id] !== 'published')
  const seen = seenIds()
  const done = list.filter((item) => seen.has(item.id)).length
  $('#fab').hidden = !list.length
  if (!list.length) $('#fab-list').hidePopover()
  $('#fab-btn').textContent = `Constats · ${done} vu${done > 1 ? 's' : ''} sur ${list.length}`
  const top = $('#fab-list').scrollTop
  $('#fab-list').innerHTML = `<p class="head">${done} vu${done > 1 ? 's' : ''} sur ${list.length}</p><ul>${list
    .map((item) => {
      return `<li><button type="button" data-id="${esc(item.id)}" class="${seen.has(item.id) ? 'seen' : ''}" ${item.id === S.lastFinding ? 'aria-current="true"' : ''}><span class="where">${seen.has(item.id) ? `${I.check}<span class="sr">vu</span> ` : ''}${esc(split2(item.path)[1])}${item.line ? ` · L${esc(item.line)}` : ''}</span><span class="what">${esc(item.body)}</span>${statePill(item.id)}</button></li>`
    })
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

// Ouvre le groupe et le fichier, puis amène à l'écran la carte (constat ou remarque) désignée
async function gotoCard(path, selector) {
  const index = S.files.get(path).group
  if (S.view !== 'review' || S.group !== index) showGroup(index)
  const card = cardOf(path)
  setOpen(card, true)
  card.scrollIntoView({ block: 'start' })
  // Le constat n'existe dans la page qu'une fois le diff chargé puis rendu, tranche par tranche
  const find = () => card.querySelector(selector)
  for (let tries = 0; tries < 300 && card.isConnected && !find(); tries++) await new Promise(requestAnimationFrame)
  const el = find()
  if (!el) return
  el.scrollIntoView({ block: 'center' })
  // Les diffs situés au-dessus se chargent en arrivant à l'écran et repoussent le constat : on recale une fois la page stable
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
  $('#groups').innerHTML = `<button type="button" class="g" data-g="home" ${S.view === 'home' ? 'aria-current="true"' : ''}><span class="gt">Accueil</span></button><ol>${S.data.groups
    .map((group, index) => {
      const done = group.files.filter((file) => viewed(file.path)).length
      const current = index === S.group && S.view === 'review'
      const count = done === group.files.length ? `<span class="gc done">${I.check}<span class="sr">relu</span></span>` : `<span class="gc">${done}/${group.files.length}</span>`
      const files = group.files
        .map((file) => `<li><a href="#${fid(file.path)}" title="${esc(file.path)}" class="${viewed(file.path) ? 'seen' : ''}">${viewed(file.path) ? I.check : ''}<span>${esc(split2(file.path)[1])}</span></a></li>`)
        .join('')
      return `<li><button type="button" class="g" data-g="${index}" ${current ? 'aria-current="true"' : ''}>${badge(index)}<span class="gt">${esc(group.title)}</span>${count}</button>${current ? `<ul>${files}</ul>` : ''}</li>`
    })
    .join('')}</ol>`
}

function updateFinish() {
  const status = S.data.state.draft.status
  $('#finish').textContent = status === 'ready' ? 'Voir le brouillon' : status === 'pending' ? 'Brouillon en cours…' : 'Terminer la review'
}

function setSession(status) {
  S.session = status
  $('#session').dataset.status = status
  $('#session span').textContent = {
    listening: 'Claude est à l’écoute',
    busy: 'Claude travaille',
    away: 'Session Claude absente : relance le skill',
    down: 'Serveur arrêté : relance le skill, rien n’est perdu',
  }[status]
}

// ---------- Groupe et fichiers ----------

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
  const badge = { added: 'ajouté', deleted: 'supprimé', renamed: 'renommé' }[file.status]
  return `<section class="file${shut ? ' shut' : ''}" id="${fid(file.path)}" data-path="${esc(file.path)}">
    <header class="fh">
      <button class="tw" type="button" data-act="toggle" aria-expanded="${!shut}" aria-label="Déplier ${esc(file.path)}">${I.chevron}</button>
      <span class="path"><span class="dir">${esc(dir)}</span>${esc(name)}</span>
      ${badge ? `<span class="badge" ${file.oldPath ? `title="Avant : ${esc(file.oldPath)}"` : ''}>${badge}</span>` : ''}
      <span class="counts"></span>
      <span class="stat"><b class="a">+${file.add}</b><b class="d">−${file.del}</b></span>
      <button class="btn icon" type="button" data-act="comment-file" aria-label="Commenter le fichier" title="Commenter le fichier">${I.comment}</button>
      <label class="vw"><input type="checkbox" data-act="viewed" ${viewed(file.path) ? 'checked' : ''} /> Relu</label>
    </header>
    ${file.note ? `<p class="note">${inline(file.note)}</p>` : ''}
    <div class="fb"><div class="inl fa"></div><div class="diff"></div></div>
  </section>`
}

const lazy = new IntersectionObserver(
  (entries) => entries.forEach((entry) => entry.isIntersecting && !entry.target.classList.contains('shut') && loadDiff(entry.target)),
  { rootMargin: '900px 0px' },
)

// Historique du navigateur : chaque vue (accueil, groupe, brouillon) est une étape, pour que Précédent et Suivant marchent
history.scrollRestoration = 'manual'
let restoring = false
function remember(state) {
  if (restoring) return
  const now = history.state
  if (!now) return history.replaceState(state, '')
  if (now.view === state.view && now.group === state.group) return
  history.replaceState({ ...now, y: scrollY }, '') // où l'on était, pour y revenir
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
        <button class="btn icon" type="button" data-act="prev" aria-label="Groupe précédent" ${index ? '' : 'disabled'}>${I.left}</button>
        <span>Groupe ${index + 1} sur ${total}</span>
        <button class="btn icon" type="button" data-act="next" aria-label="Groupe suivant" ${next ? '' : 'disabled'}>${I.right}</button>
      </div>
      <div class="seg" role="group" aria-label="Affichage du diff">
        <button type="button" data-act="unified" aria-pressed="${!S.split}">Unifié</button>
        <button type="button" data-act="split" aria-pressed="${S.split}">Côte à côte</button>
      </div>
    </div>
    <header class="gh">
      <h2>${badge(index)} ${esc(group.title)}</h2>
      <div class="prose">${md(group.intro)}</div>
      ${group.useCase ? `<aside class="card usecase"><header><span class="tag">Cas d’usage</span></header><div class="body">${md(group.useCase)}</div>${diagramsHtml(group)}</aside>` : ''}
      <div class="gh-actions">
        <button class="btn" type="button" data-act="general">${I.comment} Remarque ou question générale</button>
        <button class="btn" type="button" data-act="all">${I.check} <span></span></button>
        <button class="btn" type="button" data-act="fold">${I.expand} <span></span></button>
      </div>
      <div class="inl general"></div>
    </header>
    ${group.files.map((ref) => cardHtml(S.files.get(ref.path), viewed(ref.path) || group.collapsed)).join('')}
    <footer class="gf">${
      next
        ? `<button class="btn" type="button" data-act="next-viewed">Marquer relu et passer à : ${esc(next.title)} ${I.right}</button>`
        : `<button class="btn" type="button" data-act="finish-viewed">Marquer relu et terminer la review ${I.right}</button>`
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

// Chaque groupe a sa couleur et son numéro, les mêmes dans la barre latérale, l'en-tête du groupe et la matrice
const tint = (index) => {
  const hue = Math.round((index * 360) / S.data.groups.length + 20) % 360
  return `--c: light-dark(oklch(0.62 0.14 ${hue}), oklch(0.76 0.12 ${hue}))`
}
const badge = (index) => `<b class="num" style="${tint(index)}">${index + 1}</b>`

// Groupes × zones du dépôt : ce que chaque changement traverse, et où en est la relecture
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
              const label = `${file.path}, +${file.add} −${file.del}${viewed(file.path) ? ', relu' : ''}`
              return `<i class="dot ${viewed(file.path) ? 'seen' : ''}" title="${esc(label)}" style="width:${side}px;height:${side}px"></i>`
            })
            .join('')
          // La case s'ouvre d'abord en grand ; c'est de là qu'on va vers un fichier
          return inside.length
            ? `<td class="hit"><button type="button" class="cell" data-act="cell" data-g="${index}" data-zone="${esc(name)}" aria-label="${esc(`${group.title}, ${name} : ${plural(inside.length, 'fichier')}`)}"><span class="dots">${dots}</span></button></td>`
            : '<td></td>'
        })
        .join('')
      return `<tr style="${tint(index)}"><th scope="row"><button type="button" data-act="open-group" data-g="${index}">${badge(index)}<span>${esc(group.title)}</span><span class="gc">${done === group.files.length ? I.check : `${done}/${group.files.length}`}</span></button></th>${cells}</tr>`
    })
    .join('')
  return `<div class="mx"><table class="matrix"><thead><tr><th></th>${names.map((name) => `<th scope="col">${esc(name).replace('/', '/<wbr>')}</th>`).join('')}</tr></thead><tbody>${rows}</tbody>
    <tfoot><tr><td>fichiers par zone</td>${names.map((name) => `<td>${files.filter((file) => zones.get(file.path) === name).length}</td>`).join('')}</tr></tfoot></table></div>`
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
  // Une ligne par réglage : le libellé à gauche, le choix à droite, l'aide dessous
  const pick = (name, legend, options, hint = '') =>
    `<div class="opt"><span class="lbl" id="lbl-${name}">${legend}</span><div><div class="seg" role="radiogroup" aria-labelledby="lbl-${name}">${Object.entries(options)
      .map(([value, text]) => `<label><input type="radio" name="${name}" value="${esc(value)}" ${localStorage.getItem(`prr:${name}`) === value ? 'checked' : ''} /><span>${esc(text)}</span></label>`)
      .join('')}</div>${hint ? `<p class="hint">${hint}</p>` : ''}</div></div>`
  const launch = (label) => `<form class="launch">
    ${review.error ? `<p class="prose err" role="alert">La review n’a pas pu se lancer : ${esc(review.error)}</p>` : ''}
    ${pick('command', 'Commande', Object.fromEntries(options.commands.map((item) => [item.id, item.id])), options.commands.filter((item) => item.hint).map((item) => `<code>${esc(item.id)}</code> ${esc(item.hint)}`).join(' · '))}
    ${pick('model', 'Modèle', Object.fromEntries(options.models.map((name) => [name, name])))}
    ${pick('effort', 'Effort', Object.fromEntries(options.efforts.map((level) => [level, level])), 'Plus l’effort monte, plus la review cherche loin, et plus elle est longue et coûteuse.')}
    <div class="gh-actions"><button class="btn tonal" type="button" data-act="code-review">${label}</button><button class="link" type="button" data-act="edit-config">Modifier les commandes et modèles</button></div></form>`
  const field = (label, name, value, hint) => `<label class="fld"><span>${label}</span><input type="text" name="${name}" value="${esc(value)}" />${hint ? `<small class="hint">${hint}</small>` : ''}</label>`
  const commandRow = (item) => `<li><input type="text" name="id" value="${esc(item.id)}" placeholder="nom de la commande" aria-label="Nom de la commande" /><input type="text" name="hint" value="${esc(item.hint)}" placeholder="ce qu’elle cherche" aria-label="Ce qu’elle cherche" /><button class="btn" type="button" data-act="del-command">Retirer</button></li>`
  S.commandRow = commandRow
  const configHtml = `<form class="config">
    <p class="prose">${options.source ? 'Ce que cet accueil propose pour la review de code.' : 'Premier lancement : dis ce que ton outil sait lancer. Les valeurs ci-dessous sont celles de Claude Code, garde-les si c’est ton cas.'}</p>
    <fieldset><legend>Commandes de review</legend><ul class="cmds">${options.commands.map(commandRow).join('')}</ul>
      <button class="btn" type="button" data-act="add-command">Ajouter une commande</button></fieldset>
    ${field('Modèles', 'models', options.models.join(', '), 'Séparés par des virgules, tels que ton outil les nomme.')}
    ${field('Niveaux d’effort', 'efforts', options.efforts.join(', '), 'Séparés par des virgules, du plus léger au plus poussé.')}
    <fieldset><legend>Enregistrer</legend><div class="seg" role="radiogroup">
      <label><input type="radio" name="target" value="personal" ${options.source === 'repo' ? '' : 'checked'} /><span>Pour moi</span></label>
      <label><input type="radio" name="target" value="repo" ${options.source === 'repo' ? 'checked' : ''} /><span>Pour l’équipe</span></label></div>
      <p class="hint">Pour moi : <code>${esc(options.paths.personal)}</code>. Pour l’équipe : <code>${esc(options.paths.repo)}</code>, à committer ; il passe alors avant le réglage personnel.</p></fieldset>
    <div class="row"><p class="err" role="alert"></p>${options.source ? '<button class="btn" type="button" data-act="cancel-config">Annuler</button>' : ''}<button class="btn primary" type="button" data-act="save-config">Enregistrer</button></div>
  </form>`
  const used = review.model ? ` (${review.command}, ${review.model}, effort ${review.effort})` : ''
  const place = (item) => `${esc(item.path)}${item.line ? ` · L${esc(item.line)}` : ''}`
  const reviewHtml =
    review.status !== 'pending' && (!options.source || S.editConfig)
      ? configHtml
      : review.status === 'pending'
      ? `<p class="prose">La review tourne dans la session Claude${esc(used)}. Chaque constat est vérifié contre le code avant d’arriver ici : tu peux commencer à lire en attendant.${good.length ? ` Les ${plural(good.length, 'constat')} déjà là ${good.length > 1 ? 'restent' : 'reste'} en place, seuls les nouveaux s’ajouteront.` : ''}</p>
         ${S.session === 'away' || S.session === 'down' ? '<p class="prose err">La session Claude ne répond pas. Relance le skill dans le terminal, la demande l’attend.</p>' : '<i class="sk block"></i>'}`
      : review.status === 'done'
        ? `<p class="prose">${good.length ? `${plural(good.length, 'constat')} ${good.length > 1 ? 'tiennent' : 'tient'} après vérification dans le code` : 'Aucun constat ne tient après vérification dans le code'}${bad.length ? `, ${bad.length} ${bad.length > 1 ? 'sont écartés' : 'est écarté'}` : ''}.${good.length ? ' À toi de garder ou d’écarter chacun.' : ''}</p>
           ${review.model ? `<p class="hint by-run">Faite avec <code>${esc(review.command)}</code> · ${esc(review.model)} · effort ${esc(review.effort)}</p>` : ''}
           <ul class="rows">${good.map((item) => `<li><div><p class="where">${place(item)} ${statePill(item.id)}</p><div class="body">${md(item.body)}</div></div><button class="btn" type="button" data-act="goto-finding" data-id="${esc(item.id)}">Voir ${I.right}</button></li>`).join('')}</ul>
           ${bad.length ? `<details class="card"><summary><span class="tag">${plural(bad.length, 'constat')} ${bad.length > 1 ? 'écartés' : 'écarté'} après vérification</span></summary>${bad.map((item) => `<div class="msg"><p class="where">${place(item)}</p><div class="body">${md(item.body)}</div><div class="uc"><p class="by"><b>Pourquoi il ne tient pas</b></p><div class="body">${md(item.proof)}</div></div></div>`).join('')}</details>` : ''}
           <details class="again"><summary>Relancer une review de code</summary>${launch('Relancer la review de code')}</details>`
        : `<p class="prose">Facultatif. Claude passe le code de la PR en review, puis confronte chaque constat au code existant pour ne garder que ceux qui se justifient. Ils arrivent ensuite sur leurs lignes dans le diff, et tu gardes ou écartes chacun.</p>
           ${launch('Lancer la review de code')}`
  const left = files.filter((file) => !viewed(file.path)).length
  main.innerHTML = `<section class="home">
    <div class="home-head">
      <div><h2>${esc(pr.title)}</h2>
        <p class="facts"><span>${plural(files.length, 'fichier')}</span><span>${plural(groups.length, 'groupe')}</span><span><b class="a">+${sum('add')}</b> <b class="d">−${sum('del')}</b></span><span>${esc(pr.author)}</span><span>${left ? `${left} à relire` : 'tout est relu'}</span></p>
        <div class="summary body">${md(S.data.summary ?? '')}</div></div>
      <button class="btn primary" type="button" data-act="open-group" data-g="${firstOpen}">${Object.keys(S.data.state.viewed).length ? 'Reprendre la lecture' : 'Commencer la lecture'} ${I.right}</button>
    </div>
    <h3>Review de code</h3>
    ${reviewHtml}
    <h3>Parcours de lecture</h3>
    ${matrixHtml()}
    <p class="key"><span><i class="dot"></i>à relire</span><span><i class="dot seen"></i>relu</span><span>Un carré par fichier, plus grand quand plus de lignes changent. Clique une case pour voir ses fichiers.</span></p>
  </section>`
  renderGroups()
  scrollTo(0, 0)
}

function updateAllLabel() {
  const label = $('[data-act="all"] span', main)
  if (label) label.textContent = S.data.groups[S.group].files.every((file) => viewed(file.path)) ? 'Tout remettre à relire' : 'Tout marquer relu'
}

const anyOpen = () => $$('.file:not(.shut)', main).length > 0
function updateFoldLabel() {
  const label = $('[data-act="fold"] span', main)
  if (label) label.textContent = anyOpen() ? 'Tout replier' : 'Tout déplier'
}

// Replie tout si un fichier est ouvert, sinon déplie tout. Les diffs ne se chargent qu'à l'approche de l'écran.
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
  $('.counts', card).innerHTML = count ? `${I.comment}<span>${count}</span><span class="sr">${plural(count, 'élément')} de discussion</span>` : ''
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
// shortcut: coloration ligne par ligne, un commentaire ou une chaîne sur plusieurs lignes perd sa couleur ; passer à un état par hunk si ça gêne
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
    ? `<button type="button" data-act="gap-down">${I.down} Afficher la suite du fichier</button>`
    : size <= 60
      ? `<button type="button" data-act="gap-all">${I.expand} Afficher ${plural(size, 'ligne')} ${size > 1 ? 'masquées' : 'masquée'}</button>`
      : `<button type="button" data-act="gap-down">${I.down} 30 lignes</button><span>${size} lignes masquées</span><button type="button" data-act="gap-up">${I.up} 30 lignes</button>`
  return `<div class="gap" data-gid="${gap.id}">${inner}</div>`
}

function rowHtml(row, lang) {
  const num = (side, value, on) => (value == null ? '<i class="n"></i>' : `<i class="n${on ? ' on' : ''}" data-v="${value}"${on ? ` data-s="${side}" data-l="${value}"` : ''}></i>`)
  if (row.t === 'gap') return gapHtml(row)
  if (row.t === 'h') return `<div class="home-head">${esc(row.s)}</div>`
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
  if (file.binary) return say('Fichier binaire : rien à afficher.')
  if (file.add + file.del > BIG && !force) return say(`Diff volumineux : ${file.add + file.del} lignes modifiées. <button class="btn" type="button" data-act="force">Afficher le diff</button>`)
  box.innerHTML = '<i class="sk rows"></i>'
  try {
    card.rows = parseRows(await api(`/api/diff?path=${encodeURIComponent(file.path)}`), file.status)
  } catch (err) {
    return say(`Le diff n’a pas pu être chargé : ${esc(err.message)}. <button class="btn" type="button" data-act="force">Réessayer</button>`)
  }
  if (!card.rows.length) return say(file.status === 'renamed' ? 'Renommé sans modification.' : 'Aucune ligne modifiée.')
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
    else placeInline(card)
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
    return toast(`Lignes indisponibles : ${err.message}`)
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

// ---------- Discussion : fils GitHub, points d'attention, remarques, questions ----------

const where = (anchor) =>
  anchor.type === 'line' ? (anchor.startLine ? `L${anchor.startLine}–${anchor.line}` : `L${anchor.line}`) : anchor.type === 'file' ? 'fichier' : anchor.type === 'thread' ? 'réponse au fil' : ''

function threadCard(thread) {
  const comments = thread.comments.nodes
  const state = thread.isResolved ? 'résolu' : thread.isOutdated ? 'obsolète' : ''
  return h(`<article class="card thread" data-thread="${esc(thread.id)}"><details ${thread.isResolved ? '' : 'open'}>
    <summary><span class="tag">Fil GitHub</span>${state ? `<span class="state">${state}</span>` : ''}<span class="who">${plural(comments.length, 'message')}</span></summary>
    ${comments.map((comment) => `<div class="msg"><p class="by"><b>${esc(comment.author?.login ?? 'compte supprimé')}</b> <time>${new Date(comment.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}</time></p><div class="body">${md(comment.body)}</div></div>`).join('')}
    <div class="acts"><button class="btn" type="button" data-act="reply">Répondre</button></div>
  </details></article>`)
}

// Schéma de séquence animé : des acteurs en colonnes, les étapes jouées l'une après l'autre.
function diagramHtml(diagram) {
  const actors = diagram.actors ?? []
  const steps = diagram.steps ?? []
  const col = 172
  const row = 46
  const x = (actor) => col * (Math.max(actors.indexOf(actor), 0) + 0.5)
  const height = 44 + steps.length * row
  const spoken = steps.map((step) => (step.to && step.to !== step.from ? `${step.from} vers ${step.to} : ${step.label}` : `${step.from} : ${step.label}`)).join('. ')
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
  return `<figure class="dg"><figcaption><span>${esc(diagram.title ?? 'Déroulé')}</span><button class="link" type="button" data-act="replay">Rejouer</button></figcaption>
    <svg viewBox="0 0 ${col * actors.length} ${height}" style="max-width:${col * actors.length}px" role="img" aria-label="${esc(spoken)}">
      ${actors.map((actor) => `<line class="life" x1="${x(actor)}" y1="30" x2="${x(actor)}" y2="${height - 6}"/><text class="actor" x="${x(actor)}" y="18">${esc(actor)}</text>`).join('')}
      ${body}</svg></figure>`
}
const diagramsHtml = (owner) => (owner.diagrams ?? []).map(diagramHtml).join('')
const playOnSight = new IntersectionObserver((entries) => entries.forEach((entry) => entry.isIntersecting && (entry.target.classList.add('play'), playOnSight.unobserve(entry.target))), { threshold: 0.4 })
const watchDiagrams = (root) => $$('.dg:not(.play)', root).forEach((el) => playOnSight.observe(el))

// Aide à la lecture : jamais envoyée sur GitHub.
// Question sur une carte (constat, explication) : ancrée là où la carte est affichée, avec son texte pour contexte
function askAbout(el, item, excerpt) {
  const box = el.closest('.inl')
  const anchor = box.matches('.fa') ? { type: 'file', path: item.path } : { type: 'line', path: item.path, side: item.side, line: item.line }
  openComposer(box, anchor, { kind: 'question', excerpt })
  $('textarea', box).focus()
}

const explainCard = (item) =>
  h(`<article class="card explain" data-explain="${S.data.explains.indexOf(item)}"><header><span class="tag">Pour comprendre</span><span class="where">L${esc(item.line)}</span></header>
    <div class="body">${md(item.body)}</div>
    ${item.useCase ? `<div class="uc"><p class="by"><b>Cas d’usage</b></p><div class="body">${md(item.useCase)}</div>${diagramsHtml(item)}</div>` : ''}
    <div class="acts"><button class="btn" type="button" data-act="ask-explain">Poser une question</button></div></article>`)

function findingCard(finding) {
  const decision = S.data.state.findings[finding.id]
  if (decision === 'published') return null
  if (decision === 'dismiss')
    return h(`<article class="card finding off" data-finding="${esc(finding.id)}"><p>Constat écarté. <button class="link" type="button" data-act="finding" data-d="">Rétablir</button></p></article>`)
  const acts = decision === 'keep'
    ? '<button class="btn" type="button" data-act="finding" data-d="">Ne plus garder</button>'
    : '<button class="btn tonal" type="button" data-act="finding" data-d="keep">Garder pour la review</button><button class="btn" type="button" data-act="finding" data-d="dismiss">Écarter</button>'
  return h(`<article class="card finding" data-finding="${esc(finding.id)}">
    <header><span class="tag">Review de code</span><span class="where">L${esc(finding.line)}</span>${decision === 'keep' ? '<span class="state">gardé pour la review</span>' : ''}</header>
    <div class="body">${md(finding.body)}</div>
    ${finding.proof ? `<div class="uc"><p class="by"><b>Vérifié dans le code</b></p><div class="body">${md(finding.proof)}</div></div>` : ''}
    <div class="acts">${acts}<button class="btn" type="button" data-act="ask-finding">Poser une question</button></div></article>`)
}

function itemCard(item) {
  const question = item.kind === 'question'
  const said = (text) => (text != null ? `<div class="answer"><p class="by"><b>Claude</b></p><div class="body">${md(text)}</div></div>` : `<div class="answer wait" role="status"><i class="sk"></i><span>${S.session === 'listening' || S.session === 'busy' ? 'Claude lit ta question…' : 'En attente de la session Claude'}</span></div>`)
  const turns = item.turns ?? []
  const waiting = item.answer == null || turns.some((turn) => turn.a == null)
  // La discussion continue tant qu'on veut : chaque réponse rouvre une zone de saisie
  const answer = !question
    ? ''
    : `${said(item.answer)}${turns.map((turn) => `<div class="answer"><p class="by"><b class="me">Toi</b></p><div class="body plain">${esc(turn.q)}</div></div>${said(turn.a)}`).join('')}${
        waiting
          ? ''
          : `<form class="follow"><textarea name="text" rows="1" placeholder="Poursuivre la discussion…" aria-label="Poursuivre la discussion"></textarea><div class="acts"><button class="btn tonal" type="submit">Envoyer à Claude</button><button class="btn" type="button" data-act="to-remark">En faire une remarque</button></div></form>`
      }`
  return h(`<article class="card item" data-item="${esc(item.id)}">
    <header><span class="tag">${question ? 'Question à Claude' : 'Remarque'}</span><span class="where">${where(item.anchor)}</span><span class="sp"></span>
      ${question ? '' : '<button class="link" type="button" data-act="edit">Modifier</button>'}<button class="link" type="button" data-act="delete">Supprimer</button></header>
    <div class="body plain">${esc(item.text)}</div>${answer}</article>`)
}

// Le conteneur de discussion sous une ligne ; à défaut de ligne visible, la zone du fichier.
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
  $$('.card.finding[data-finding]', card).forEach((el) => seenWatch.observe(el))
  watchDiagrams(card)
  updateCounts(card)
}

function mountGeneral() {
  const box = $('.inl.general', main)
  if (!box) return
  const ids = new Set(S.data.groups.map((group) => group.id))
  const here = S.data.groups[S.group].id
  $$(':scope > .card', box).forEach((el) => el.remove())
  for (const item of openItems().filter((entry) => entry.anchor.type === 'general'))
    if (ids.has(item.anchor.group) ? item.anchor.group === here : S.group === 0) put(box, itemCard(item))
}

function refresh(anchor) {
  if (anchor.type === 'general') return mountGeneral()
  const card = cardOf(anchor.path)
  if (card) placeInline(card)
}

function openComposer(box, anchor, { kind = 'remark', text, editId, excerpt = '' } = {}) {
  $(':scope > .composer', box)?.remove()
  const key = `prr:${S.data.pr.url}:${JSON.stringify(anchor)}`
  const form = h(`<form class="composer">
    ${editId ? '' : `<div class="seg" role="radiogroup" aria-label="Type de saisie">
      <label><input type="radio" name="kind" value="remark" ${kind === 'remark' ? 'checked' : ''} /><span>Remarque</span></label>
      <label><input type="radio" name="kind" value="question" ${kind === 'question' ? 'checked' : ''} /><span>Question à Claude</span></label></div>`}
    <textarea name="text" rows="3" aria-label="Ton texte"></textarea>
    <div class="row"><p class="hint"></p><button class="btn" type="button" data-cancel>Annuler</button><button class="btn primary" type="submit"></button></div>
  </form>`)
  const area = form.elements.text
  const chosen = () => form.elements.kind?.value ?? 'remark'
  const sync = () => {
    const question = chosen() === 'question'
    area.placeholder = question ? 'Ta question. Claude répond ici, rien ne part sur GitHub.' : 'Ta remarque, même en vrac : elle sera reformulée à la fin.'
    $('.hint', form).textContent = question ? 'Envoyée tout de suite à la session.' : 'Gardée pour la review GitHub.'
    $('[type="submit"]', form).textContent = editId ? 'Enregistrer' : question ? 'Envoyer à Claude' : 'Ajouter la remarque'
  }
  const close = () => {
    localStorage.removeItem(key)
    form.remove()
    $$('.sel', main).forEach((el) => el.classList.remove('sel'))
    if (!box.children.length && !box.matches('.fa, .general')) box.remove()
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
  box.append(form)
  sync()
  area.focus()
}

// ---------- Sélection de lignes ----------

let drag = null
const rowSide = (row, gutter) => (row.classList.contains('r2') ? gutter.dataset.s : row.classList.contains('del') ? 'LEFT' : 'RIGHT')

// Lignes commentables entre les deux bouts, sans franchir un hunk ni du contexte déplié (GitHub le refuse).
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

// ---------- Actions ----------

const itemOf = (el) => S.data.state.items.find((item) => item.id === el.closest('[data-item]').dataset.item)
const acts = {
  prev: () => S.group > 0 && showGroup(S.group - 1),
  next: () => S.group < S.data.groups.length - 1 && showGroup(S.group + 1),
  // Le bouton du bas vaut « j'ai lu ce groupe » ; la flèche du haut et la touche n ne marquent rien.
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
    pop.innerHTML = `<p class="head">${badge(index)}<span>${esc(group.title)}</span></p><p class="zone">${esc(el.dataset.zone)} · ${plural(inside.length, 'fichier')}</p><ul>${inside
      .map((file) => {
        const side = Math.round(Math.max(10, Math.min(26, Math.sqrt(file.add + file.del) * 1.9)))
        const [dir, name] = split2(file.path)
        return `<li><button type="button" data-path="${esc(file.path)}"><span class="sq"><i class="dot ${viewed(file.path) ? 'seen' : ''}" style="width:${side}px;height:${side}px"></i></span><span class="nm"><b>${esc(name)}</b><small>${esc(dir)}</small></span><span class="ct"><b class="a">+${file.add}</b> <b class="d">−${file.del}</b>${viewed(file.path) ? '<small>relu</small>' : ''}</span></button></li>`
      })
      .join('')}</ul>`
    pop.showPopover()
    // Posé sous la case, ramené dans la fenêtre s'il déborde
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
  // La question s'ancre là où le constat est affiché, et emporte son texte pour que la session sache de quoi on parle
  'ask-finding': (el) => {
    const finding = S.data.findings.find((item) => item.id === el.closest('[data-finding]').dataset.finding)
    markSeen(finding.id)
    askAbout(el, finding, `Constat de la review de code (${finding.path}${finding.line ? `:${finding.line}` : ''}) : ${finding.body}\n\nVérifié dans le code : ${finding.proof ?? ''}`)
  },
  'ask-explain': (el) => {
    const item = S.data.explains[+el.closest('[data-explain]').dataset.explain]
    askAbout(el, item, `Explication « Pour comprendre » (${item.path}${item.line ? `:${item.line}` : ''}) : ${item.body}\n\nCas d'usage : ${item.useCase ?? ''}`)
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
    if (!choice.command || !choice.model || !choice.effort) return toast('Choisis la commande, le modèle et l’effort avant de lancer la review.')
    localStorage.setItem('prr:command', choice.command)
    localStorage.setItem('prr:model', choice.model)
    localStorage.setItem('prr:effort', choice.effort)
    try {
      S.data.review = await api('/api/code-review', choice)
      renderReviewing()
      renderFab()
    } catch (err) {
      return toast(`Envoi impossible : ${err.message}`)
    }
    showHome()
  },
  fold: foldAll,
  all: () => {
    const files = S.data.groups[S.group].files.map((file) => file.path)
    setViewed(files, !files.every(viewed))
  },
  general: () => openComposer($('.inl.general', main), { type: 'general', group: S.data.groups[S.group].id }),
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
    markSeen(id)
  },
  edit: (el) => {
    const item = itemOf(el)
    openComposer(el.closest('.inl'), item.anchor, { text: item.text, editId: item.id })
  },
  delete: (el) => {
    const item = itemOf(el)
    S.data.state.items.splice(S.data.state.items.indexOf(item), 1)
    save('/api/items', { id: item.id, deleted: true })
    refresh(item.anchor)
  },
  'to-remark': (el) => {
    const item = itemOf(el)
    openComposer(el.closest('.inl'), item.anchor, { text: item.turns?.at(-1)?.a ?? item.answer, excerpt: item.excerpt })
  },
  back: () => showGroup(S.group),
  replay: (el) => {
    const figure = el.closest('.dg')
    figure.classList.remove('play')
    void figure.offsetWidth // relance l'animation
    figure.classList.add('play')
  },
  regen: () => finish(true),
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
    return toast(`Envoi impossible : ${err.message}`)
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

// Largeur de la barre latérale : à la souris, au clavier (flèches), mémorisée ; double-clic pour rétablir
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

// ---------- Brouillon et publication ----------

// Consignes libres pour la rédaction du brouillon, gardées d'un écran à l'autre
const instructionsKey = () => `prr:instructions:${S.data.pr.url}`
const instructionsHtml = () => `<label class="fld instr"><span>Instructions pour le brouillon (facultatif)</span>
  <textarea name="instructions" rows="2" placeholder="Par exemple : en anglais, ton plus direct, regroupe les nitpicks, marque le test du bus comme bloquant.">${esc(localStorage.getItem(instructionsKey()) ?? '')}</textarea></label>`

// Ce qui partira sur GitHub : les remarques de l'utilisateur et les constats qu'il a gardés
function recapHtml() {
  const remarks = openItems().filter((item) => item.kind === 'remark')
  const kept = S.data.findings.filter((item) => S.data.state.findings[item.id] === 'keep')
  const undecided = S.data.findings.filter((item) => !S.data.state.findings[item.id]).length
  const row = (place, text, button) => `<li><div><p class="where">${place}</p><div class="body">${md(text)}</div></div>${button}</li>`
  const list = (title, rows, empty) => `<h3>${title}</h3>${rows.length ? `<ul class="rows">${rows.join('')}</ul>` : `<p class="prose muted">${empty}</p>`}`
  return `${list(
    `Tes remarques (${remarks.length})`,
    remarks.map((item) =>
      row(
        item.anchor.type === 'general' ? 'Remarque générale' : `${esc(item.anchor.path)}${where(item.anchor) ? ` · ${where(item.anchor)}` : ''}`,
        item.text,
        item.anchor.path ? `<button class="btn" type="button" data-act="goto-item" data-path="${esc(item.anchor.path)}" data-id="${esc(item.id)}">Voir ${I.right}</button>` : '',
      ),
    ),
    'Aucune remarque notée.',
  )}
  ${list(
    `Constats gardés (${kept.length})`,
    kept.map((item) => row(`${esc(item.path)}${item.line ? ` · L${esc(item.line)}` : ''}`, item.body, `<button class="btn" type="button" data-act="goto-finding" data-id="${esc(item.id)}">Voir ${I.right}</button>`)),
    'Aucun constat gardé.',
  )}
  ${undecided ? `<p class="prose err">${plural(undecided, 'constat')} de la review de code ${undecided > 1 ? 'ne sont' : 'n’est'} ni gardé${undecided > 1 ? 's' : ''} ni écarté${undecided > 1 ? 's' : ''} : ${undecided > 1 ? 'ils ne partiront' : 'il ne partira'} pas.</p>` : ''}`
}

async function finish(again) {
  const draft = S.data.state.draft
  // Avant d'envoyer quoi que ce soit à la session, on montre ce qui est gardé
  if (draft.status === 'none' && !again) {
    remember({ view: 'draft' })
    S.view = 'draft'
    renderGroups()
    const left = S.data.files.filter((file) => !viewed(file.path)).length
    scrollTo(0, 0)
    return (main.innerHTML = `<section class="draft"><div class="bar-top"><button class="btn" type="button" data-act="back">${I.left} Revenir à la review</button></div>
      <h2>Ce qui part dans la review</h2>
      <p class="prose">Claude reformule ces éléments au format Conventional Comments, puis tu relis le brouillon. Rien ne part sur GitHub avant ta validation.${left ? ` Il reste ${plural(left, 'fichier')} à relire.` : ''}</p>
      ${recapHtml()}
      ${instructionsHtml()}
      <div class="gh-actions"><button class="btn primary" type="button" data-act="regen">Rédiger le brouillon ${I.right}</button></div></section>`)
  }
  if (draft.status === 'none' || again) {
    try {
      const instructions = $('[name="instructions"]', main)?.value ?? localStorage.getItem(instructionsKey()) ?? ''
      localStorage.setItem(instructionsKey(), instructions)
      S.data.state.draft = await api('/api/finish', { instructions })
    } catch (err) {
      return toast(`Envoi impossible : ${err.message}`)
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
  const back = `<div class="bar-top"><button class="btn" type="button" data-act="back">${I.left} Revenir à la review</button></div>`
  scrollTo(0, 0)
  if (publishedUrl)
    return (main.innerHTML = `<section class="draft">${back}<h2>Review publiée</h2>
      <div class="done-panel"><p>Elle est en ligne sur GitHub : <a href="${esc(publishedUrl)}" target="_blank" rel="noreferrer">${esc(publishedUrl)}</a></p></div></section>`)
  if (draft.status !== 'ready')
    return (main.innerHTML = `<section class="draft">${back}<h2>Claude rédige le brouillon</h2>
      <p class="prose">Tes remarques et les constats gardés sont reformulés au format Conventional Comments. Rien ne part sur GitHub avant ta validation.${left ? ` Il reste ${plural(left, 'fichier')} à relire.` : ''}</p>
      ${S.session === 'away' || S.session === 'down' ? '<p class="prose err">La session Claude ne répond pas. Relance le skill dans le terminal : ta review est enregistrée et la demande l’attend.</p>' : '<i class="sk block"></i><i class="sk block"></i>'}
      ${recapHtml()}</section>`)
  const verdicts = { COMMENT: 'Commenter', APPROVE: 'Approuver', REQUEST_CHANGES: 'Demander des changements' }
  const label = (anchor) => (anchor.type === 'general' ? 'Remarque générale, ajoutée au message' : `${anchor.path}${where(anchor) ? ` · ${where(anchor)}` : ''}`)
  main.innerHTML = `<form class="draft">${back}
    <h2>Brouillon de la review</h2>
    <p class="prose">Relis et corrige. La publication poste le tout en une seule review, sous ton compte <strong>${esc(S.data.viewer)}</strong>.</p>
    <fieldset><legend>Verdict</legend><div class="seg" role="radiogroup">${Object.entries(verdicts)
      .map(([value, text]) => `<label><input type="radio" name="verdict" value="${value}" ${draft.verdict === value ? 'checked' : ''} /><span>${text}</span></label>`)
      .join('')}</div>${draft.suggested ? `<p class="hint">Suggéré par Claude : <b>${verdicts[draft.suggested.verdict]}</b>. ${esc(draft.suggested.reason)}</p>` : ''}</fieldset>
    <label class="fld"><span>Message de la review</span><textarea name="body" rows="4">${esc(draft.body)}</textarea></label>
    <h3>${draft.items.length ? plural(draft.items.length, 'commentaire') : 'Aucun commentaire de ligne'}</h3>
    ${draft.items
      .map(
        (item) => `<article class="card d-item" data-id="${esc(item.id)}">
        <header><span class="where">${esc(label(item.anchor))}</span><span class="sp"></span><label><input type="checkbox" class="keep" ${item.drop ? '' : 'checked'} /> Inclure</label></header>
        ${item.excerpt ? `<pre class="excerpt">${esc(item.excerpt)}</pre>` : ''}
        <textarea rows="3" aria-label="Commentaire">${esc(item.body)}</textarea>
        <p class="orig">Note d’origine : ${esc(item.original)}</p></article>`,
      )
      .join('')}
    ${instructionsHtml()}
    <div class="row"><p class="err" role="alert"></p><button class="btn" type="button" data-act="regen">Régénérer avec ces instructions</button><button class="btn primary" type="button" data-act="publish">Publier sur GitHub</button></div>
  </form>`
  let timer
  $('.draft', main).addEventListener('submit', (event) => event.preventDefault())
  $('.draft', main).addEventListener('input', () => {
    clearTimeout(timer)
    timer = setTimeout(saveDraft, 400)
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
  button.textContent = 'Publication…'
  try {
    await saveDraft()
    const { url } = await api('/api/publish', {})
    const sent = new Set(S.data.state.draft.items.map((item) => item.id))
    S.data.state.items.forEach((item) => sent.has(item.id) && (item.published = true))
    for (const id of sent) if (id in S.data.state.findings) S.data.state.findings[id] = 'published'
    S.data.state.draft = { status: 'none' }
    renderFab()
    showDraft(url)
    // La review est partie et le serveur s'arrête : on ferme l'onglet, ou on le remplace par la review publiée si le navigateur refuse
    window.close()
    if (/^https:\/\//.test(url)) setTimeout(() => location.replace(url), 400)
  } catch (err) {
    error.textContent = `GitHub a refusé la review : ${err.message}`
    button.disabled = false
    button.textContent = 'Publier sur GitHub'
  }
}

// ---------- Démarrage et évènements du serveur ----------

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
  source.addEventListener('review', (event) => {
    S.data.review = JSON.parse(event.data)
    S.data.findings = S.data.review.findings.filter((item) => item.verdict === 'justified')
    renderReviewing()
    renderFab()
    if (S.view === 'home') return showHome()
    if (S.view === 'review') $$('.file', main).forEach((card) => (card.dataset.loaded ? placeInline(card) : updateCounts(card)))
    toast(`Review de code terminée : ${plural(S.data.findings.length, 'constat')} à voir.`)
  })
  source.addEventListener('draft', (event) => {
    S.data.state.draft = JSON.parse(event.data)
    updateFinish()
    if (S.view === 'draft') showDraft()
    else toast('Le brouillon de la review est prêt.')
  })
  source.onerror = () => {
    lost = true
    setSession('down')
  }
  source.onopen = () => {
    if (!lost) return
    // Serveur relancé : plan et diff ont pu changer. Une saisie en cours n'est pas perdue, elle est dans localStorage.
    if ($$('.composer textarea', main).some((area) => area.value.trim())) toast('Serveur relancé : recharge la page après ta saisie.')
    else location.reload()
  }
}

async function init() {
  try {
    S.data = await api('/api/review')
  } catch (err) {
    $('#pr-title').textContent = 'Review indisponible'
    return (main.innerHTML = `<p class="empty">Review inaccessible (${esc(err.message)}). Ouvre le lien donné par la session, ou relance le skill dans le terminal.</p>`)
  }
  const { pr, repo, files, groups } = S.data
  files.forEach((file, index) => S.files.set(file.path, Object.assign(file, { index })))
  groups.forEach((group, index) => group.files.forEach((ref) => Object.assign(S.files.get(ref.path), { note: ref.note, group: index })))
  $('#pr-link').textContent = `${repo} #${pr.number}`
  $('#pr-link').href = pr.url
  $('#pr-title').textContent = pr.title
  $('#pr-meta').textContent = `${pr.author} · ${pr.head} vers ${pr.base}`
  $('#help-btn').innerHTML = I.keys
  setSession(S.data.session)
  $('#reviewing').addEventListener('click', showHome)
  updateFinish()
  const firstOpen = groups.findIndex((group) => group.files.some((file) => !viewed(file.path)))
  // Une review entamée reprend là où elle en était ; sinon l'accueil.
  if (Object.keys(S.data.state.viewed).length) showGroup(Math.max(firstOpen, 0))
  else showHome()
  updateProgress()
  listen()
}

init()
