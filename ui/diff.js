// Lecture d'un patch git : partagé par la page et par les tests.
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
  if (gaps && rows.length) rows.push({ t: 'gap', id: ++gapSeq, from: newNo, to: 0, d: oldNo - newNo }) // to 0 : jusqu'à la fin du fichier
  return rows
}

// Vue côte à côte : chaque suppression fait face à l'ajout de même rang dans son bloc.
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
