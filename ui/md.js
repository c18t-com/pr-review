// Markdown as agents and GitHub users write it, to HTML. The text may come from strangers: everything is escaped
// first, HTML shows as text, and only http(s) addresses become links.
// shortcut: no footnotes, images or reference links, they show as text or as a link; take a library if they matter.
export const esc = (text) => String(text ?? '').replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char])

export function inline(text) {
  // What is final (code, escaped characters, tags with an address) leaves the text until the end, so no rule rewrites it
  const kept = []
  const keep = (html) => `\0${kept.push(html) - 1}\0`
  const link = (url, label) => keep(`<a href="${url}" target="_blank" rel="noreferrer">`) + label + keep('</a>')
  return esc(String(text ?? '').replaceAll('\0', ''))
    .replace(/(?<!`)(`+)(?!`)([\s\S]+?)(?<!`)\1(?!`)/g, (all, ticks, code) => keep(`<code>${ticks.length > 1 ? code.trim() : code}</code>`))
    .replace(/\\([\\`*_{}[\]()#+\-.!|~])/g, (all, char) => keep(char))
    .replace(/&lt;(https?:\/\/[^\s\0]+?)&gt;/g, (all, url) => link(url, keep(url)))
    // an address inside the repository cannot be opened from here: its label stays, the path on hover
    .replace(/(?<!\w)!?\[([^\][]+)\]\(([^\s()\0]+(?:\([^\s()\0]*\)[^\s()\0]*)*)(?:\s+&quot;[^\n]*?&quot;)?\)/g, (all, label, url) => (/^https?:\/\//i.test(url) ? link(url, label) : `${keep(`<span title="${url}">`)}${label}${keep('</span>')}`))
    .replace(/(?<=^|[\s(])https?:\/\/[^\s\0]*[^\s\0.,;:!?)*_]/g, (url) => link(url, keep(url)))
    .replace(/\*\*\*(?=\S)([^*]+?)(?<=\S)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(?=\S)((?:[^*]|\*(?!\*))+?)(?<=\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(?<![\w*])\*(?=[^\s*])([^*]+?)(?<=\S)\*(?![\w*])/g, '<em>$1</em>')
    .replace(/(?<!\w)_(?=[^\s_])([^_]+?)(?<=\S)_(?!\w)/g, '<em>$1</em>')
    .replace(/~~(?=\S)([^~]+?)(?<=\S)~~/g, '<del>$1</del>')
    .replace(/ *\n/g, '<br>')
    .replace(/\0(\d+)\0/g, (all, index) => kept[index])
}

const FENCE = /^( *)(`{3,}|~{3,})[^`]*$/
const HEADING = /^ {0,3}(#{1,6}) +(.+?)(?: +#+)? *$/
const RULE = /^ {0,3}([-*_])(?: *\1){2,} *$/
const QUOTE = /^ {0,3}> ?/
const ITEM = /^( *)([-*+]|\d{1,9}[.)])(?: +(.*)|)$/
const COLUMNS = /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/

const indentOf = (line) => line.search(/\S|$/)
const cells = (line) => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll('\\|', '|'))
const isTable = (lines, at) => lines[at].includes('|') && !!lines[at + 1]?.includes('-') && COLUMNS.test(lines[at + 1]) && cells(lines[at]).length === cells(lines[at + 1]).length
// What ends the paragraph above it without a blank line; a number does only as 1, "2024. A year" is text
const starts = (lines, at) => FENCE.test(lines[at]) || HEADING.test(lines[at]) || RULE.test(lines[at]) || QUOTE.test(lines[at]) || /^ *(?:[-*+]|1[.)]) +\S/.test(lines[at]) || isTable(lines, at)

function blocks(lines, depth = 0) {
  if (depth > 12) return `<p>${inline(lines.join('\n'))}</p>` // a pile of ">>>>" must not exhaust the stack
  let html = ''
  let at = 0
  while (at < lines.length) {
    const line = lines[at]
    let match
    if (!line.trim()) at++
    else if ((match = line.match(FENCE))) {
      const [, indent, fence] = match
      const code = []
      const closes = (text) => text.trim().length >= fence.length && !text.trim().replaceAll(fence[0], '')
      // a block left open, as in an answer cut short, runs to the end
      for (at++; at < lines.length && !closes(lines[at]); at++) code.push(lines[at].slice(Math.min(indent.length, indentOf(lines[at]))))
      at++
      html += `<pre class="md"><code>${esc(code.join('\n'))}</code></pre>`
    } else if ((match = line.match(HEADING))) {
      html += `<h${match[1].length < 3 ? 4 : 5} class="md">${inline(match[2])}</h${match[1].length < 3 ? 4 : 5}>`
      at++
    } else if (RULE.test(line)) {
      html += '<hr class="md">'
      at++
    } else if (QUOTE.test(line)) {
      const quoted = []
      for (; at < lines.length && QUOTE.test(lines[at]); at++) quoted.push(lines[at].replace(QUOTE, ''))
      html += `<blockquote class="md">${blocks(quoted, depth + 1)}</blockquote>`
    } else if (isTable(lines, at)) {
      const head = cells(line)
      const align = cells(lines[at + 1]).map((cell) => (cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'right') : ''))
      const row = (tag, values) => `<tr>${head.map((name, index) => `<${tag}${align[index] ? ` style="text-align:${align[index]}"` : ''}>${inline(values[index] ?? '')}</${tag}>`).join('')}</tr>`
      const rows = []
      for (at += 2; at < lines.length && lines[at].includes('|'); at++) rows.push(row('td', cells(lines[at])))
      html += `<div class="md table"><table><thead>${row('th', head)}</thead><tbody>${rows.join('')}</tbody></table></div>`
    } else if ((match = line.match(ITEM))) {
      const base = match[1].length
      const ordered = /\d/.test(match[2])
      const items = []
      for (; at < lines.length; at++) {
        const text = lines[at]
        const next = !RULE.test(text) && text.match(ITEM)
        if (next && next[1].length < base + 2) {
          if (next[1].length < base || /\d/.test(next[2]) !== ordered) break
          items.push([next[3] ?? ''])
        } else if (!text.trim()) {
          // a blank line stays in the list when what follows is still part of it
          const after = lines.slice(at).find((one) => one.trim())
          if (!after || (indentOf(after) < base + 2 && !ITEM.test(after))) break
          items.at(-1).push('')
        } else if (indentOf(text) >= base + 2) items.at(-1).push(text.slice(Math.min(indentOf(text), next ? base + 2 : base + match[2].length + 1)))
        else if (lines[at - 1].trim() && !starts(lines, at)) items.at(-1).push(text.trim())
        else break
      }
      const tag = ordered ? 'ol' : 'ul'
      const first = ordered && parseInt(match[2], 10)
      html += `<${tag} class="md"${ordered && first !== 1 ? ` start="${first}"` : ''}>${items
        .map(([text, ...rest]) => `<li class="md">${blocks([text.replace(/^\[ \] /, '☐ ').replace(/^\[x\] /i, '☑ '), ...rest], depth + 1)}</li>`)
        .join('')}</${tag}>`
    } else {
      const text = [line.trim()]
      for (at++; at < lines.length && lines[at].trim() && !starts(lines, at); at++) text.push(lines[at].trim())
      html += `<p>${inline(text.join('\n'))}</p>`
    }
  }
  return html
}

export const md = (src) => blocks(String(src ?? '').replace(/\r\n?/g, '\n').replace(/^\t+/gm, (tabs) => '    '.repeat(tabs.length)).split('\n'))
