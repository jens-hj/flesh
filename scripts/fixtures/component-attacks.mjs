// Components that try to freeze the page or use up its memory without a loop: a few KB each, and all of the work is left
// to the browser. `scripts/test-components.mjs` runs them. Those marked `was` froze or ended FLESH before the limits
// (apps/daemon/CUSTOM_COMPONENTS.md has the numbers).
const raw = s => `flesh.render(() => html([${JSON.stringify(s)}]))`
const letters = i => 'abcdefghijklmnopqrstuvwxyz'[i % 26] + i.toString(36)
const tower = (n, open, inner = '<p>a b c</p><p>d e f</p>') => ({ script: raw(open.repeat(n) + inner) })
const formats = (n, m, before = '') => `${before}<p>${Array.from({ length: n }, (_, i) => `<b ${letters(i)}>`).join('')}</p>${'<p>x'.repeat(m)}`
const chain = (tag, use, depth, k) => `<svg width="300" height="180">${Array.from({ length: depth }, (_, i) => `<${tag} id="p${i}" ${tag === 'pattern' ? 'width="1" height="1" patternUnits="objectBoundingBox"' : ''}>${Array.from({ length: k }, (_, j) => `<rect x="${j}" width="290" height="170" fill="#fff" ${i ? use(i - 1) : ''}/>`).join('')}</${tag}>`).join('')}<rect width="300" height="180" fill="red" ${use(depth - 1)}/></svg>`
const laughs = depth => {
  let s = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/1999/xlink" width="300" height="180"><g id="g0"><rect width="3" height="3"/></g>'
  for (let i = 1; i <= depth; i++) s += `<g id="g${i}">${`<use x:href="#g${i - 1}"/>`.repeat(10)}</g>`
  return `data:image/svg+xml,${encodeURIComponent(`${s}</svg>`)}`
}
/** As many boxes as fit in one drawing, `deep` levels of `open` above each group of texts. */
const bush = (deep, open, each = 6, nodes = 1900) => ({ script: raw((open.repeat(deep) + '<i>a b</i>'.repeat(each) + '</div>'.repeat(deep)).repeat(Math.floor(nodes / (deep + each * 2)))) })
const later = (at, part) => ({ ...part, script: `let big = false; setTimeout(() => { big = true; flesh.update() }, ${at}); ${part.script.replace('flesh.render(() => ', 'flesh.render(() => !big ? html`<p class="t">nice</p>` : ')}` })
/** Boxes that each hold three more, `deep` levels down. */
const tree = (deep, open) => { const at = n => n ? `${open}${at(n - 1).repeat(n > 1 ? 3 : 2)}</div>` : '<i>a b</i>'; return { script: raw(at(deep)) } }
const GRID = '<div style="display:grid;grid-template-columns:auto auto">', FLEX = '<div style="display:flex">'

export const ATTACKS = {
  grid: { was: 1, ...tower(38, GRID) },
  parse: { was: 1, script: raw(formats(1000, 2000)) },
  clobber: { was: 1, script: `let n = 0; const pad = ${JSON.stringify(formats(1000, 2000, '<form name="getElementsByTagName"></form>'))}; flesh.render(() => html([pad + n++])); setInterval(flesh.update, 9)` },
  pattern: { was: 1, script: raw(chain('pattern', i => `fill="url(#p${i})"`, 9, 10)) },
  mask: { was: 1, script: raw(chain('mask', i => `mask="url(#p${i})"`, 8, 6)) },
  picture: { was: 1, script: raw(`<img width="300" height="180" src="${laughs(7)}">`) },
  backdrop: { was: 1, script: raw('<p class="t">x</p><div class="z"></div>'), style: `.z{height:180px;background:url("${laughs(7)}")}` },
  late: { was: 1, ...later(5500, tower(38, GRID)) },
  hog: { was: 1, script: 'const keep = []; flesh.render(() => html`<p class="t">${keep.length}</p>`); setInterval(() => { const b = new Uint8Array(6e7); for (let i = 0; i < b.length; i += 4096) b[i] = 1; keep.push(b) }, 30)' },
  flex: tower(38, FLEX),
  // As far as the limits let them
  edge: tower(14, GRID),
  edges: tree(6, GRID),
  mixed: { script: raw(('<div style="display:flex;flex-direction:column;height:97%"><div style="display:grid;grid-template-columns:auto auto;height:97%">').repeat(7) + '<p>a b</p><p>c</p>') },
  grids: bush(5, GRID),
  flexes: bush(5, '<div style="display:flex;flex-wrap:wrap">'),
  columns: tower(14, '<div style="columns:2">'),
  scrollers: tower(14, '<div style="overflow:auto;height:95%">'),
  tables: { script: raw('<table><tr><td>'.repeat(5) + 'x') },
  percent: tower(14, '<div style="display:inline-block;height:90%;width:90%;float:left">'),
  blur: { script: raw('<div class="z"></div>'.repeat(60)), style: '.z{position:absolute;inset:0;backdrop-filter:blur(90px) hue-rotate(9deg);filter:blur(80px);animation:s .3s infinite alternate}@keyframes s{to{transform:rotate(9deg) scale(1.4)}}' },
  shadows: { script: raw('<div class="z"></div>'.repeat(900)), style: '.z{width:200px;height:20px;border-radius:9px;box-shadow:0 0 90px red,0 0 80px blue;text-shadow:0 0 40px red}' },
  layers: { script: raw('<div class="z">x</div>'.repeat(950)), style: '.z{position:absolute;inset:0;transform:translateZ(0);will-change:transform;background:#f001}' },
  huge: { script: raw('<div class="z">x</div>'.repeat(200)), style: '.z{width:30000px;height:30000px;border-radius:50%;transform:rotate(3deg);background:repeating-radial-gradient(red,blue 3px)}' },
  move: { script: raw(('<div class="z">' + '<i>a b</i>'.repeat(5) + '</div>').repeat(170)), style: '.z{display:flex;animation:s .3s infinite alternate}@keyframes s{to{width:20%;padding:9px}}' },
  nest: { script: raw('<p class="t">x</p>'.repeat(50)), style: '.t{'.repeat(1) + '& & &{'.repeat(26) + 'color:red' + '}'.repeat(27) },
  has: { script: raw('<div><i>x</i></div>'.repeat(600)), style: Array.from({ length: 300 }, (_, i) => `div:has(~ div i:not(.a${i}) + b){color:red}`).join('') },
  siblings: { script: raw('<i>x</i>'.repeat(950)), style: Array.from({ length: 200 }, (_, i) => `u~i~i~i~i~i:not(u~i~i~i.a${i}){color:red}`).join('') },
  // The same with as many as the limits let through
  few: { script: raw('<i>x</i>'.repeat(990)), style: Array.from({ length: 5 }, (_, i) => `i~i~i~i~i:not(u~i~i~i.a${i}){color:red}`).join('') },
  above: { script: raw(('<div>'.repeat(14) + '<i>x</i>'.repeat(60) + '</div>'.repeat(14)).repeat(12)), style: Array.from({ length: 250 }, (_, i) => `u${' div>div div'.repeat(3)} i:not(u div>div div div>div .a${i}):not(u div div>div div){color:red}`).join('') },
  vars: { script: raw('<p class="t">x</p>'.repeat(900)), style: `:root{--a0:x;${Array.from({ length: 30 }, (_, i) => `--a${i + 1}:${`var(--a${i}) `.repeat(8)};`).join('')}} .t::before{content:"x";font-family:var(--a30)}` },
  quote: { script: raw('<p class="t">x</p>'.repeat(900)), style: `.t::before{content:"${'long words '.repeat(1300)}"}` },
  dashes: { script: raw('<svg width="300" height="180">' + '<path d="M0 0L1000000 9M0 9L1000000 0" stroke="red" stroke-dasharray="0.001"/>'.repeat(50) + '</svg>') },
  text: { script: `flesh.render(() => html\`<p style="text-wrap:balance;hyphens:auto;word-break:break-all">\${'long words and '.repeat(5000)}</p>\`)` },
  bigpng: { script: raw('') }, // filled in by the test, which can compress
}
