// The demo: the real page, with the server and the agent played here in the browser on a made-up PR.
// Nothing is sent anywhere and nothing is kept: a reload starts the review again.
;(() => {
  const real = window.fetch.bind(window)
  // French like the page (its `?lang`, else the browser), with the made-up PR written in the same language
  const french = (new URLSearchParams(location.search).get('lang') ?? navigator.language).startsWith('fr')
  const loaded = real(french ? 'data.fr.json' : 'data.json').then((res) => res.json())
  const say = (english, inFrench) => (french ? inFrench : english)
  const AGENT = say(
    'This is a demo, so no agent is listening. In a real review, yours answers here from the code, with a concrete use case, and you can keep asking.',
    'C’est une démo, aucun agent n’écoute. Dans une vraie review, le tien répond ici à partir du code, avec un cas concret, et tu peux continuer à le questionner.',
  )
  const WEEKS = [0, 1, 0, 2, 1, 1, 0, 2, 1, 3, 2, 3]
  // What the agent would write from the notes of the made-up review
  const COMMENTS = {
    r1a2b3c4: say(
      'issue (blocking): `save` is no longer awaited.\n\nThe order can be confirmed to the customer without being stored: await it and use its result.',
      'issue (blocking): `save` n’est plus attendu.\n\nLa commande peut être confirmée au client sans être enregistrée : attends-le et utilise son résultat.',
    ),
    r2a2b3c4: say(
      'suggestion: stop polling after a while.\n\nIf the webhook never comes, the page waits forever. A timeout with a message would let the customer act.',
      'suggestion: arrêter d’interroger au bout d’un moment.\n\nSi le webhook n’arrive jamais, la page attend sans fin. Un délai maximum avec un message laisserait le client agir.',
    ),
    r3a2b3c4: say('praise: the split between opening, webhook and resume is easy to follow.', 'praise: le découpage entre ouverture, webhook et reprise est facile à suivre.'),
    '64e5b0c393f8': say(
      'issue (blocking): a payment event delivered twice is handled twice.\n\nThe wallet is credited and the order placed a second time. Storing the event id before crediting would stop it.',
      'issue (blocking): un événement de paiement reçu deux fois est traité deux fois.\n\nLe portefeuille est crédité et la commande passée une seconde fois. Enregistrer l’identifiant de l’événement avant de créditer l’empêcherait.',
    ),
    '5997b746e141': say(
      'issue: a resumed order can ask for a second payment that nobody sees.\n\n`resumeOrder` drops any result other than `confirmed`.',
      'issue: une commande reprise peut demander un second paiement que personne ne voit.\n\n`resumeOrder` laisse tomber tout résultat autre que `confirmed`.',
    ),
  }

  // Opened full screen, the demo needs a way back to the landing page it comes from; framed in it, it does not
  const landing = french ? '../fr/' : '../'
  if (window.top === window)
    document.addEventListener('DOMContentLoaded', () => {
      document.querySelector('header.pr').insertAdjacentHTML('afterbegin', `<a href="${landing}" style="display: block; margin-bottom: 0.75rem; font-weight: 600">← ${say('Back to pr-review', 'Retour à pr-review')}</a>`)
    })

  const pages = []
  const tell = (type, payload, delay = 1400) => setTimeout(() => pages.forEach((page) => page.fire(type, payload)), delay)
  window.EventSource = class {
    handlers = {}
    constructor() {
      // The page resumes a started review in its first unread group. A visitor has not started anything: they land
      // on the home screen. The page opens this stream right after drawing, so the switch happens before it shows.
      if (!pages.length) {
        document.querySelector('#groups [data-g="home"]')?.click()
        // a click made by a script leaves a focus ring a visitor did not ask for; the page sets it once drawn
        setTimeout(() => document.activeElement?.blur())
      }
      pages.push(this)
      setTimeout(() => this.fire('session', 'listening'))
    }
    addEventListener(type, handler) {
      ;(this.handlers[type] ??= []).push(handler)
    }
    fire(type, payload) {
      for (const handler of this.handlers[type] ?? []) handler({ data: JSON.stringify(payload) })
    }
    close() {}
  }

  let items // notes and questions, as the server would keep them
  let decisions
  const routes = {
    'GET /api/review': (query, body, data) => data.review,
    'GET /api/diff': (query, body, data) => data.diffs[query.get('path')],
    'GET /api/context': (query, body, data) => {
      const lines = data.files[query.get('path')]
      const total = lines.at(-1) === '' ? lines.length - 1 : lines.length
      const start = Math.max(1, +query.get('start') || 1)
      const end = Math.min(total, +query.get('end') || total)
      return { start, lines: lines.slice(start - 1, end), total }
    },
    'POST /api/items': (query, body) => {
      const item = items.get(body.id)
      if (body.deleted) items.delete(body.id)
      else if (item && body.followup != null) {
        ;(item.turns ??= []).push({ q: body.followup, a: AGENT })
        tell('answer', { id: item.id, answer: item.answer, turns: item.turns })
      } else if (item && body.toRemark)
        tell('remark', { from: item.id, item: put({ id: crypto.randomUUID().slice(0, 8), kind: 'remark', anchor: item.anchor, text: say(`About "${item.text}": in a real review, the agent sums the discussion up here as one remark for the author.`, `Sur « ${item.text} » : dans une vraie review, l’agent résume ici la discussion en une remarque pour l’auteur.`), excerpt: item.excerpt }) })
      else if (item) item.text = body.text
      else if (put(body).kind === 'question') tell('answer', { id: body.id, answer: (body.answer = AGENT), turns: [] })
      return {}
    },
    'POST /api/finding': (query, body) => {
      if (body.decision) decisions[body.id] = body.decision === 'keep' ? 'keep' : 'dismiss'
      else delete decisions[body.id]
      return {}
    },
    'POST /api/code-review': (query, body, data) => {
      tell('review', data.review.review, 2500)
      return { ...data.review.review, ...body, status: 'pending', findings: [] }
    },
    'POST /api/config': (query, body, data) => data.review.reviewOptions,
    'POST /api/finish': (query, body, data) => {
      const { findings, reviews } = data.review
      const notes = [...items.values()].filter((item) => item.kind === 'remark').map((item) => ({ id: item.id, anchor: item.anchor, original: item.text, excerpt: item.excerpt }))
      const kept = findings.filter((item) => decisions[item.id] === 'keep').map((item) => ({ id: item.id, anchor: { type: 'line', path: item.path, line: item.line, side: item.side }, original: item.body, excerpt: item.match ?? '' }))
      const drafted = [...notes, ...kept].map((item) => ({ ...item, body: COMMENTS[item.id] ?? `note: ${item.original}` }))
      // the first note repeats what a reviewer already said: the page asks before posting it again
      const said = reviews.find((review) => review.state === 'CHANGES_REQUESTED')
      const repeat = drafted.find((item) => item.id === 'r1a2b3c4')
      if (said && repeat) repeat.duplicate = { url: said.url, author: said.author.login }
      const blocking = drafted.filter((item) => item.body.startsWith('issue (blocking)')).length
      const suggested = { verdict: blocking ? 'REQUEST_CHANGES' : 'COMMENT', reason: blocking ? say(`${blocking} blocking issue(s) to fix before merging.`, `${blocking} problème(s) bloquant(s) à corriger avant de fusionner.`) : say('Nothing blocking.', 'Rien de bloquant.') }
      tell('draft', { status: 'ready', verdict: suggested.verdict, suggested, body: say('The flow is clear and well split. The points below are what I would settle before merging.', 'Le parcours est clair et bien découpé. Les points ci-dessous sont ceux que je réglerais avant de fusionner.'), items: drafted }, 1800)
      return { status: 'pending' }
    },
    // leaving the review leaves the demo
    'POST /api/quit': () => {
      if (window.top === window) setTimeout(() => location.assign(landing), 600)
      return {}
    },
    'POST /api/publish': (query, body, data) => ({ url: data.review.pr.url, weeks: WEEKS }),
  }
  const put = (item) => (items.set(item.id, item), item)

  window.fetch = async (route, init = {}) => {
    if (typeof route !== 'string' || !route.startsWith('/api/')) return real(route, init)
    const data = await loaded
    items ??= new Map(data.review.state.items.map((item) => [item.id, item]))
    decisions ??= { ...data.review.state.findings }
    const url = new URL(route, location.origin)
    // viewed files, draft edits and leaving need no answer: the page already shows them
    const answer = routes[`${init.method ?? 'GET'} ${url.pathname}`]?.(url.searchParams, init.body ? JSON.parse(init.body) : {}, data) ?? {}
    return typeof answer === 'string' ? new Response(answer, { headers: { 'content-type': 'text/plain' } }) : Response.json(answer)
  }
})()
