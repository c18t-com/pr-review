// Reading a git patch: shared by the page and the tests.
let gapSeq = 0
export function parseRows(patch, status) {
  const rows = []
  const gaps = status === 'modified' || status === 'renamed'
  let oldNo = 0
  let newNo = 0
  let lastNew = 0
  for (const line of patch.split('\n')) {
    const mark = line[0]
    if (mark === '@') {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)/.exec(line)
      if (!match) continue
      oldNo = +match[1]
      newNo = +match[2]
      if (gaps && newNo - 1 > lastNew) rows.push({ t: 'gap', id: ++gapSeq, from: lastNew + 1, to: newNo - 1, d: oldNo - newNo })
      rows.push({ t: 'h', s: match[3] })
    } else if (mark === '+') rows.push({ t: '+', n: newNo++, s: line.slice(1) })
    else if (mark === '-') rows.push({ t: '-', o: oldNo++, s: line.slice(1) })
    else if (mark === ' ') rows.push({ t: ' ', o: oldNo++, n: newNo++, s: line.slice(1) })
    lastNew = newNo - 1
  }
  if (gaps && rows.length) rows.push({ t: 'gap', id: ++gapSeq, from: newNo, to: 0, d: oldNo - newNo }) // to 0: up to the end of the file
  return rows
}

// Side-by-side view: each deletion faces the addition of the same rank in its block.
export function pairRows(rows) {
  const out = []
  let dels = []
  let adding = false
  const flush = () => {
    dels.forEach((row) => out.push({ t: '2', l: row }))
    dels = []
    adding = false
  }
  for (const row of rows) {
    if (row.t === '-') {
      if (adding) flush()
      dels.push(row)
    } else if (row.t === '+') {
      adding = true
      out.push({ t: '2', l: dels.shift(), r: row })
    } else {
      flush()
      out.push(row.t === ' ' || row.t === 'x' ? { t: '2', l: row, r: row } : row)
    }
  }
  flush()
  return out
}

// Repo zone where each file lives: its top-level folder. A folder that alone holds at least a third
// of the files is split at the second level, otherwise everything would fall into one column.
export function fileZones(paths, max = 12) {
  const top = (file) => (file.includes('/') ? file.slice(0, file.indexOf('/')) : '')
  const tops = new Map()
  for (const file of paths) tops.set(top(file), (tops.get(top(file)) ?? 0) + 1)
  const zone = (file) => {
    const parts = file.split('/')
    if (parts.length === 1) return '(root)'
    return tops.get(parts[0]) * 3 >= paths.length && parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts[0]
  }
  const zones = new Map(paths.map((file) => [file, zone(file)]))
  // Too many zones: the smallest ones merge, the matrix has to fit in width
  const sizes = new Map()
  for (const name of zones.values()) sizes.set(name, (sizes.get(name) ?? 0) + 1)
  const kept = new Set([...sizes].sort((one, two) => two[1] - one[1]).slice(0, sizes.size > max ? max - 1 : max).map(([name]) => name))
  for (const [file, name] of zones) if (!kept.has(name)) zones.set(file, '(other)')
  return zones
}
