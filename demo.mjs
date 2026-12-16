// Copies the page into docs/demo, where GitHub Pages serves it on a made-up PR that demo.js plays in the browser.
// Run it after any change in ui/: `node demo.mjs`. The test suite fails when the copy is behind.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const here = (file) => fileURLToPath(new URL(file, import.meta.url))
export function demoFiles() {
  const copies = ['app.js', 'app.css', 'diff.js', 'i18n.js', 'md.js', 'hljs.min.js'].map((name) => [name, fs.readFileSync(here(`ui/${name}`), 'utf8')])
  // served from a folder, not from the root, and with the stand-in server loaded before the page
  const index = fs.readFileSync(here('ui/index.html'), 'utf8').replaceAll('href="/', 'href="').replaceAll('src="/', 'src="').replace('<script src="hljs.min.js">', '<script src="demo.js"></script>\n    <script src="hljs.min.js">')
  return [...copies, ['index.html', index]]
}

if (process.argv[1] === here('demo.mjs')) for (const [name, content] of demoFiles()) fs.writeFileSync(here(`docs/demo/${name}`), content)
