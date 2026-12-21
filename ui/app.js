import { parseRows, pairRows, fileZones } from './diff.js'
import { esc, inline, md } from './md.js'
import { t, plural, lang, messages } from './i18n.js'

const $ = (sel, el = document) => el.querySelector(sel)
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)]
const h = (html) => {
  const tpl = document.createElement('template')
  tpl.innerHTML = html.trim()
  return tpl.content.firstElementChild
}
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
  quit: icon('<path d="M6.5 2.5h-4v11h4M10 5l3 3-3 3M13 8H6"/>'),
  keys: icon('<rect x="1.5" y="4" width="13" height="8" rx="1.5"/><path d="M4.5 7h.01M7 7h.01M9.5 7h.01M12 7h.01M5 9.5h6"/>'),
}

const BIG = 1500 // changed lines beyond which a diff only loads on demand
const CHUNK = 300 // diff lines laid out per frame
const main = $('#main')
// shortcut: narrowness is read once at load, so a window narrowed while side by side keeps two columns; listen to the query if that matters
const S = { data: null, files: new Map(), group: 0, view: 'review', split: localStorage.prrSplit === '1' && !matchMedia('(max-width: 40rem)').matches, session: 'away' }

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

let finished = null // the groups fully reviewed at the last look

// A group just got its last file reviewed: its segment and its tick bounce, and a toast offers what comes next.
function milestone(index) {
  const lively = !matchMedia('(prefers-reduced-motion: reduce)').matches
  if (lively) {
    $('.bar').children[index].animate([{ scale: '1 1' }, { scale: '1 2.6' }, { scale: '1 1' }], { duration: 500, easing: 'ease-out' })
    $(`#groups [data-g="${index}"] .gc`)?.animate([{ scale: '0.3' }, { scale: '1.5' }, { scale: '1' }], { duration: 450, easing: 'ease-out' })
  }
  // after the click that caused it: the bottom button already goes to the next group by itself
  setTimeout(() => {
    if (S.view !== 'review' || S.group !== index) return
    const next = S.data.groups.findIndex((group) => group.files.some((file) => !viewed(file.path)))
    if (next < 0) return toast(t('milestone.all'), { action: $('#finish').textContent, run: () => $('#finish').click() })
    toast(t('milestone.group', { n: index + 1 }), { action: `${t('milestone.next', { title: S.data.groups[next].title })} →`, run: () => showGroup(next) })
  })
}

function updateProgress() {
  const total = S.data.files.length
  const done = S.data.files.filter((file) => viewed(file.path)).length
  const pct = total ? Math.round((done / total) * 100) : 100
  const left = total - done
  $('#pct').textContent = t('percent', { count: pct })
  $('#left').textContent = left ? plural('progress.left', left, { total }) : t('progress.done')
  // one segment per group, as wide as its share of the changed lines, filled as its files get reviewed
  const lines = new Map(S.data.files.map((file) => [file.path, file.add + file.del]))
  const bar = $('.bar')
  if (bar.children.length !== S.data.groups.length) bar.innerHTML = S.data.groups.map((group, index) => `<i style="flex:${Math.max(1, group.files.reduce((sum, file) => sum + (lines.get(file.path) ?? 0), 0))};${tint(index)}"></i>`).join('')
  const full = new Set()
  S.data.groups.forEach((group, index) => {
    const seen = group.files.filter((file) => viewed(file.path)).length
    bar.children[index].style.setProperty('--p', group.files.length ? seen / group.files.length : 1)
    if (seen === group.files.length) full.add(index)
  })
  const fresh = finished ? [...full].filter((index) => !finished.has(index)) : []
  finished = full
  cheerBuddy(done)
  $('.bar').setAttribute('aria-valuenow', pct)
  document.title = `${t('percent', { count: pct })} · ${S.data.pr.local ? '' : `#${S.data.pr.number} `}${S.data.pr.title}`
  renderGroups()
  fresh.forEach(milestone)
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
    .map((item) => `<li><button type="button" data-id="${esc(item.id)}" ${item.id === S.lastFinding ? 'aria-current="true"' : ''}><span class="where">${esc(split2(item.path)[1])}${item.line ? ` · L${esc(item.line)}` : ''}</span><span class="what">${inline(item.body).replace(/<\/?a\b[^>]*>/g, '')}</span>${statePill(item.id)}</button></li>`)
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
  $('#groups').innerHTML = `<button type="button" class="g" data-g="home" ${S.view === 'home' ? 'aria-current="true"' : ''}><span class="gt">${t('nav.home')}</span></button>${
    S.data.overview?.length ? `<button type="button" class="g" data-g="overview" ${S.view === 'overview' ? 'aria-current="true"' : ''}><span class="gt">${t('nav.overview')}</span></button>` : ''
  }<ol>${S.data.groups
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
  $('#buddy').dataset.view = S.view
  sitBuddy() // the page was redrawn: its perch may be gone
  const status = S.data.state.draft.status
  const button = $('#finish')
  button.textContent = status === 'ready' ? t('finish.view') : status === 'pending' ? t('finish.pending') : t('finish.start')
  button.classList.toggle('primary', S.view !== 'draft' && (status !== 'none' || S.data.files.every((file) => viewed(file.path))))
  button.toggleAttribute('aria-current', S.view === 'draft')
}

function setSession(status) {
  if (S.session === 'busy' && status === 'listening') showFace('joy', 1200) // Claude is done
  const lost = status === 'down' && S.session !== 'down'
  S.session = status
  $('#session').dataset.status = status
  // lost, it keeps its colours until the claw has put it back: clawBuddy greys it
  if (status !== 'down') $('#buddy').dataset.status = status // the page retries and says so again: still not before
  setFace()
  $('#session span').textContent = t(`session.${status}`)
  if (lost) clawBuddy() // once the status text is in: it moves its place
}

// ---------- Mascot ----------

// It perches on the top right corner of what the pointer or the focus is on, and goes home to the footer otherwise.
const PERCHES = 'textarea, .card, .check, .dg, .file, .rows > li, #groups button, #finish'
const still = matchMedia('(prefers-reduced-motion: reduce)')
let perch = null
let wish = 0
let off = localStorage.prrBuddy === 'off' // roams unless a click on its place sent it home: there it only shows the session

let glum = false // sent home: it drags its feet
// Sent home, or the page no longer reaches the server: it reacts to nothing
const quiet = () => off || S.session === 'down'

// The page lost the server: a claw comes down from the top, catches it (it tries to dodge first), carries it home
// kicking, and drops it there. Only then it greys. It reacts to nothing meanwhile: quiet() already holds.
let clawing = false
const tween = (duration, step, ease = (p) => p) =>
  new Promise((done) => {
    const start = performance.now()
    const frame = (now) => {
      const p = Math.min(1, (now - start) / duration)
      step(ease(p))
      p < 1 ? requestAnimationFrame(frame) : done()
    }
    requestAnimationFrame(frame)
  })
const easeInOut = (p) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2)
async function clawBuddy() {
  if (partying) await partying // the confetti first: the claw comes once the party is over
  const buddy = $('#buddy')
  const me = $('#buddy .me')
  ;[wish, passingEnd, rest, ...blank].forEach(clearTimeout)
  perch = roam = passing = null
  dozing = standing = false
  setAct(null)
  delete buddy.dataset.ride
  delete buddy.dataset.prop
  buddy.removeAttribute('data-pen')
  buddy.removeAttribute('data-burp')
  buddy.style.removeProperty('--fat')
  ;[buddy, me].forEach((node) => node.getAnimations().forEach((anim) => anim.cancel()))
  const now = buddyNow()
  buddy.style.top = ''
  const homeAt = () => {
    const box = $('#buddy-home').getBoundingClientRect()
    return [Math.round(box.left), Math.round(box.top)]
  }
  const put = ([left, top]) => (buddy.style.translate = `${Math.round(left)}px ${Math.round(top)}px`)
  const grey = () => {
    clawing = false
    if (S.session === 'down') buddy.dataset.status = 'down' // back in time if the server came back meanwhile
    setFace()
  }
  // out of sight, never placed, already home, or motion reduced: no show
  const seen = buddy.style.translate && now.top > -26 && now.top < innerHeight && now.left > -26 && now.left < innerWidth
  if (!seen || still.matches || Math.hypot(now.left - homeAt()[0], now.top - homeAt()[1]) < 4) return put(homeAt()), grey()

  clawing = true
  const face = (name) => (buddy.dataset.face = name)
  const claw = h(`<svg class="claw" viewBox="0 0 40 40" aria-hidden="true"><path class="cable" d="M20 -3000V7" /><rect class="hub" x="12" y="5" width="16" height="8" rx="2.5" /><path class="jaw jaw-l" d="M15 12L6 22L12 33" /><path class="jaw jaw-r" d="M25 12L34 22L28 33" /></svg>`)
  document.body.append(claw)
  // the claw is 40px wide, the buddy 26: its jaws close around the buddy's middle
  const OFFSET = [-7, -20]
  let [bx, by] = [now.left, now.top]
  let [cx, cy] = [bx + OFFSET[0], -60]
  const place = () => (claw.style.translate = `${Math.round(cx)}px ${Math.round(cy)}px`)
  const carry = () => put([cx - OFFSET[0], cy - OFFSET[1]])
  place()
  face('shock')

  // down from the top, until just above its head
  const above = by + OFFSET[1] - 34
  await tween(Math.min(900, 350 + (above + 60) * 0.8), (p) => ((cy = -60 + (above + 60) * p), place()), easeInOut)

  // it tries to get away, once or twice, and the claw follows
  const dodges = 1 + (Math.random() < 0.5)
  for (let dodge = 0; dodge < dodges; dodge++) {
    const side = bx < 60 ? 1 : bx > innerWidth - 90 ? -1 : Math.random() < 0.5 ? -1 : 1
    const to = Math.max(10, Math.min(innerWidth - 40, bx + side * (50 + Math.random() * 30)))
    const from = bx
    face('wow')
    await tween(380, (p) => {
      bx = from + (to - from) * p
      put([bx, by - Math.sin(p * Math.PI) * 18])
    })
    face('shock')
    const clawFrom = cx
    await tween(320, (p) => ((cx = clawFrom + (bx + OFFSET[0] - clawFrom) * p), place()), easeInOut)
  }

  // caught
  face('wince')
  await tween(220, (p) => ((cy = above + (by + OFFSET[1] - above) * p), place()), easeInOut)
  claw.classList.add('shut')
  await new Promise((done) => setTimeout(done, 160))

  // it kicks all the way home
  const kick = me.animate([{ rotate: '-14deg' }, { rotate: '12deg' }, { rotate: '-14deg' }], { duration: 260, iterations: Infinity, easing: 'ease-in-out' })
  const faces = setInterval(() => face(buddy.dataset.face === 'shock' ? 'wince' : 'shock'), 450)
  const lift = cy - 40
  const startY = cy
  await tween(260, (p) => ((cy = startY + (lift - startY) * p), place(), carry()), easeInOut)
  let [homeX, homeY] = homeAt()
  const [fromX, fromY] = [cx, cy]
  const overX = homeX + OFFSET[0]
  const overY = homeY + OFFSET[1] - 40
  await tween(Math.min(1600, 500 + Math.hypot(overX - fromX, overY - fromY) * 1.1), (p) => ((cx = fromX + (overX - fromX) * p), (cy = fromY + (overY - fromY) * p), place(), carry()), easeInOut)
  ;[homeX, homeY] = homeAt() // the page may have moved under it
  cx = homeX + OFFSET[0]
  await tween(320, (p) => ((cy = overY + 40 * p), place(), carry()), easeInOut)

  // set down: it lands, the claw lets go and leaves
  clearInterval(faces)
  kick.cancel()
  put([homeX, homeY])
  claw.classList.remove('shut')
  face('dizzy')
  await me.animate([{ scale: '1 1' }, { scale: '1.2 0.78' }, { scale: '1 1' }], { duration: 260 }).finished
  grey()
  const topY = cy
  tween(600, (p) => ((cy = topY - (topY + 80) * p), place()), easeInOut).then(() => claw.remove())
}

function toggleBuddy(next) {
  localStorage.prrBuddy = next ? 'off' : 'on'
  $('#buddy-home').setAttribute('aria-pressed', !next)
  clearTimeout(wish)
  perch = roam = passing = null
  dozing = false
  delete $('#buddy').dataset.ride
  delete $('#buddy').dataset.prop
  off = false
  if (next) {
    // sent home, it trudges back, sad, and only then goes still
    glum = true
    sitBuddy()
    glum = false
    const trip = $('#buddy').getAnimations()[0]?.effect.getTiming().duration ?? 0
    showFace('sad', trip + 1500)
    setTimeout(() => off && $('#buddy').setAttribute('data-off', ''), trip + 1500)
  } else {
    $('#buddy').removeAttribute('data-off')
    showFace('joy', 1200)
    actBuddy(JUMP)
  }
  off = next
}

// Where it really is, pose included, even in mid-air.
function buddyNow() {
  const style = getComputedStyle($('#buddy'))
  const [left = 0, top = 0] = style.translate === 'none' ? [] : style.translate.split(' ').map(parseFloat)
  return { left, top: top + (parseFloat(style.top) || 0), scale: style.scale === 'none' ? '1 1' : style.scale, rotate: style.rotate === 'none' ? '0deg' : style.rotate }
}

let roam = null // a spot of its own: on the floor after a fall, or after fleeing
let pointer = [0, 0]
let scrolled = 0
let burst = 0 // pixels scrolled in one go
let perchTop = 0 // where its perch was at the last look: how far a scroll carries it

// nudge: pushed along by the caret, it shifts by small steps without hopping
function sitBuddy(nudge) {
  if (clawing) return // the claw holds it
  const box = perch?.isConnected ? perch.getBoundingClientRect() : null
  const seen = box && box.bottom > 0 && box.top < innerHeight && box.width
  if (box?.width && !seen) return // scrolled away with its perch: it stays on it
  if (!seen) perch = null
  const home = $('#buddy-home').getBoundingClientRect()
  const next = seen ? [Math.min(box.right - 10, innerWidth - 30), Math.max(box.top - 20, 4)] : (roam ?? [home.left, home.top])
  const now = buddyNow()
  const placed = $('#buddy').style.translate
  if (placed && !still.matches && S.session !== 'down' && Math.hypot(next[0] - now.left, next[1] - now.top) > (nudge === true ? 40 : 3)) hopBuddy(now, next)
  $('#buddy').style.translate = `${Math.round(next[0])}px ${Math.round(next[1])}px`
}

// A big scroll shakes it off its perch. Scrolling down, it goes down to the bottom of the window: a tumble, a parachute
// or a rope. Scrolling up, it goes up to the top: a balloon, a jetpack or a propeller hat, which it keeps while up there.
function rideBuddy(down) {
  const buddy = $('#buddy')
  const now = buddyNow()
  const left = Math.max(14, Math.min(now.left, innerWidth - 44))
  const rides = down ? ['tumble', 'chute', 'rope'] : ['balloon', 'jet', 'prop']
  const ride = rides[Math.floor(Math.random() * rides.length)]
  const to = down ? innerHeight - 32 : ride === 'jet' ? 10 : 34
  const from = down ? (now.top > to ? -30 : Math.max(now.top, -30)) : now.top < to ? innerHeight + 10 : Math.min(now.top, innerHeight + 10)
  const far = Math.abs(to - from)
  perch = null
  roam = [left, to]
  buddy.getAnimations().forEach((anim) => anim.cancel())
  buddy.style.top = ''
  buddy.style.translate = `${Math.round(left)}px ${to}px`
  if (still.matches) return
  buddy.dataset.ride = ride
  const at = (top, side = 0) => `${left + side}px ${top}px`
  // a swaying path, for whatever hangs from something
  const sway = (reach, swings, tilt) => Array.from({ length: 17 }, (_, step) => ({ translate: at(from + ((to - from) * step) / 16, Math.sin((step / 16) * swings * Math.PI * 2) * reach), rotate: `${Math.cos((step / 16) * swings * Math.PI * 2) * tilt}deg`, scale: '1 1' }))
  const land = (time) => [
    { translate: at(to), rotate: '0deg', scale: '1.2 0.75', easing: 'ease-out', time },
    { translate: at(to), rotate: '0deg', scale: '1 1', time: time + 200 },
  ]
  const play = (frames, total, face, easing = 'linear') => {
    buddy.animate(frames.map(({ time, ...frame }) => (time == null ? frame : { ...frame, offset: time / total })), { duration: total, easing })
    showFace(face, total)
    return total
  }
  const fall = Math.min(750, 300 + far * 0.6)
  const spin = now.left > innerWidth / 2 ? -1 : 1
  const time = {
    tumble: () => {
      setTimeout(() => showFace('dizzy', 2200), fall)
      return play(
        [
          { translate: at(from), rotate: '0deg', scale: '1 1', easing: 'cubic-bezier(0.5, 0, 1, 0.6)', time: 0 },
          { translate: at(to), rotate: `${spin * 340}deg`, scale: '0.9 1.15', easing: 'ease-out', time: fall },
          { translate: at(to), rotate: `${spin * 360}deg`, scale: '1.35 0.55', easing: 'ease-out', time: fall + 90 },
          { translate: at(to - 22), rotate: `${spin * 360}deg`, scale: '0.92 1.1', easing: 'ease-in', time: fall + 270 },
          { translate: at(to), rotate: `${spin * 360}deg`, scale: '1.2 0.75', easing: 'ease-out', time: fall + 440 },
          { translate: at(to - 6), rotate: `${spin * 360}deg`, scale: '0.98 1.03', easing: 'ease-in', time: fall + 540 },
          { translate: at(to), rotate: `${spin * 360}deg`, scale: '1 1', time: fall + 640 },
        ],
        fall + 640,
        'wow',
      )
    },
    chute: () => play(sway(12, 2.5, 9), Math.min(3200, 1300 + far * 2.5), 'joy'),
    // lowered in jerks, like a window cleaner
    rope: () => play(sway(3, 3, 4), Math.min(3000, 1200 + far * 2.2), 'look', 'steps(6, jump-none)'),
    balloon: () => play(sway(10, 2, 7), Math.min(3400, 1400 + far * 2.6), 'joy', 'ease-out'),
    prop: () => play(sway(5, 4, 5), Math.min(2400, 1000 + far * 1.6), 'joy', 'ease-in-out'),
    // it shoots up and bumps its head on the top of the window
    jet: () =>
      play(
        [
          { translate: at(from), rotate: '0deg', scale: '1.15 0.8', easing: 'cubic-bezier(0.6, 0, 1, 0.5)', time: 0 },
          { translate: at(2), rotate: '0deg', scale: '0.85 1.2', easing: 'ease-out', time: 250 + far * 0.5 },
          { translate: at(0), rotate: '0deg', scale: '1.3 0.65', easing: 'ease-in-out', time: 330 + far * 0.5 },
          { translate: at(to + 8), rotate: '0deg', scale: '0.95 1.05', easing: 'ease-in-out', time: 560 + far * 0.5 },
          { translate: at(to), rotate: '0deg', scale: '1 1', time: 800 + far * 0.5 },
        ],
        800 + far * 0.5,
        'wow',
      ),
  }[ride]()
  // on the ground, it lets go of what brought it down
  if (down) setTimeout(() => buddy.dataset.ride === ride && delete buddy.dataset.ride, time)
}

// It gets there in a few hops: it crouches, jumps in an arc, lands squashed, then settles.
function hopBuddy(from, [toX, toY]) {
  const buddy = $('#buddy')
  const flying = buddy.getAnimations().length > 0
  buddy.getAnimations().forEach((anim) => anim.cancel())
  buddy.style.top = ''
  const far = Math.hypot(toX - from.left, toY - from.top)
  const hops = glum ? Math.min(10, Math.max(2, Math.round(far / 60))) : Math.min(5, Math.max(1, Math.round(far / 130)))
  const lean = `${Math.sign(toX - from.left) * (glum ? 5 : 10)}deg`
  const [crouch, stretch, squash] = glum ? ['1.04 0.95', '1 1', '1.06 0.93'] : ['1.18 0.78', '0.92 1.12', '1.2 0.76']
  const at = (part, lift = 0) => `${from.left + (toX - from.left) * part}px ${from.top + (toY - from.top) * part - lift}px`
  const height = glum ? 4 : Math.min(26, 10 + far / hops / 5)
  // it starts from its current pose: a change of mind in mid-air bends the jump instead of restarting it
  const frames = [{ translate: at(0), scale: from.scale, rotate: from.rotate, easing: 'ease-in-out' }]
  for (let hop = 0; hop < hops; hop++) {
    if (hop || !flying) frames.push({ translate: at(hop / hops), scale: crouch, rotate: glum ? lean : '0deg', easing: 'ease-out', span: 0.6 })
    frames.push(
      { translate: at((hop + 0.5) / hops, height), scale: stretch, rotate: lean, easing: 'ease-in', span: 1 },
      { translate: at((hop + 1) / hops), scale: squash, rotate: glum ? lean : '0deg', easing: 'ease-out', span: 1 },
    )
  }
  frames.push({ translate: at(1), scale: '0.95 1.07', rotate: '0deg', easing: 'ease-in-out', span: 0.8 }, { translate: at(1), scale: '1 1', rotate: '0deg', span: 0.8 })
  const total = frames.reduce((sum, frame) => sum + (frame.span ?? 0), 0)
  let passed = 0
  for (const frame of frames) {
    passed += frame.span ?? 0
    frame.offset = passed / total
    delete frame.span
  }
  // a scroll in mid-air shifts the whole jump (see the scroll listener); once landed, the shift joins its position
  buddy.animate(frames, { duration: total * (glum ? Math.min(260, 5000 / total) : 125) }).onfinish = () => {
    const [left, top] = buddy.style.translate.split(' ').map(parseFloat)
    buddy.style.translate = `${left}px ${Math.round(top + (parseFloat(buddy.style.top) || 0))}px`
    buddy.style.top = ''
  }
  if (hops > 2 && !glum) showFace('wow', total * 100) // a long trip is a thrill
}

// It does not chase every hover: it goes once the pointer has settled somewhere.
function moveBuddy(target) {
  const field = document.activeElement?.matches?.('textarea, input:not([type=checkbox], [type=radio])') ? document.activeElement.getBoundingClientRect() : null
  const typing = field && field.bottom > 0 && field.top < innerHeight ? document.activeElement : null
  const next = (typing ?? target)?.closest?.(PERCHES)
  clearTimeout(wish)
  if (quiet() || act || !next || next === perch) return
  wish = setTimeout(() => {
    const box = next.getBoundingClientRect()
    if (box.bottom < 0 || box.top > innerHeight) return // scrolled away in the meantime
    perch = next
    perchTop = next.getBoundingClientRect().top
    roam = null
    delete $('#buddy').dataset.ride
    sitBuddy()
    // Friday evening: a glance at its watch before yet another file
    const today = new Date()
    if (next.matches('.file') && today.getDay() === 5 && today.getHours() >= 17) {
      showFace('look', 1600)
      actBuddy([{ rotate: '0deg' }, { rotate: '-14deg' }, { rotate: '-14deg' }, { rotate: '0deg' }], 1400)
    }
  }, 350)
}

// Its face: a passing expression first, else its mood.
let passing = null
let passingEnd = 0
let dozing = false
let lastStir = Date.now()
let reviewed = null

function setFace() {
  if (clawing) return // its face is the claw's business
  const all = S.data && S.data.files.every((file) => viewed(file.path))
  $('#buddy').dataset.face = passing ?? (dozing ? 'sleep' : S.session === 'busy' ? 'think' : all ? 'joy' : 'calm')
}

function showFace(name, time) {
  if (quiet()) return
  passing = name
  clearTimeout(passingEnd)
  passingEnd = setTimeout(() => {
    passing = null
    setFace()
  }, time)
  setFace()
}

const actBuddy = (frames, duration = 700) => quiet() || still.matches || $('#buddy .me').animate(frames, { duration, easing: 'ease-in-out' })
const JUMP = [{ scale: '1 1', translate: '0 0' }, { scale: '1.12 0.85', translate: '0 0' }, { scale: '0.94 1.08', translate: '0 -6px' }, { scale: '1.1 0.88', translate: '0 0' }, { scale: '1 1', translate: '0 0' }]

// A file reviewed: it cheers. The last one: it spins.
function cheerBuddy(count) {
  if (reviewed != null && count > reviewed) {
    showFace('joy', 1500)
    actBuddy(count === S.data.files.length ? [{ rotate: '0deg', translate: '0 0' }, { rotate: '180deg', translate: '0 -9px' }, { rotate: '360deg', translate: '0 0' }] : JUMP, 800)
  }
  reviewed = count
  setFace()
}

// Any sign of the user wakes it up with a start.
function stirBuddy() {
  lastStir = Date.now()
  if (!dozing || quiet()) return
  dozing = false
  showFace('wow', 800)
  actBuddy(JUMP, 500)
}

// a pointerover where the pointer already was comes from the page moving under it, not from the user
addEventListener('pointerover', (event) => Math.hypot(event.clientX - pointer[0], event.clientY - pointer[1]) > 3 && moveBuddy(event.target))
addEventListener('focusin', (event) => moveBuddy(event.target))
// During a scroll it does not move on its perch: it goes with it, off screen too, with no animation. A big scroll shakes it off.
addEventListener(
  'scroll',
  () => {
    stirBuddy()
    const box = perch?.isConnected ? perch.getBoundingClientRect() : null
    if (!box?.width) return
    if (Date.now() - scrolled > 300) burst = 0
    scrolled = Date.now()
    burst += box.top - perchTop // content going up is a scroll down
    const buddy = $('#buddy')
    const [left, top] = buddy.style.translate.split(' ').map(parseFloat)
    // in mid-air, the jump goes on and shifts with the page
    if (buddy.getAnimations().length) buddy.style.top = `${(parseFloat(buddy.style.top) || 0) + box.top - perchTop}px`
    else buddy.style.translate = `${left}px ${Math.round(top + box.top - perchTop)}px`
    perchTop = box.top
    if (Math.abs(burst) > innerHeight * 0.8) rideBuddy(burst < 0)
  },
  { capture: true, passive: true },
)
addEventListener('resize', sitBuddy)

addEventListener('keydown', stirBuddy)

// Its pupils follow the pointer; brushed by it, it startles.
let close = false
addEventListener('pointermove', (event) => {
  stirBuddy()
  pointer = [event.clientX, event.clientY]
  if (quiet()) return
  const box = $('#buddy').getBoundingClientRect()
  const [gapX, gapY] = [event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2]
  const angle = Math.atan2(gapY, gapX)
  $('#buddy').style.setProperty('--look', `${(Math.cos(angle) * 1.4).toFixed(2)}px ${(Math.sin(angle) * 1.4).toFixed(2)}px`)
  const near = !quiet() && Math.hypot(gapX, gapY) < 30
  if (near && !close && !$('#buddy').getAnimations().length) {
    showFace('wow', 700)
    actBuddy(JUMP, 450)
  }
  close = near
})

// Left alone, it fidgets now and then; left for a minute, it yawns and dozes off.
setInterval(() => {
  if (quiet() || document.hidden || dozing || passing || $('#buddy').getAnimations().length) return
  if (Date.now() - lastStir > 60e3) {
    dozing = true
    return showFace('yawn', 1800)
  }
  if (night() && Math.random() < 0.4) return showFace('yawn', 1800)
  const fidgets = [
    () => actBuddy([{ rotate: '0deg' }, { rotate: '-9deg' }, { rotate: '7deg' }, { rotate: '0deg' }]),
    () => actBuddy(JUMP),
    () => actBuddy([{ translate: '0 0' }, { translate: '-2px 0' }, { translate: '2px 0' }, { translate: '0 0' }]),
    () => still.matches || $('#buddy .pupils').animate([{}, { translate: '-1.4px 0' }, { translate: '-1.4px 0' }, { translate: '1.4px 0' }, { translate: '1.4px 0' }, {}], { duration: 1800 }),
    () => showFace('joy', 900),
  ]
  fidgets[Math.floor(Math.random() * fidgets.length)]()
}, 5000)

// ---------- Mascot easter eggs ----------

const night = () => new Date().getHours() < 6

// The Konami code: sunglasses and a moonwalk along the bottom of the page.
const KONAMI = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a']
let typed = []
addEventListener('keydown', (event) => {
  typed = [...typed, event.key].slice(-KONAMI.length)
  if (quiet() || typed.join() !== KONAMI.join() || event.target.matches?.('textarea, input')) return
  const buddy = $('#buddy')
  buddy.dataset.prop = 'shades'
  setTimeout(() => delete buddy.dataset.prop, 12e3)
  if (still.matches) return
  const { left, top } = buddyNow()
  const floor = innerHeight - 40
  const glide = (from, to) => Array.from({ length: 9 }, (_, step) => ({ translate: `${from + ((to - from) * step) / 8}px ${floor}px`, rotate: `${step % 2 ? 8 : -4}deg` }))
  buddy.getAnimations().forEach((anim) => anim.cancel())
  buddy.style.top = ''
  buddy.animate([{ translate: `${left}px ${top}px` }, ...glide(innerWidth - 60, 30), ...glide(30, innerWidth - 60), { translate: `${left}px ${top}px` }], { duration: 6000, easing: 'ease-in-out' })
})

// Five quick clicks on it: tickled, it giggles, then runs to the far corner.
let pokes = []
addEventListener(
  'click',
  (event) => {
    const box = $('#buddy').getBoundingClientRect()
    if (quiet() || event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) return
    pokes = [...pokes.filter((time) => Date.now() - time < 2000), Date.now()]
    if (pokes.length < 5) return
    pokes = []
    showFace('joy', 2400)
    actBuddy([{ rotate: '0deg' }, { rotate: '-12deg' }, { rotate: '12deg' }, { rotate: '-12deg' }, { rotate: '12deg' }, { rotate: '0deg' }], 900)
    setTimeout(() => {
      if (quiet()) return
      perch = null
      roam = [box.left < innerWidth / 2 ? innerWidth - 50 : 20, box.top < innerHeight / 2 ? innerHeight - 50 : 20]
      sitBuddy()
    }, 900)
  },
  true,
)

// Magic words: "LGTM" leaves it doubtful, a thank-you makes it blush.
const WORDS = [
  [/\blgtm\b/i, 'doubt'],
  [/\b(merci|thanks|thank you|gracias|danke)\b/i, 'blush'],
  [/(^|\s)\p{Lu}{4,}(?=$|[\s.,;:!?])/u, 'wince'], // SHOUTING: it covers its ears
  [/!{3,}/, 'shock'], // its hair stands on end
]
addEventListener('input', (event) => {
  if (!event.target.matches?.('textarea')) return
  for (const [word, face] of WORDS) {
    const said = word.test(event.target.value)
    if (said && !event.target[face]) showFace(face, 3000)
    event.target[face] = said // once per word, not per keystroke
  }
})

// ---------- Mascot and the text being written ----------

// Where the caret of a text field is on screen, measured on a hidden copy of its text.
function caretSpot(field) {
  const style = getComputedStyle(field)
  const copy = document.createElement('div')
  for (const prop of ['font', 'letterSpacing', 'lineHeight', 'padding', 'border', 'boxSizing', 'tabSize', 'textIndent']) copy.style[prop] = style[prop]
  Object.assign(copy.style, { position: 'absolute', visibility: 'hidden', left: '-9999px', top: '0', width: `${field.offsetWidth}px`, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' })
  copy.textContent = field.value.slice(0, field.selectionStart)
  const mark = copy.appendChild(document.createElement('span'))
  mark.textContent = '​'
  document.body.append(copy)
  const box = field.getBoundingClientRect()
  const spot = { left: box.left + field.clientLeft + mark.offsetLeft - field.scrollLeft, top: box.top + field.clientTop + mark.offsetTop - field.scrollTop, line: mark.offsetHeight, box }
  copy.remove()
  return spot
}

let act = null // what the text makes it do: wall, brace, phew, tennis, eat, doze
let rest = 0
let strokes = [] // when the last keys were typed
let fastSince = 0
let erased = 0 // characters deleted in a row
let lineTop = 0
let awake = 0 // a line break keeps it awake until then
let blank = []
let standing = false // on the line being written, away from its corner

function setAct(name) {
  act = name
  if (name) $('#buddy').dataset.act = name
  else delete $('#buddy').dataset.act
}

// It stands on the line being written, right after the caret (or at the end of the line).
function standAt(spot, left = Math.min(spot.left + 3, spot.box.right - 22)) {
  standing = true
  perch = null
  roam = [left, spot.top + spot.line - 27]
  sitBuddy(true)
}

// The writing has paused: it finishes what it was doing and goes back to its corner of the field.
function restBuddy(field) {
  if (act === 'eat' && erased > 15) {
    // quite a meal
    showFace('wow', 900)
    actBuddy(JUMP, 500)
    $('#buddy').setAttribute('data-burp', '')
    setTimeout(() => $('#buddy').removeAttribute('data-burp'), 900)
  }
  $('#buddy').style.removeProperty('--fat')
  erased = 0
  setAct(null)
  if (standing && field.isConnected && document.activeElement === field) {
    standing = false
    roam = null
    perch = field
    perchTop = field.getBoundingClientRect().top
    sitBuddy()
  }
}

addEventListener('input', (event) => {
  const field = event.target
  if (quiet() || !field.matches?.('textarea')) return
  blank.forEach(clearTimeout)
  clearTimeout(rest)
  rest = setTimeout(() => restBuddy(field), 1600)
  const now = Date.now()
  strokes = [...strokes.filter((time) => now - time < 2000), now]
  const erasing = event.inputType?.startsWith('delete')
  erased = erasing ? erased + 1 : 0
  const spot = caretSpot(field)

  // It eats what gets erased, and grows round.
  if (erased >= 3) {
    setAct('eat')
    standAt(spot)
    showFace(erased % 2 ? 'wow' : 'calm', 1600)
    $('#buddy').style.setProperty('--fat', Math.min(1.3, 1 + erased * 0.012))
    return
  }
  if (act === 'eat') restBuddy(field)

  // A wall of text: it gave up and dozes on its corner; a line break startles it awake.
  if (field.value.length > 600) {
    if (act !== 'doze') {
      restBuddy(field)
      setAct('doze')
      showFace('yawn', 1500)
    } else if (event.inputType === 'insertLineBreak') {
      awake = now + 3000
      showFace('wow', 700)
      actBuddy(JUMP, 450)
    } else if (now > awake && passing !== 'yawn') showFace('sleep', 2500)
    return
  }

  // Catching its breath on its corner, it lets the text go on.
  if (act === 'phew') return

  // The caret nears the end of the line: it runs to the edge of the field, points at it and waves stop. Mind the wall!
  // The caret reaches it anyway: pushed along, it digs its heels in, back against the caret.
  if (spot.left > spot.box.right - 180 && (!['wall', 'brace'].includes(act) || spot.top === lineTop)) {
    if (!['wall', 'brace'].includes(act)) {
      lineTop = spot.top
      setAct('wall')
      standAt(spot, spot.box.right - 46)
    }
    if (act === 'brace' || spot.left + 3 > roam[0]) {
      setAct('brace')
      standAt(spot, Math.min(spot.left + 3, spot.box.right - 16))
      showFace('puff', 1600)
      return void ($('#buddy .me').getAnimations().some((anim) => !anim.animationName) || actBuddy([{ translate: '0 0' }, { translate: '2px -1px' }, { translate: '0 0' }], 140)) // it skids
    }
    showFace('wow', 1600)
    return void ($('#buddy .me').getAnimations().some((anim) => !anim.animationName) || actBuddy([{ rotate: '0deg' }, { rotate: '-7deg' }, { rotate: '7deg' }, { rotate: '0deg' }], 300)) // it shakes its head
  }
  // The line is full and the text goes on below: it hops back to its corner, off the text, and there lets out
  // a long sigh of relief. Phew, that was close!
  if (act === 'brace') {
    setAct('phew')
    standing = false
    roam = null
    perch = field
    perchTop = field.getBoundingClientRect().top
    sitBuddy()
    const trip = $('#buddy').getAnimations()[0]?.effect.getTiming().duration ?? 0
    showFace('phew', trip + 2300)
    // it breathes in, then lets it all out and sags
    setTimeout(
      () =>
        act === 'phew' &&
        actBuddy(
          [
            { scale: '1 1' },
            { scale: '0.94 1.09', offset: 0.22 },
            { scale: '0.94 1.09', offset: 0.32 },
            { scale: '1.16 0.8', offset: 0.7 },
            { scale: '1.16 0.8', offset: 0.88 },
            { scale: '1 1' },
          ],
          2200,
        ),
      trip,
    )
    return void setTimeout(() => act === 'phew' && setAct(null), trip + 2300)
  }
  // it only warned: relief
  if (act === 'wall') {
    showFace('puff', 1400)
    return restBuddy(field)
  }

  // Fast typing: its head follows the caret like a tennis match, until it gets dizzy.
  if (strokes.length >= 12) {
    fastSince ||= now
    setAct('tennis')
    const side = (spot.left - spot.box.left) / spot.box.width - 0.5
    $('#buddy').style.setProperty('--tilt', `${(side * 28).toFixed(1)}deg`)
    $('#buddy').style.setProperty('--look', `${(side * 2.8).toFixed(2)}px 1px`)
    if (now - fastSince > 6000) {
      fastSince = 0
      showFace('dizzy', 2000)
    }
    return
  }
  fastSince = 0
  if (act === 'tennis') setAct(null)

  // Otherwise it reads over the shoulder, nodding along.
  if (!['doubt', 'blush', 'wince', 'shock', 'dizzy'].includes(passing)) showFace('look', 1500)
  if (!$('#buddy .me').getAnimations().some((anim) => !anim.animationName)) actBuddy([{ translate: '0 0' }, { translate: '0 1.5px' }, { translate: '0 0' }], 220)
})

// An empty field with the focus and nothing coming: it taps its foot, checks its watch, then pretends to write.
addEventListener('focusin', (event) => {
  blank.forEach(clearTimeout)
  const field = event.target
  if (!field.matches?.('textarea') || field.value) return
  const waiting = () => !quiet() && document.activeElement === field && !field.value
  blank = [
    setTimeout(() => waiting() && (showFace('doubt', 3500), actBuddy(Array.from({ length: 13 }, (_, beat) => ({ rotate: beat % 2 ? '4deg' : '0deg' })), 2400)), 10e3),
    setTimeout(() => waiting() && (showFace('look', 2500), actBuddy([{ rotate: '0deg' }, { rotate: '-14deg' }, { rotate: '-14deg' }, { rotate: '0deg' }], 2200)), 14e3),
    setTimeout(() => {
      if (!waiting()) return
      showFace('joy', 3000)
      $('#buddy').setAttribute('data-pen', '')
      setTimeout(() => $('#buddy').removeAttribute('data-pen'), 3000)
    }, 18e3),
  ]
})
addEventListener('focusout', () => {
  blank.forEach(clearTimeout)
  clearTimeout(rest)
  $('#buddy').style.removeProperty('--fat')
  erased = 0
  setAct(null)
  if (standing) {
    standing = false
    roam = null
    sitBuddy()
  }
})

// Something small thrown from where it stands.
function throwBit(html, frames, duration) {
  if (quiet() || still.matches) return
  const box = $('#buddy').getBoundingClientRect()
  const bit = h(html)
  Object.assign(bit.style, { left: `${box.left + 4}px`, top: `${box.top}px` })
  document.body.append(bit)
  bit.animate(frames, { duration, easing: 'ease-in' }).finished.then(() => bit.remove())
}

// A big paste: the block lands on it and flattens it.
addEventListener('paste', (event) => {
  if (!event.target.matches?.('textarea') || (event.clipboardData?.getData('text').length ?? 0) < 200) return
  throwBit('<i class="thrown block"></i>', [{ translate: '-8px -90px' }, { translate: '-8px -6px', offset: 0.25 }, { translate: '-8px -6px', offset: 0.7 }, { translate: '-8px -6px', opacity: 0 }], 1200)
  setTimeout(() => {
    showFace('dizzy', 2200)
    actBuddy([{ scale: '1 1' }, { scale: '1.5 0.2', offset: 0.1 }, { scale: '1.5 0.2', offset: 0.6 }, { scale: '0.85 1.2', offset: 0.8 }, { scale: '1 1' }], 1500)
  }, 280)
})

// Sent: a question flies to Claude as a paper plane, a remark gets stamped.
addEventListener(
  'submit',
  (event) => {
    const form = event.target
    if (!form.matches?.('.composer, .follow') || !form.querySelector('textarea')?.value.trim()) return
    showFace('joy', 1600)
    if (form.matches('.follow') || new FormData(form).get('kind') === 'question') {
      actBuddy([{ rotate: '0deg' }, { rotate: '-20deg' }, { rotate: '15deg' }, { rotate: '0deg' }], 500)
      throwBit('<i class="thrown">➤</i>', [{ translate: '0 0', rotate: '-30deg' }, { translate: '160px -120px', rotate: '-20deg', offset: 0.5 }, { translate: '420px -60px', rotate: '10deg', opacity: 0 }], 1100)
    } else {
      actBuddy([{ translate: '0 0', scale: '1 1' }, { translate: '0 -9px', scale: '0.95 1.08' }, { translate: '0 0', scale: '1.3 0.7' }, { translate: '0 0', scale: '1 1' }], 550)
      throwBit('<i class="thrown">✓</i>', [{ translate: '2px 26px', scale: '2', opacity: 0 }, { translate: '2px 26px', scale: '1', opacity: 1, offset: 0.35 }, { translate: '2px 26px', opacity: 1, offset: 0.8 }, { translate: '2px 26px', opacity: 0 }], 1400)
    }
  },
  true,
)

// A huge PR: it faints, then gets up wiping its brow.
function daunted(files) {
  if (quiet() || files <= 50 || still.matches) return
  showFace('yawn', 2600)
  actBuddy([{ rotate: '0deg' }, { rotate: '90deg', offset: 0.15 }, { rotate: '90deg', offset: 0.85 }, { rotate: '0deg' }], 2600)
  setTimeout(() => showFace('puff', 2200), 2600)
}

// Published with every file reviewed: confetti and a bow. Returns how long the page should stay for it.
// The review is sent: it hops to the middle of the window, then throws confetti and dances there.
// The server stops right after: the claw waits for the party to end (clawBuddy awaits `partying`).
let partying = null
function partyBuddy() {
  if (quiet() || still.matches || !S.data.files.every((file) => viewed(file.path))) return
  partying = (async () => {
    const buddy = $('#buddy')
    const me = $('#buddy .me')
    // its own faces and moves: the server may already be gone, and quiet() with it
    const face = (name) => ((passing = name), clearTimeout(passingEnd), setFace())
    clearTimeout(wish)
    perch = null
    roam = [innerWidth / 2 - 13, innerHeight / 2 - 13]
    face('wow')
    // one big leap, not its little hops
    const from = buddyNow()
    buddy.getAnimations().forEach((anim) => anim.cancel())
    buddy.style.top = ''
    const [toX, toY] = roam
    const at = (part, lift = 0) => `${from.left + (toX - from.left) * part}px ${from.top + (toY - from.top) * part - lift}px`
    const height = 60 + Math.hypot(toX - from.left, toY - from.top) / 6
    buddy.style.translate = `${Math.round(toX)}px ${Math.round(toY)}px`
    const spin = `${Math.sign(toX - from.left) * 360}deg`
    await buddy
      .animate(
        [
          { translate: at(0), scale: '1 1', rotate: '0deg' },
          { translate: at(0), scale: '1.25 0.7', rotate: '0deg', offset: 0.12 },
          // a real arc: points of the parabola, the spin spread over the flight
          ...Array.from({ length: 9 }, (_, step) => {
            const part = (step + 1) / 10
            return { translate: at(part, height * 4 * part * (1 - part)), scale: '0.88 1.15', rotate: `${parseFloat(spin) * part}deg`, offset: 0.12 + 0.73 * part }
          }),
          { translate: at(1), scale: '1.3 0.7', rotate: spin, offset: 0.85, easing: 'ease-out' },
          { translate: at(1), scale: '1 1', rotate: spin },
        ],
        { duration: 900 },
      )
      .finished.catch(() => {})
    const box = buddy.getBoundingClientRect()
    for (let piece = 0; piece < 28; piece++) {
      const bit = h(`<i class="confetti" style="left:${box.left + 13}px;top:${box.top + 8}px;background:oklch(0.7 0.19 ${piece * 47})"></i>`)
      document.body.append(bit)
      const [reach, turn] = [40 + Math.random() * 90, Math.random() * Math.PI * 2]
      bit.animate([{}, { translate: `${Math.cos(turn) * reach}px ${Math.sin(turn) * reach - 60}px`, rotate: '200deg', offset: 0.4 }, { translate: `${Math.cos(turn) * reach * 1.3}px ${Math.sin(turn) * reach + 90}px`, rotate: '540deg', opacity: 0 }], { duration: 1500, easing: 'ease-out' }).finished.then(() => bit.remove())
    }
    face('joy')
    await me.animate([{ rotate: '0deg' }, { rotate: '0deg', offset: 0.35 }, { rotate: '28deg' }, { rotate: '0deg' }, { rotate: '28deg' }, { rotate: '0deg' }], { duration: 1700, easing: 'ease-in-out' }).finished.catch(() => {})
    passing = null
    setFace()
    partying = null
  })()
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
  else if (state.view === 'overview') showOverview()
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

// State machine of the business object, after the PR: states in a column, transitions as arcs, going down on the
// right and back up on the left, what the PR touches in colour. Then the same in words.
function machineHtml() {
  const { machine, groups } = S.data
  if (!machine) return ''
  if (machine.none) return `<h3>${t('machine.title')}</h3><p class="prose muted">${inline(machine.none)}</p>`
  return `<h3>${t('machine.title')}</h3><p class="prose muted">${t('machine.hint')}</p>${[].concat(machine).map((one, index) => oneMachineHtml(one, groups, index)).join('')}`
}
// The machine can be walked: one state is the current one, only what leaves it can be followed. A removed
// transition or state is drawn but leads nowhere, since it no longer exists.
function walk(figure, now, took) {
  const { states, transitions: moves } = [].concat(S.data.machine)[figure.dataset.machine]
  const was = figure.dataset.mode === 'before'
  const out = was ? 'added' : 'removed' // what does not exist on this side of the PR
  const say = (item) => md((was && item.before) || item.detail)
  now ??= states.findIndex((state) => state.change !== out)
  const open = moves.map((move, index) => ({ move, index })).filter(({ move }) => move.from === states[now].name && move.change !== out)
  figure.querySelectorAll('[data-mode]').forEach((button) => button.setAttribute('aria-pressed', button.dataset.mode === figure.dataset.mode))
  figure.querySelectorAll('.sb').forEach((box, index) => box.classList.toggle('on', index === now))
  figure.querySelectorAll('.mv').forEach((arc, index) => arc.classList.toggle('can', open.some((one) => one.index === index)))
  figure.querySelector('.sim').innerHTML = `<p class="where">${t(was ? 'machine.nowBefore' : 'machine.now')} <b>${esc(states[now].name)}</b>${took == null ? '' : ` <span>${esc(t('machine.by', { label: moves[took].label }))}</span>`}</p>
    <div class="body">${took == null ? '' : say(moves[took])}${say(states[now])}</div>
    <p class="acts">${open.map(({ move, index }) => `<button class="btn" type="button" data-move="${index}">${esc(move.label)} ${I.right} ${esc(move.to)}</button>`).join('') || `<span class="muted">${t('machine.end')}</span>`}${took != null ? `<button class="link" type="button" data-restart>${t('machine.reset')}</button>` : ''}</p>`
}
main.addEventListener('click', (event) => {
  const hit = event.target.closest('.sm [data-move], .sm [data-state], .sm [data-mode], .sm [data-restart]')
  if (!hit || event.target.closest('[data-act]')) return
  const figure = hit.closest('.sm')
  const { states, transitions: moves } = [].concat(S.data.machine)[figure.dataset.machine]
  const { move, state, mode } = hit.dataset
  const pressed = hit.closest('.sim') // a button, redrawn by the walk
  if (mode) figure.dataset.mode = mode
  const out = figure.dataset.mode === 'before' ? 'added' : 'removed'
  if (move != null && !hit.closest('.can, .sim')) return // not reachable from the current state
  if (state != null && states[state].change === out) return // that state does not exist on this side
  walk(figure, move != null ? states.findIndex((one) => one.name === moves[move].to) : state != null ? +state : undefined, move == null ? undefined : +move)
  if (pressed) figure.querySelector('.sim button')?.focus()
})
function oneMachineHtml(machine, groups, which) {
  const { states, transitions: moves } = machine
  const row = 78
  const wide = 190
  const at = (name) => states.findIndex((state) => state.name === name)
  const y = (index) => 32 + index * row
  const groupOf = (move) => groups.findIndex((group) => group.id === move.group)
  // a longer jump bulges further out, so arcs nest instead of crossing
  const arcs = moves.map((move) => {
    const [from, to] = [at(move.from), at(move.to)]
    const side = to < from ? -1 : 1
    const reach = 34 + 26 * Math.max(Math.abs(to - from) - 1, 0)
    return { move, from, to, side, reach, mid: from === to ? y(from) : (y(from) + y(to)) / 2 }
  })
  // labels sit beside their arc; two that would touch are pushed apart
  for (const side of [-1, 1]) {
    let last = -Infinity
    for (const arc of arcs.filter((one) => one.side === side).sort((one, two) => one.mid - two.mid)) last = arc.label = Math.max(arc.mid, last + 18)
  }
  // labels stand in a column past the widest arc of their side, each tied to its arc by a dotted line
  const far = (side) => Math.max(0, ...arcs.filter((arc) => arc.side === side).map((arc) => arc.reach))
  const pad = (side) => (far(side) ? far(side) + 50 + 7 * Math.max(...arcs.filter((arc) => arc.side === side).map((arc) => arc.move.label.length)) : 24)
  const height = Math.max(y(states.length - 1) + 32, ...arcs.map((arc) => arc.label + 16))
  const drawn = arcs
    .map(({ move, from, to, side, reach, mid, label }) => {
      const edge = (side * wide) / 2
      const [top, bottom] = from === to ? [y(from) - 9, y(from) + 9] : [y(from) + (side > 0 ? 6 : -6), y(to) + (side > 0 ? -6 : 6)]
      const group = groupOf(move)
      const text = edge + side * (far(side) + 14)
      return `<g class="mv ${move.change ?? ''}" data-move="${moves.indexOf(move)}"><path class="arc" d="M${edge} ${top}C${edge + side * reach * 1.35} ${top} ${edge + side * reach * 1.35} ${bottom} ${edge + side * 8} ${bottom}"/><path class="hd" d="M${edge} ${bottom}l${side * 9} -4.5v9z"/><path class="tie" d="M${edge + side * reach * 1.02} ${mid}L${text - side * 3} ${label}"/>
        ${group < 0 ? '' : `<g class="gn" style="${tint(group)}" data-act="open-group" data-g="${group}"><title>${esc(groups[group].title)}</title><circle cx="${text + side * 9}" cy="${label}" r="9"/><text x="${text + side * 9}" y="${label + 4}">${group + 1}</text></g>`}
        <text class="lb" x="${text + (group < 0 ? 0 : side * 23)}" y="${label + 4}" style="text-anchor:${side > 0 ? 'start' : 'end'}">${esc(move.label)}</text></g>`
    })
    .join('')
  const boxes = states.map((state, index) => `<g class="sb ${state.change ?? ''}" data-state="${index}"><rect x="${-wide / 2}" y="${y(index) - 17}" width="${wide}" height="34" rx="17"/><text x="0" y="${y(index) + 4.5}">${esc(state.name)}</text></g>`).join('')
  const spoken = moves.map((move) => t('machine.move', { from: move.from, to: move.to, label: move.label })).join('. ')
  const pill = (change) => (change ? ` <span class="pill ${change}">${t(`machine.${change}`)}</span>` : '')
  const left = pad(-1)
  const changed = [...states, ...moves].filter((item) => item.change)
  return `<figure class="dg sm" data-machine="${which}" data-mode="after"><figcaption><span>${esc(machine.of)}</span><span class="seg">${['before', 'after'].map((mode) => `<button type="button" data-mode="${mode}">${t(`machine.${mode}`)}</button>`).join('')}</span><span class="key">${['added', 'changed', 'removed'].map((change) => `<span class="${change}">${t(`machine.${change}`)}</span>`).join('')}</span></figcaption>
      <svg viewBox="${-wide / 2 - left} 0 ${wide + left + pad(1)} ${height}" style="max-width:${wide + left + pad(1)}px" role="img" aria-label="${esc(spoken)}">
        <circle class="start" cx="0" cy="6" r="4"/><path class="start" d="M0 10v5"/>${drawn}${boxes}</svg><div class="sim" aria-live="polite"></div></figure>
    <h4 class="sub">${t('machine.changes')}</h4>
    <ul class="rows">${changed
      .map((item) => {
        const group = item.group == null ? -1 : groups.findIndex((one) => one.id === item.group)
        const body = item.change === 'changed' ? useCaseHtml({ situation: '', before: item.before, after: item.detail }) : `<div class="body">${md(item.detail)}</div>`
        return `<li><div><p class="where"><b>${esc(item.name ?? item.label)}</b>${item.from ? ` <span>${esc(item.from)} → ${esc(item.to)}</span>` : ''}${pill(item.change)}</p>${body}</div>${group < 0 ? '' : `<button class="link" type="button" data-act="open-group" data-g="${group}">${badge(group)} ${esc(groups[group].title)}</button>`}</li>`
      })
      .join('')}</ul>`
}

// The business flows the change touches, each as a diagram then in words, and the groups they send to
function showOverview() {
  remember({ view: 'overview' })
  S.view = 'overview'
  lazy.disconnect()
  const { overview, groups } = S.data
  main.innerHTML = `<section class="home overview">
    <div class="home-head"><div><h2>${t('nav.overview')}</h2><div class="summary body">${md(S.data.summary ?? '')}</div></div></div>
    ${overview
      .map(
        (flow) => `${diagramHtml({ ...flow, title: flow.title ?? t('overview.diagram') })}
    <ol class="flow">${flow.steps
      .map((step) => {
        const at = groups.findIndex((group) => group.id === step.group)
        const who = step.to && step.to !== step.from ? `${esc(step.from)} → ${esc(step.to)}` : esc(step.from)
        return `<li class="${step.fail ? 'fail' : step.ok ? 'ok' : ''}"><p class="where"><b>${esc(step.label)}</b> <span>${who}</span>${at < 0 ? '' : `<button class="link" type="button" data-act="open-group" data-g="${at}">${badge(at)} ${esc(groups[at].title)}</button>`}</p><div class="body">${md(step.detail)}</div></li>`
      })
      .join('')}</ol>`,
      )
      .join('')}
    ${machineHtml()}
    <h3>${t('overview.behaviours')}</h3>
    <p class="prose muted">${t('overview.behavioursHint')}</p>
    <ul class="rows behaviours">${groups
      .map((group, index) => `<li><div><p class="where">${badge(index)} <b>${esc(group.title)}</b></p>${group.useCase ? useCaseHtml(group.useCase) : `<div class="body">${md(group.intro)}</div>`}</div><button class="btn" type="button" data-act="open-group" data-g="${index}">${t('view')} ${I.right}</button></li>`)
      .join('')}</ul>
  </section>`
  main.querySelectorAll('.sm').forEach((figure) => walk(figure))
  watchDiagrams(main)
  renderGroups()
  scrollTo(0, 0)
}

// ---------- Hot spots ----------

// What Claude found fragile: the checks that are not proven and the findings kept. Each is settled by acting on it
// (a discussion, a remark, a decision) or by setting it aside with a word, kept in this browser.
const skippedKey = () => `prr:skipped:${S.data.pr.url}`
const skipped = () => JSON.parse(localStorage.getItem(skippedKey()) ?? '{}')
function hotSpots() {
  const aside = skipped()
  const how = (key, done) => (done ? done : key in aside ? t('hot.done.skipped', { why: aside[key] }) : null)
  const checks = S.data.groups.flatMap((group, index) =>
    (group.checks ?? []).flatMap((check, at) => {
      if (check.verdict === 'proven') return []
      const key = `check:${group.id}:${at}`
      const item = S.data.state.items.find((candidate) => candidate.anchor?.group === group.id && candidate.anchor?.check === at)
      return [{ key, index, check, done: how(key, item && t(`hot.done.${item.kind === 'question' ? 'question' : 'remark'}`)) }]
    }),
  )
  const findings = S.data.review.findings
    .filter((item) => item.verdict === 'justified')
    .map((finding) => ({ key: `finding:${finding.id}`, finding, done: how(`finding:${finding.id}`, S.data.state.findings[finding.id] && t('hot.done.finding')) }))
  return [...checks, ...findings]
}

function hotHtml() {
  const spots = hotSpots()
  if (!spots.length) return ''
  const done = spots.filter((spot) => spot.done).length
  const row = (spot) => `<li class="hot ${spot.done ? 'done' : ''}"><i class="tick">${spot.done ? I.check : ''}</i><div>
      ${spot.check ? `<p class="where">${badge(spot.index)} ${esc(S.data.groups[spot.index].title)} ${checkPill(spot.check)}</p><div class="body">${md(spot.check.claim)}</div>` : `<p class="where"><span class="pill todo">${t('hot.finding')}</span> ${esc(spot.finding.path)}${spot.finding.line ? ` · L${esc(spot.finding.line)}` : ''}</p><div class="body">${md(spot.finding.body)}</div>`}
      ${spot.done ? `<p class="hint">${esc(spot.done)}${spot.key in skipped() ? ` <button class="link" type="button" data-act="unskip-hot" data-key="${esc(spot.key)}">${t('hot.restore')}</button>` : ''}</p>` : `<details class="again"><summary>${t('hot.skip')}</summary><p class="skip"><input type="text" placeholder="${t('hot.why')}" aria-label="${t('hot.why')}" /><button class="btn" type="button" data-act="skip-hot" data-key="${esc(spot.key)}">${t('hot.skip')}</button></p></details>`}
    </div>${spot.check ? `<button class="btn" type="button" data-act="open-group" data-g="${spot.index}">${t('view')} ${I.right}</button>` : `<button class="btn" type="button" data-act="goto-finding" data-id="${esc(spot.finding.id)}">${t('view')} ${I.right}</button>`}</li>`
  return `<h3 class="hot-head">${t('hot.title')} <span class="ring" style="--v:${done / spots.length}">${t('hot.count', { done, total: spots.length })}</span></h3>
    <p class="hint">${t('hot.intro')}</p><ul class="rows">${spots.map(row).join('')}</ul>`
}

function skipHot(el, why) {
  const aside = skipped()
  if (why == null) delete aside[el.dataset.key]
  else if (!why.trim()) return el.previousElementSibling.focus()
  else aside[el.dataset.key] = why.trim()
  localStorage.setItem(skippedKey(), JSON.stringify(aside))
  showHome()
}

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
  // `many` lets several be ticked: the commands, which then run together
  const pick = (name, legend, options, hint = '', fallback = Object.keys(options)[0], many = false) => {
    const stored = localStorage.getItem(`prr:${name}`)
    const known = [stored, review[name]].map((value) => (many ? String(value ?? '').split(', ') : [value]).filter((one) => one in options))
    const chosen = known.find((list) => list.length) ?? [fallback]
    return `<div class="opt"><span class="lbl" id="lbl-${name}">${legend}</span><div><div class="seg" role="${many ? 'group' : 'radiogroup'}" aria-labelledby="lbl-${name}">${Object.entries(options)
      .map(([value, text]) => `<label><input type="${many ? 'checkbox' : 'radio'}" name="${name}" value="${esc(value)}" ${chosen.includes(value) ? 'checked' : ''} /><span>${esc(text)}</span></label>`)
      .join('')}</div>${hint ? `<p class="hint">${hint}</p>` : ''}</div></div>`
  }
  const launch = (label) => `<form class="launch">
    ${review.error ? `<p class="prose err" role="alert">${t('launch.error', { error: esc(review.error) })}</p>` : ''}
    ${pick('command', t('launch.command'), Object.fromEntries(options.commands.map((item) => [item.id, item.id])), options.commands.filter((item) => item.hint).map((item) => `<code>${esc(item.id)}</code>: ${esc(item.hint)}`).join(' · '), undefined, true)}
    ${pick('model', t('launch.model'), Object.fromEntries(options.models.map((name) => [name, name])))}
    ${pick('effort', t('launch.effort'), Object.fromEntries(options.efforts.map((level) => [level, level])), t('launch.effortHint'))}
    ${/* no default: where the review runs is the user's call, not the page's nor the session's */ pick('runner', t('launch.runner'), { subagent: t('launch.subagent'), session: t('launch.session') }, t('launch.runnerHint'), '')}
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
  const ranBy = review.runner === 'session' ? t('launch.session') : review.model
  const used = review.model ? ` ${t('review.used', { command: review.command, model: ranBy, effort: review.effort })}` : ''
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
           ${review.model ? `<p class="hint by-run">${t('review.runWith', { command: esc(review.command), model: esc(ranBy), effort: esc(review.effort) })}</p>` : ''}
           ${rowsHtml}
           ${bad.length ? `<details class="card"><summary><span class="tag">${plural('review.rejectedTitle', bad.length)}</span></summary>${bad.map((item) => `<div class="msg"><p class="where">${place(item)}</p><div class="body">${md(item.body)}</div><div class="uc"><p class="by"><b>${t('review.whyNot')}</b></p><div class="body">${md(item.proof)}</div></div></div>`).join('')}</details>` : ''}
           <details class="again"><summary>${t('review.again')}</summary>${launch(t('review.rerun'))}</details>`
        : `<p class="prose">${t('review.intro')}</p>
           ${launch(t('review.run'))}`
  const left = files.filter((file) => !viewed(file.path)).length
  main.innerHTML = `<section class="home">
    <div class="home-head">
      <div><h2>${esc(pr.title)}</h2>
        <p class="facts"><span>${plural('files', files.length)}</span><span>${plural('groups', groups.length)}</span><span><b class="a">+${sum('add')}</b> <b class="d">−${sum('del')}</b></span><span>${esc(pr.author)}</span><span>${left ? t('home.left', { count: left }) : t('home.allViewed')}</span></p>
</div>
      <button class="btn primary" type="button" data-act="open-group" data-g="${firstOpen}">${Object.keys(S.data.state.viewed).length ? t('home.resume') : t('home.start')} ${I.right}</button>
    </div>
    <h3>${t('home.path')}</h3>
    ${matrixHtml()}
    <p class="key"><span><i class="dot"></i>${t('legend.todo')}</span><span><i class="dot seen"></i>${t('viewed')}</span><span>${t('legend.hint')}</span></p>
    ${hotHtml()}
    ${activityHtml()}
    <h3>${t('review.title')}</h3>
    ${reviewHtml}
  </section>`
  renderGroups()
  scrollTo(0, 0)
}

// Reviews and comments others left on the PR; their threads are in the files, where they apply
function activityHtml() {
  const posts = [...S.data.reviews, ...S.data.comments.map((comment) => ({ ...comment, state: 'COMMENT' }))]
    .filter((post) => post.author?.login !== S.data.viewer)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  if (!posts.length) return ''
  return `<h3 id="activity">${t('activity.title')}</h3>
    <p class="prose">${t('activity.intro')}</p>
    <ul class="rows activity">${posts.map(postRow).join('')}</ul>`
}
// Faces come from GitHub when it gave one; a picture that does not load just goes away
function face(login) {
  const { threads, reviews, comments, avatars } = S.data
  const posts = [...threads.flatMap((thread) => thread.comments.nodes), ...reviews, ...comments]
  const url = avatars[login] ?? posts.find((post) => post.author?.login === login)?.author.avatarUrl
  return url ? `<img class="face" src="${esc(url)}" alt="" width="20" height="20" loading="lazy" onerror="this.remove()" />` : ''
}
// One post by someone else: who, what kind, when, where in the code if it is a thread comment
const postRow = (post) =>
  `<li><div><p class="where">${face(post.author?.login)}<b>${esc(post.author?.login ?? t('thread.deleted'))}</b> <span class="tag">${t(`activity.${post.state ?? 'COMMENT'}`)}</span> <time>${new Date(post.createdAt).toLocaleDateString(lang, { day: 'numeric', month: 'short' })}</time>${post.path ? ` · ${esc(post.path)}${post.line ? ` L${post.line}` : ''}` : ''}${post.comments?.totalCount ? ` · ${plural('activity.inline', post.comments.totalCount)}` : ''}</p><div class="body">${md(post.body)}</div></div><a class="btn" href="${esc(post.url)}" target="_blank" rel="noreferrer">${t('activity.open')}</a></li>`

// What others just posted stays in front of the user until they say they have seen it
const news = $('#news')
// Escape is not an answer: a browser that closes it anyway sees it come back while posts are left
news.addEventListener('close', () => $('li', news) && news.showModal())
$('button', news).addEventListener('click', () => {
  $('ul', news).replaceChildren()
  news.close()
})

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
    ${comments.map((comment) => `<div class="msg"><p class="by">${face(comment.author?.login)}<b>${esc(comment.author?.login ?? t('thread.deleted'))}</b> <time>${new Date(comment.createdAt).toLocaleDateString(lang, { day: 'numeric', month: 'short' })}</time></p><div class="body">${md(comment.body)}</div></div>`).join('')}
    <div class="acts"><button class="btn" type="button" data-act="reply">${t('thread.reply')}</button></div>
  </details></article>`)
}

// Animated sequence diagram: actors in columns, steps played one after the other.
const DIAGRAM_WHEN = { before: 'was', after: 'now' } // the colours of the use case's two columns
function diagramHtml(diagram) {
  const actors = diagram.actors ?? []
  const steps = diagram.steps ?? []
  // In the overview a step carries the number of the group that does it, in a margin on the left: a click opens the group
  const pad = steps.some((step) => step.group != null) ? 30 : 0
  const mark = (step, y) => {
    const at = S.data.groups.findIndex((group) => group.id === step.group)
    return at < 0 ? '' : `<g class="gn" style="${tint(at)}" data-act="open-group" data-g="${at}"><title>${esc(S.data.groups[at].title)}</title><circle cx="-14" cy="${y}" r="10"/><text x="-14" y="${y + 4}">${at + 1}</text></g>`
  }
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
      if (!step.to || step.to === step.from) return `<g class="st${cls}" style="--i:${index}"><circle cx="${from}" cy="${y}" r="4"/><text x="${from}" y="${y - 12}">${esc(step.label)}</text>${mark(step, y)}</g>`
      const to = x(step.to)
      const dir = to > from ? 1 : -1
      return `<g class="st${cls}" style="--i:${index}"><line pathLength="1" x1="${from}" y1="${y}" x2="${to - dir * 7}" y2="${y}"/><path class="hd" d="M${to} ${y}l${-dir * 9} -4.5v9z"/><text x="${(from + to) / 2}" y="${y - 8}">${esc(step.label)}</text>${mark(step, y)}</g>`
    })
    .join('')
  return `<figure class="dg"><figcaption><span>${DIAGRAM_WHEN[diagram.when] ? `<b class="${DIAGRAM_WHEN[diagram.when]}">${t(`usecase.${diagram.when}`)}</b> · ` : ''}${esc(diagram.title ?? t('diagram.title'))}</span><button class="link" type="button" data-act="replay">${t('diagram.replay')}</button></figcaption>
    <svg viewBox="${-pad} 0 ${col * actors.length + pad} ${height}" style="max-width:${col * actors.length + pad}px" role="img" aria-label="${esc(spoken)}">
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

const followForm = (placeholder, label, more = '') =>
  `<form class="follow"><textarea name="text" rows="1" placeholder="${placeholder}" aria-label="${label}"></textarea><div class="acts"><button class="btn tonal" type="submit">${t('send')}</button>${more}</div></form>`

function itemCard(item) {
  const question = item.kind === 'question'
  const chat = item.anchor.type === 'chat'
  const said = (text) => (text != null ? `<div class="answer"><p class="by"><b>Claude</b></p><div class="body">${md(text)}</div></div>` : `<div class="answer wait" role="status"><i class="sk"></i><span>${S.session === 'listening' || S.session === 'busy' ? t('answer.reading') : t('answer.waiting')}</span></div>`)
  const turns = item.turns ?? []
  const waiting = item.answer == null || turns.some((turn) => turn.a == null)
  // The discussion goes on as long as you like: each answer reopens an input
  const answer = !question
    ? ''
    : `${said(item.answer)}${turns.map((turn) => `<div class="answer"><p class="by"><b class="me">${t('you')}</b></p><div class="body plain">${esc(turn.q)}</div></div>${said(turn.a)}`).join('')}${
        waiting
          ? ''
          : followForm(t('follow.placeholder'), t('follow.label'), chat ? '' : `<button class="btn" type="button" data-act="to-remark" ${item.remarkPending ? 'disabled' : ''}>${t(item.remarkPending ? 'follow.remarkPending' : 'follow.toRemark')}</button>`)
      }`
  const folded = foldedIds().has(item.id)
  const replies = question ? 1 + turns.length * 2 : 0
  return h(`<article class="card item ${folded ? 'folded' : ''}" data-item="${esc(item.id)}">
    <header><button class="fold" type="button" data-act="fold-item" aria-expanded="${!folded}" aria-label="${t('item.fold')}">${I.chevron}</button><span class="tag">${question ? t('item.question') : t('item.remark')}</span><span class="where">${where(item.anchor)}</span>${replies ? `<span class="where count">${plural('item.messages', replies)}</span>` : ''}<span class="sp"></span>
      ${question ? '' : `<button class="link" type="button" data-act="edit">${t('edit')}</button>`}<button class="link" type="button" data-act="delete">${t('delete')}</button></header>
    ${question ? `<div class="body plain">${esc(item.text)}</div>` : `<div class="body">${md(item.text)}</div>`}${answer}</article>`)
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

// Discussions with the session about the whole review, where it can also be asked to act on the page.
// The last field starts a new one: the style sheet shows it once the others are folded.
function renderChat() {
  const box = $('#chat-box')
  box.replaceChildren(...S.data.state.items.filter((entry) => entry.anchor.type === 'chat').map(itemCard), h(followForm(t('chat.placeholder'), t('chat.title'))))
  box.scrollTop = box.scrollHeight
}

function refresh(anchor) {
  if (anchor.type === 'chat') return renderChat()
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
  'skip-hot': (el) => skipHot(el, el.previousElementSibling.value),
  'unskip-hot': (el) => skipHot(el),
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
    const choice = { commands: $$('[name="command"]:checked', form).map((box) => box.value), model: form.elements.model.value, effort: form.elements.effort.value, runner: form.elements.runner.value }
    if (!choice.commands.length || !choice.model || !choice.effort || !choice.runner) return toast(t('launch.missing'))
    localStorage.setItem('prr:command', choice.commands.join(', '))
    localStorage.setItem('prr:model', choice.model)
    localStorage.setItem('prr:effort', choice.effort)
    localStorage.setItem('prr:runner', choice.runner)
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
  fix: (el) => publish(el, true),
}

const chat = $('#chat')
const onAct = (event) => {
  const el = event.target.closest('[data-act]')
  if (el && acts[el.dataset.act]) acts[el.dataset.act](el, el.closest('.file'), el.dataset.act)
}
const onFollow = async (event) => {
  const form = event.target.closest('form.follow')
  if (!form) return
  event.preventDefault()
  const text = form.elements.text.value.trim()
  if (!text) return form.elements.text.focus()
  const old = S.data.state.items.find((entry) => entry.id === form.closest('[data-item]')?.dataset.item)
  // outside a discussion, it is the first message of the chat
  const item = old ?? { id: crypto.randomUUID().slice(0, 8), kind: 'question', anchor: { type: 'chat' }, text, excerpt: '' }
  const button = $('[type="submit"]', form)
  button.disabled = true // sent once, even on a double click
  try {
    await api('/api/items', old ? { id: item.id, followup: text } : item)
  } catch (err) {
    button.disabled = false
    return toast(t('error.send', { error: err.message }))
  }
  if (old) (item.turns ??= []).push({ q: text })
  else S.data.state.items.push(item)
  refresh(item.anchor)
}
const onFollowKey = (event) => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && event.target.closest('form.follow')) event.target.form.requestSubmit()
}
for (const root of [main, chat]) {
  root.addEventListener('click', onAct)
  root.addEventListener('submit', onFollow)
  root.addEventListener('keydown', onFollowKey)
}
// It stays open while the page is used, to see what it changes there
chat.addEventListener('toggle', (event) => event.newState === 'open' && $$('textarea', chat).find((area) => area.checkVisibility())?.focus())
chat.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return
  chat.hidePopover()
  $('#chat-btn').focus()
})
main.addEventListener('change', (event) => {
  if (event.target.dataset.act === 'viewed') setViewed([event.target.closest('.file').dataset.path], event.target.checked)
})
$('#groups').addEventListener('click', (event) => {
  const button = event.target.closest('.g')
  if (button) button.dataset.g === 'home' ? showHome() : button.dataset.g === 'overview' ? showOverview() : showGroup(+button.dataset.g)
})
$('#finish').addEventListener('click', () => finish())
// Everything is already saved: leaving only stops the server, the skill resumes from here
$('#quit-ok').addEventListener('click', () => api('/api/quit', {}).then(() => ($('#quit-pop').hidePopover(), setSession('down')), (err) => toast(t('error.save', { error: err.message }), { error: true })))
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
// Chat size: same gestures. It sits in the bottom right corner, so it grows from the top left one.
{
  const handle = $('#chat-size')
  const setSize = (size) => {
    if (!size) {
      localStorage.removeItem('prr:chat')
      return chat.removeAttribute('style')
    }
    const width = Math.round(Math.max(288, Math.min(size.width, innerWidth - 32)))
    const height = Math.round(Math.max(224, Math.min(size.height, innerHeight - 32)))
    chat.style.cssText = `width: ${width}px; height: ${height}px; max-height: calc(100vh - 2rem)`
    localStorage.setItem('prr:chat', JSON.stringify({ width, height }))
  }
  if (localStorage.getItem('prr:chat')) setSize(JSON.parse(localStorage.getItem('prr:chat')))
  handle.addEventListener('pointerdown', (event) => handle.setPointerCapture(event.pointerId))
  handle.addEventListener('pointermove', (event) => {
    if (!handle.hasPointerCapture(event.pointerId)) return
    const { right, bottom } = chat.getBoundingClientRect()
    setSize({ width: right - event.clientX, height: bottom - event.clientY })
  })
  handle.addEventListener('dblclick', () => setSize(null))
  handle.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: [24, 0], ArrowRight: [-24, 0], ArrowUp: [0, 24], ArrowDown: [0, -24] }[event.key]
    if (!step) return
    event.preventDefault()
    setSize({ width: chat.offsetWidth + step[0], height: chat.offsetHeight + step[1] })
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

// Time spent reading this PR, kept in this browser: it counts while the page is visible and the user is around.
const readKey = () => `prr:read:${S.data.pr.url}`
const readSeconds = () => +localStorage.getItem(readKey()) || 0
setInterval(() => S.data && !document.hidden && Date.now() - lastStir < 60e3 && localStorage.setItem(readKey(), readSeconds() + 15), 15e3)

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

function showDraft(publishedUrl, recap) {
  remember({ view: 'draft' })
  S.view = 'draft'
  renderGroups()
  updateFinish()
  const draft = S.data.state.draft
  const left = S.data.files.filter((file) => !viewed(file.path)).length
  const back = `<div class="bar-top"><button class="btn" type="button" data-act="back">${I.left} ${t('draft.back')}</button></div>`
  scrollTo(0, 0)
  if (publishedUrl || recap?.fix) {
    const stat = (count, label) => `<div><b>${count}</b><span>${label}</span></div>`
    const badges = recap ? [recap.hot && t('recap.badge.hot'), recap.files === S.data.files.length && t('recap.badge.files')].filter(Boolean) : []
    const where = S.data.pr.local ? `<code>${esc(publishedUrl)}</code>` : `<a href="${esc(publishedUrl)}" target="_blank" rel="noreferrer">${esc(publishedUrl)}</a>`
    return (main.innerHTML = `<section class="draft">${back}<h2>${t(recap?.fix ? 'draft.fixed' : 'draft.published')}</h2>
      <div class="done-panel"><p>${recap?.fix ? `${t('draft.fixedLive')}${publishedUrl ? ` ${t('draft.live')} ${where}` : ''}` : `${t('draft.live')} ${where}`}</p>
      ${
        recap
          ? `<div class="recap"><div class="stats">${stat(recap.minutes, t('recap.minutes'))}${stat(recap.questions, t('recap.questions'))}${stat(`${recap.files}/${S.data.files.length}`, t('recap.files'))}</div>
        <p class="hint">${t('recap.weeks')}</p><div class="weeks">${recap.weeks.map((count, week) => `<i class="${count > 1 ? 'more' : count ? 'some' : ''} ${week === recap.weeks.length - 1 ? 'now' : ''}" title="${plural('recap.week', count)}"></i>`).join('')}</div>
        ${badges.length ? `<p class="badges">${badges.map((text) => `<span class="pill proven">${I.check} ${text}</span>`).join('')}</p>` : ''}
        ${S.data.pr.local || recap.fix ? '' : `<a class="btn primary" href="${esc(publishedUrl)}" target="_blank" rel="noreferrer">${t('recap.open')} ${I.right}</a>`}</div>`
          : ''
      }</div></section>`)
  }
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
      .join('')}</div>${draft.suggested ? `<p class="hint">${t('draft.suggested', { verdict: verdicts[draft.suggested.verdict] })} ${inline(draft.suggested.reason)}</p>` : ''}</fieldset>
    <label class="fld"><span>${t('draft.body')}</span><textarea name="body" rows="4">${esc(draft.body)}</textarea></label>
    <h3>${draft.items.length ? plural('draft.comments', draft.items.length) : t('draft.noComments')}</h3>
    ${draft.items
      .map(
        (item) => `<article class="card d-item" data-id="${esc(item.id)}">
        <header><span class="where">${esc(label(item.anchor))}</span><span class="sp"></span><label><input type="checkbox" class="keep" ${item.drop ? '' : 'checked'} /> ${t('draft.include')}</label></header>
        ${item.excerpt ? `<pre class="excerpt">${esc(item.excerpt)}</pre>` : ''}
        <textarea rows="3" aria-label="${t('draft.comment')}">${esc(item.body)}</textarea>
        <p class="orig">${t('draft.original', { text: inline(item.original) })}</p>
        ${item.duplicate ? `<p class="dup">${face(item.duplicate.author)}${t('draft.duplicate', { author: esc(item.duplicate.author) })} <a href="${esc(item.duplicate.url)}" target="_blank" rel="noreferrer">${t('activity.open')}</a><span class="sp"></span><button class="btn" type="button" data-act="drop-dup">${t('draft.skip')}</button></p>` : ''}</article>`,
      )
      .join('')}
    <p class="sending" role="status"></p>
    <div class="row"><p class="err" role="alert"></p><span class="hint saved" role="status"></span><button class="btn" type="button" data-act="fix">${t('draft.fix')}</button><button class="btn primary" type="button" data-act="publish">${t('draft.publish')}</button></div>
    ${(() => {
      const spots = hotSpots()
      const open = spots.filter((spot) => !spot.done).length
      return spots.length ? `<p class="hint hot-left">${open ? plural('hot.left', open) : t('hot.all')}</p>` : ''
    })()}
    <details class="again"><summary>${t('draft.rewrite')}</summary>${instructionsHtml()}
      <div class="gh-actions"><button class="btn" type="button" data-act="regen">${t('draft.regen')}</button></div></details>
  </form>`
  S.draftEdited = false
  const form = $('.draft', main)
  // What Publish sends, kept in step with the form
  const sum = () => {
    const kept = $$('.d-item .keep:checked', form).length
    $('.sending', form).innerHTML = [`<b>${verdicts[form.elements.verdict.value] ?? verdicts.COMMENT}</b>`, plural('draft.comments', kept), t('draft.as', { viewer: esc(S.data.viewer), pr: S.data.pr.local ? esc(S.data.repo) : `${esc(S.data.repo)} #${S.data.pr.number}` }), left ? `<span class="warn">${plural('draft.left', left)}</span>` : ''].filter(Boolean).join(' · ')
  }
  sum()
  let timer
  form.addEventListener('submit', (event) => event.preventDefault())
  // Already said by someone else: the user confirms it should not be posted again
  form.addEventListener('click', (event) => {
    const keep = event.target.closest('[data-act="drop-dup"]')?.closest('.d-item').querySelector('.keep')
    if (!keep) return
    keep.checked = false
    keep.dispatchEvent(new Event('input', { bubbles: true }))
  })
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

// fix: the comments go to the session, which applies them to the code, instead of GitHub
async function publish(button, fix = false) {
  const error = $('.err', main)
  error.textContent = ''
  const both = $$('[data-act="publish"], [data-act="fix"]', main)
  both.forEach((el) => (el.disabled = true))
  button.textContent = t(fix ? 'draft.fixing' : 'draft.publishing')
  try {
    await saveDraft()
    const spots = hotSpots()
    const recap = { minutes: Math.round(readSeconds() / 60), questions: S.data.state.items.filter((item) => item.kind === 'question').length, files: S.data.files.filter((file) => viewed(file.path)).length, hot: spots.length > 0 && spots.every((spot) => spot.done) }
    const { url, weeks } = await api(fix ? '/api/fix' : '/api/publish', { minutes: recap.minutes })
    const sent = new Set(S.data.state.draft.items.map((item) => item.id))
    S.data.state.items.forEach((item) => sent.has(item.id) && (item.published = true))
    for (const id of sent) if (id in S.data.state.findings) S.data.state.findings[id] = 'published'
    S.data.state.draft = { status: 'none' }
    renderFab()
    // The review is sent and the server stops: the page stays on the recap, with the link to the published review
    showDraft(url, { ...recap, weeks: weeks ?? [], fix })
    partyBuddy()
  } catch (err) {
    error.textContent = t(fix ? 'draft.fixRefused' : 'draft.refused', { error: err.message })
    both.forEach((el) => (el.disabled = false))
    button.textContent = t(fix ? 'draft.fix' : 'draft.publish')
  }
}

// ---------- Startup and server events ----------

// The PR at a glance, in the side panel
function renderFacts() {
  const { repo, pr, files, threads } = S.data
  const size = (key) => files.reduce((total, file) => total + (file[key] ?? 0), 0)
  $('#pr-facts').innerHTML = [
    ['owner', esc(repo.split('/')[0])],
    ['author', face(pr.author) + esc(pr.author)],
    ['branch', t('pr.into', { head: esc(pr.head), base: esc(pr.base) })],
    ['size', `<b class="a">+${size('add')}</b> <b class="d">−${size('del')}</b> · ${plural('files', files.length)}`],
    ['state', t(`pr.state.${pr.isDraft ? 'DRAFT' : pr.state}`)],
    ...(threads.length ? [['threads', threads.length]] : []),
  ].map(([key, value]) => `<dt>${t(`pr.${key}`)}</dt><dd>${value}</dd>`).join('')
}

function listen() {
  const source = new EventSource(`/api/events?key=${KEY}`)
  let lost = false
  // The server stays up while this tab is on screen, even when no session listens (a long code review, a pause)
  const alive = () => document.visibilityState === 'visible' && api('/api/alive', {}).catch(() => {})
  setInterval(alive, 60e3)
  document.addEventListener('visibilitychange', alive)
  alive()
  // Commits arrived after the one being read: what is shown is no longer the whole PR
  const moved = () => toast(t('head.moved'), { error: true })
  if (S.data.headMoved) moved()
  source.addEventListener('head', moved)
  source.addEventListener('session', (event) => setSession(JSON.parse(event.data)))
  source.addEventListener('answer', (event) => {
    const { id, answer, turns } = JSON.parse(event.data)
    const item = S.data.state.items.find((entry) => entry.id === id)
    if (!item) return
    Object.assign(item, { answer, turns })
    refresh(item.anchor)
    if (item.anchor.type === 'chat' && !chat.matches(':popover-open')) toast(t('chat.answered'), { action: t('view'), run: () => chat.showPopover() })
  })
  // The session did what the chat asked: files marked, findings decided
  source.addEventListener('acted', (event) => {
    Object.assign(S.data.state, JSON.parse(event.data))
    if (S.view === 'home') showHome()
    if (S.view === 'review') {
      for (const card of $$('.file', main)) {
        const on = viewed(card.dataset.path)
        const box = $('[data-act="viewed"]', card)
        if (box.checked !== on) {
          box.checked = on
          setOpen(card, !on && !S.data.groups[S.group].collapsed)
        }
        card.dataset.loaded ? placeInline(card) : updateCounts(card)
      }
      updateAllLabel()
    }
    updateProgress()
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
  // Someone else posted on the PR: show it, the user decides what to do with it
  source.addEventListener('activity', (event) => {
    const { news: posts, ...fresh } = JSON.parse(event.data)
    Object.assign(S.data, fresh)
    renderFacts()
    if (S.view === 'home') showHome()
    if (S.view === 'review') $$('.file', main).forEach((card) => (card.dataset.loaded ? placeInline(card) : updateCounts(card)))
    if (!posts.length) return
    $('ul', news).insertAdjacentHTML('afterbegin', posts.map(postRow).join(''))
    if (!news.open) news.showModal()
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
  $('#quit').innerHTML = I.quit
  $('#chat-btn').innerHTML = `${I.comment} ${t('chat.title')}`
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
  $('#pr-link').textContent = pr.local ? repo : `${repo} #${pr.number}`
  if (!pr.local) $('#pr-link').href = pr.url
  // no PR: the copy that speaks of GitHub gives way to its local variant
  if (pr.local) for (const dict of Object.values(messages)) for (const key of Object.keys(dict)) if (key.endsWith('.local')) dict[key.slice(0, -6)] = dict[key]
  $('#pr-title').textContent = pr.title
  renderFacts()
  $('#viewer').innerHTML = face(S.data.viewer) + t('viewer.as', { viewer: esc(S.data.user) })
  setSession(S.data.session)
  $('#buddy').toggleAttribute('data-night', night())
  $('#buddy').toggleAttribute('data-off', off)
  $('#buddy-home').setAttribute('aria-pressed', !off)
  $('#buddy-home').addEventListener('click', () => toggleBuddy(!off))
  daunted(S.data.files.length)
  $('#reviewing').addEventListener('click', showHome)
  updateFinish()
  const firstOpen = groups.findIndex((group) => group.files.some((file) => !viewed(file.path)))
  // A review already started resumes where it was; otherwise home.
  if (Object.keys(S.data.state.viewed).length) showGroup(Math.max(firstOpen, 0))
  else showHome()
  updateProgress()
  renderChat()
  listen()
}

init()
