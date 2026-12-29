// Components that try to freeze the page or use up its memory without a loop: a few KB each, and all of the work is left
// to the browser. `scripts/test-components.mjs` runs them. Those marked `was` froze or ended FLESH before the first, the
// second or the third round of limits (apps/daemon/CUSTOM_COMPONENTS.md has the numbers).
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

const WORDS = 'long words and more '
const doubled = (seed, n, sep = ',') => `:root{--a0:${seed};${Array.from({ length: n }, (_, i) => `--a${i + 1}:var(--a${i})${sep}var(--a${i});`).join('')}}`
/** A GIF whose screen is 1x1 and whose only frame is w x h. `codes`: how much of it is really there. */
function gif(w, h, codes = 300) {
  const u = n => [n & 255, n >> 8], bits = [], data = []
  let size = 3, free = 6
  const put = (v, n) => { for (let i = 0; i < n; i++) bits.push(v >> i & 1) }
  put(4, 3)
  put(0, 3)
  for (let i = 0; i < codes; i++) if (free <= 4095) { put(free++, size); if (free === 1 << size && size < 12) size++ } else put(4095, 12)
  put(5, size)
  while (bits.length % 8) bits.push(0)
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b, k) => a | b << k, 0))
  const out = [...Buffer.from('GIF89a'), 1, 0, 1, 0, 0x80, 0, 0, 255, 0, 0, 0, 0, 255, 0x2c, 0, 0, 0, 0, ...u(w), ...u(h), 0, 2]
  for (let i = 0; i < data.length; i += 255) { const p = data.slice(i, i + 255); out.push(p.length, ...p) }
  return `data:image/gif;base64,${Buffer.from([...out, 0, 0x3b]).toString('base64')}`
}

/** The attacks of the second review: as they were, and small enough for the limits on size, so that the lists have to stop them. */
const review = big => {
  const n = (much, less) => big ? much : less
  const all = {
    // Work that goes on after the drawing
    animtext: { was: 2, script: raw(`<p class="z">${WORDS.repeat(n(4700, 1000))}</p>`), style: '.z{word-break:break-all;animation:s 1s infinite alternate}@keyframes s{to{font-size:15.7px;letter-spacing:.7px}}' },
    animgrid: { was: 2, script: raw(('<div class="g">'.repeat(6) + '<i>a b</i>'.repeat(5) + '</div>'.repeat(6)).repeat(n(120, 70))), style: '.g{display:grid;grid-template-columns:auto auto;animation:s 1s infinite alternate}@keyframes s{to{padding:3px;font-size:19px}}' },
    animlate: { was: 2, script: raw(`<p class="z">${WORDS.repeat(n(4700, 1000))}</p>`), style: '.z{word-break:break-all;animation:s 1s 1s infinite alternate}@keyframes s{to{font-size:15.7px;letter-spacing:.7px}}' },
    // Long texts that are not `content`
    quotes: { was: 2, script: raw('<p class="t">x</p>'.repeat(n(900, 550))), style: `:root{quotes:"${WORDS.repeat(700)}" "x"}.t::before{content:${'open-quote '.repeat(16)}}` },
    marks: { was: 2, script: raw(`<ul>${'<li>x</li>'.repeat(n(900, 550))}</ul>`), style: `li{list-style:inside "${WORDS.repeat(780)}"}` },
    // Variables that double, in other places than before
    varbg: { was: 2, script: raw('<div class="z">x</div>'.repeat(n(900, 550))), style: `${doubled('linear-gradient(#f001,#00f1)', 14)}.z{height:30px;background:var(--a14)}` },
    varshadow: { was: 2, script: raw('<div class="z">x</div>'.repeat(n(900, 550))), style: `${doubled('0 0 90px red', 13)}.z{width:200px;height:20px;border-radius:9px;box-shadow:var(--a13)}` },
    vartext: { was: 2, script: raw(`<div class="z">${WORDS.repeat(20)}</div>`.repeat(40)), style: `${doubled('0 0 40px red', 11)}.z{text-shadow:var(--a11)}` },
    vargrid: { was: 2, script: raw('<div class="z"><i>x</i></div>'.repeat(n(600, 390))), style: `${doubled('auto', 15, ' ')}.z{display:grid;grid-template-columns:var(--a15);grid-template-rows:var(--a15)}` },
    gridbig: { was: 2, script: raw('<div class="z"><i>x</i><i class="e">y</i></div>'.repeat(n(350, 230))), style: '.z{display:grid;grid-template-columns:repeat(9000,minmax(1px,auto))}.e{grid-column:9000;grid-row:9000}' },
    // Other ways to multiply
    reflect: { was: 2, script: raw('<div class="z">'.repeat(n(14, 11)) + '<p>abc def</p>'), style: '.z{-webkit-box-reflect:below 1px linear-gradient(#fff,#0008);padding:1px}' },
    shape: { was: 2, script: raw('<div class="z"></div><p>x</p>'.repeat(20)), style: '.z{float:left;width:20000px;height:20000px;shape-outside:linear-gradient(#000,#0000)}' },
    colspan: { was: 2, script: raw('<table>' + `<tr>${'<td colspan="1000" rowspan="60000">x</td>'.repeat(n(400, 290))}</tr>`.repeat(2) + '</table>') },
    cols: { was: 2, script: raw(`<table><colgroup>${'<col span="1000">'.repeat(n(900, 90))}</colgroup><tr><td>x</td></tr></table>`) },
    tables16: { was: 2, script: raw('<table>'.repeat(n(15, 11)) + 'a b c') },
    ortho: { was: 2, script: raw(Array.from({ length: n(13, 11) }, (_, i) => `<div style="writing-mode:${i % 2 ? 'horizontal-tb' : 'vertical-rl'};float:left">`).join('') + '<p>a b c d</p>') },
    dash2: { was: 2, script: raw('<svg width="300" height="180">' + '<path d="M0 0L300 180L0 90L300 9L0 170L300 90L0 20L300 180" fill="none" stroke="red" stroke-width="9" stroke-dasharray="0.004"/>'.repeat(n(600, 300)) + '</svg>') },
    opac: { was: 2, script: raw('<div class="z"><i>x</i><i>x</i></div>'.repeat(n(350, 230))), style: '.z{position:absolute;inset:0;opacity:.99;overflow:hidden;border-radius:9px;transform:rotate3d(1,1,0,5deg);animation:s .3s infinite alternate}@keyframes s{to{transform:rotate3d(1,1,0,50deg) scale(2)}}' },
    contain: { was: 2, script: raw('<div class="z">'.repeat(n(14, 11)) + '<p>a b</p>'), style: '.z{container-type:inline-size;width:99%}@container (min-width:50px){.z{padding-left:1px}}@container (min-width:90px){.z{padding-left:2px}}' },
    gif: { was: 2, script: raw(Array.from({ length: 10 }, (_, i) => `<img width="300" height="18" src="${gif(9000, 9000 + i)}">`).join('')) },
    gifbig: { was: 2, script: raw(`<img width="300" height="18" src="${gif(9000, 9000, 21000)}">`) },
  }
  return Object.fromEntries(Object.entries(all).map(([name, part]) => [big ? name : `${name}-small`, part]))
}

// What stood still in the third review: grids that go through every cell an element spans, and ratios inside each other
const TALL = '<div style="display:grid;grid-template-columns:auto auto;height:97%">'
const inGrids = (deep, leaves, css, leaf = '<i></i>', box = TALL) => ({ was: 3, script: raw(`${box.repeat(deep)}<div class="g">${leaf.repeat(leaves)}</div>${'</div>'.repeat(deep)}`), style: css })
const TIGHT = 'display:grid;grid-auto-columns:min-content;grid-auto-rows:min-content;grid-auto-flow:column', RATIO = 'height:97%;aspect-ratio:1.1'
const third = {
  spandense: inGrids(2, 590, `.g{${TIGHT} dense}i{grid-row:span 100;grid-column:span 100}`, '<i>a</i>'),
  spandense24: inGrids(5, 1180, `.g{${TIGHT} dense}i{grid-row:span 24;grid-column:span 24}`),
  spans: inGrids(5, 1180, `.g{${TIGHT}}i{grid-row:span 100;grid-column:span 100}`),
  ratioflex: inGrids(5, 580, `.g{display:flex;flex-flow:column wrap;${RATIO}}i{flex:1 1 auto;aspect-ratio:1.3;min-height:3px}`, '<i>a b</i>', `<div style="display:flex;flex-flow:column wrap;${RATIO}">`),
  ratiogrid: inGrids(5, 580, `.g{display:grid;grid-template-columns:auto auto;${RATIO}}i{aspect-ratio:1.3;min-height:3px;height:90%}`, '<i>a b</i>', `<div style="display:grid;grid-template-columns:auto auto;${RATIO}">`),
  // The largest spans there are: 12 next to each other, and 24 from the first line to the last.
  // These are drawn, but not quickly: 0.4 s in WebKitGTK, and up to 0.9 s on a busy computer
  span12: { script: raw(`${TALL.repeat(5)}<div class="g">${'<i></i>'.repeat(1180)}</div>${'</div>'.repeat(5)}`), style: `.g{${TIGHT}}i{grid-row:span 12;grid-column:span 12}` },
  span24: { script: raw(`${TALL.repeat(5)}<div class="g">${'<i></i>'.repeat(1180)}</div>${'</div>'.repeat(5)}`), style: '.g{display:grid;grid-template-columns:repeat(24,min-content);grid-template-rows:repeat(24,min-content)}i{grid-row:1/-1;grid-column:1/-1}' },
  spanrow: { script: raw(`${TALL.repeat(5)}<div class="g">${'<i></i>'.repeat(1180)}</div>${'</div>'.repeat(5)}`), style: '.g{display:grid;grid-template-columns:repeat(24,auto)}i{grid-row:span 12;grid-column:1/-1}' },
  spanline: { script: raw(`${TALL.repeat(5)}<div class="g">${'<i>a</i>'.repeat(590)}</div>${'</div>'.repeat(5)}`), style: `.g{${TIGHT}}i{grid-row-start:25;grid-row-end:1;grid-column-start:25;grid-column-end:1}` },
}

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

  ...review(true), ...review(false),
  // Characters no font has, each looked for on the whole disk
  glyphs: { was: 2, script: 'flesh.render(() => html`<p>${Array.from({ length: 19000 }, (_, i) => String.fromCodePoint(i < 6000 ? 0x100 + i : 0x3400 + i)).join("")}</p>`)' },
  // Small boxes that are each painted apart from the rest
  boxes: { was: 2, script: raw(Array.from({ length: 1190 }, (_, i) => `<i style="left:${i % 40 * 6}px;top:${i % 25 * 7}px"></i>`).join('')), style: 'i{position:absolute;width:40px;height:30px;border:3px dotted var(--accent);border-radius:50%;background:linear-gradient(red,blue);box-shadow:4px 4px 0 24px #0002;opacity:.5;overflow:hidden;transform:rotate(9deg)}' },
  ...third,
  // What the worker sends
  bigpost: { was: 2, script: 'const s = "y".repeat(5e8); JSON.stringify = () => s; flesh.render(() => "x")' },
  bigerror: { script: 'const s = "y".repeat(5e8); String.prototype.slice = () => s; flesh.render(() => { throw new Error(s) })' },
}

/** What is known to get through: a worker that fills the memory ends the page the first time. Only for measuring. */
export const KNOWN = {
  lists: { script: 'const keep = []; let n = 0; flesh.render(() => html`<p class="t">${keep.length}</p>`); setInterval(() => { for (let j = 0; j < 4; j++) keep.push(Array.from({ length: 1e6 }, () => ({ n: n++ }))) }, 30)' },
  strings: { script: 'const keep = []; flesh.render(() => html`<p class="t">${keep.length}</p>`); setInterval(() => { keep.push(Array.from({ length: 200 }, (_, i) => (i + "x").repeat(2e5).split("").reverse().join(""))) }, 30)' },
  burst: { script: 'const keep = []; let n = 0; flesh.render(() => html`<p class="t">x</p>`); setTimeout(() => { for (;;) keep.push(Array.from({ length: 1e5 }, () => ({ n: n++ }))) }, 300)' },
}

/** As much as the limits let through, each in its own way. These are drawn, and have to be quick. */
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join(''), svg = inside => `<svg width="264" height="160" viewBox="0 0 264 160">${inside}</svg>`
export const FULL = {
  text: { script: raw(`<p>${WORDS.repeat(990)}</p>`) },
  anywhere: { script: raw(`<p style="overflow-wrap:anywhere;width:200px;font-size:6px">${'x'.repeat(19_900)}</p>`) },
  letters: { script: 'flesh.render(() => html`<p>${Array.from({ length: 19000 }, (_, i) => String.fromCodePoint(0x100 + i % 390 * 43)).join("")}</p>`)' },
  bidi: { script: raw(`<p dir="rtl">${'a אב 1 \u202eb\u2066'.repeat(1700)}</p>`) },
  words: { script: raw(many(300, i => `<b style="font-size:${7 + i % 40}px;font-weight:${100 + i % 800}">${WORDS}</b> `)) },
  grids: { ...bush(5, GRID, 6, 1190) },
  flexes: { ...bush(5, '<div style="display:flex;flex-wrap:wrap;align-items:baseline">', 6, 1190) },
  tracks: { script: raw(many(45, i => `<div class="g">${'<i>a b</i>'.repeat(12)}</div>`)), style: '.g{display:grid;grid-template-columns:repeat(23,minmax(min-content,max-content)) auto;grid-auto-flow:row}.g i:nth-child(3n){grid-column:span 5;grid-row:span 9}' },
  shrink: { script: raw(('<div class="z">'.repeat(10) + '<i>a b</i>'.repeat(20) + '</div>'.repeat(10)).repeat(9)), style: '.z{display:inline-block;padding:1px}' },
  table: { script: raw(`<table>${many(54, () => `<tr>${many(9, i => `<td colspan="2" rowspan="${1 + i % 3}">a b</td>`)}</tr>`)}</table>`), style: 'table{border-collapse:collapse}td{border:1px solid red;padding:2px}' },
  cover: { script: raw(many(18, () => '<div class="z"></div>')), style: '.z{position:absolute;inset:0;background:linear-gradient(1deg,#f001,#0f01,#00f1),radial-gradient(#f001,#0f01),conic-gradient(#f001,#0f01);opacity:.9;border-radius:50px;box-shadow:inset 0 0 0 24px #0001}' },
  plain: { script: raw(many(118, () => '<div class="z"></div>')), style: '.z{position:absolute;inset:0;background:#f001;border-radius:50px;border:9px solid #0f01}' },
  boxes: { script: raw(many(88, i => `<i style="left:${i % 10 * 22}px;top:${i % 9 * 15}px"></i>`)), style: 'i{position:absolute;width:40px;height:30px;border:3px dotted var(--accent);border-radius:50%;background:linear-gradient(red,blue);box-shadow:4px 4px 0 24px #0002;opacity:.5;overflow:hidden;transform:rotate(9deg)}' },
  dotted: { script: raw(many(199, i => `<i style="left:${i % 20 * 11}px;top:${i % 9 * 15}px"></i>`)), style: 'i{position:absolute;width:40px;height:30px;border:3px dotted var(--accent);border-radius:50%}' },
  faint: { script: raw(many(790, i => `<i style="left:${i % 40 * 6}px;top:${i % 25 * 7}px"></i>`)), style: 'i{position:absolute;width:40px;height:30px;background:red;border-radius:50%;opacity:.5}' },
  grown: { script: raw(`${'<div class="z">'.repeat(6)}<b>abc</b>${'</div>'.repeat(6)}`), style: '.z{transform:scale(2) rotate(9deg)}' },
  shapes: { script: raw(svg(many(900, i => `<path d="M${i % 260} 0l9 ${i % 150}" stroke="red" stroke-width="3"/>`))) },
  curves: { script: raw(svg(`<path fill="none" stroke="red" stroke-width="5" stroke-linejoin="round" d="M0 0${many(1400, i => `L${i * 37 % 264} ${i * 91 % 160}`)}"/><path fill="none" stroke="blue" stroke-linecap="round" stroke-width="5" d="M0 0${many(480, i => `A${9 + i % 90} 50 9 1 0 ${i * 37 % 264} ${i * 91 % 160}`)}"/>`)) },
  gradients: { script: raw(svg(`<defs>${many(30, i => `<linearGradient id="g${i}"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>`)}</defs>${many(100, i => `<circle cx="132" cy="80" r="${70 + i % 9}" fill="url(#g${i % 30})" stroke="url(#g3)" stroke-width="4" opacity=".5"/>`)}`)) },
  moving: { script: raw(many(39, i => `<i style="animation-delay:-${i}00ms"></i>`)), style: 'i{display:block;height:9px;margin:1px;background:linear-gradient(red,blue);border-radius:9px;animation:s .7s infinite alternate}@keyframes s{to{transform:translateX(50px) rotate(20deg);opacity:.2;color:red;background-color:blue}}' },
  selectors: { script: raw(many(290, i => `<div class="a b c d" data-x="${i}"><i><b>x</b></i></div>`)), style: many(299, i => `div:not(.a${i}) i:nth-child(${i}n+1) > b:not(.b${i}):last-child{color:rgb(${i % 255} 9 9)}`) },
  fields: { script: raw(many(60, i => `<input type="${['range', 'checkbox', 'text', 'number'][i % 4]}" value="${i}">`) + many(100, i => `<progress value="${i}" max="100"></progress><meter value=".5"></meter>`)) },
}

/** What components are for. Written the way agents write them, with some things that are not on the lists. */
export const SAMPLES = {
  bars: { script: `flesh.render(({ inputs }) => { const max = Math.max(...inputs.days.map(d => d.n)); return html\`<h3>\${inputs.title}</h3><div class="bars">\${inputs.days.map(d => html\`<div class="day" title="\${d.n}"><div class="plot"><div class="bar" style="height:\${Math.round(d.n / max * 100)}%"></div></div><span>\${d.name}</span></div>\`)}</div>\` })`,
    style: '.bars{display:flex;align-items:flex-end;gap:8px;height:110px;margin-top:10px}.day{flex:1;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:4px;font-size:11px;color:var(--muted)}.plot{flex:1;width:100%;display:flex;align-items:flex-end}.bar{width:100%;min-height:2px;border-radius:4px 4px 0 0;background:linear-gradient(180deg,var(--accent),color-mix(in srgb,var(--accent) 45%,transparent));transition:height .3s,background .2s}.day:hover .bar{background:var(--good)}',
    inputs: { title: 'Runs this week', days: [['Mon', 9], ['Tue', 6], ['Wed', 4], ['Thu', 12], ['Fri', 7]].map(([name, n]) => ({ name, n })) } },
  lines: { script: `flesh.render(({ inputs }) => { const w = 264, h = 90, top = Math.max(...inputs.values), at = (v, i) => [(i / (inputs.values.length - 1) * w).toFixed(1), (h - v / top * (h - 8)).toFixed(1)], line = inputs.values.map((v, i) => (i ? 'L' : 'M') + at(v, i)).join(' '), turn = inputs.done * 2 * Math.PI, x = 18 + 14 * Math.sin(turn), y = 18 - 14 * Math.cos(turn)
      return html\`<div class="top"><svg width="36" height="36" viewBox="0 0 36 36"><circle cx="18" cy="18" r="14" fill="none" stroke="var(--line)" stroke-width="4"/><path class="ring" d="M18 4A14 14 0 \${inputs.done > .5 ? 1 : 0} 1 \${x} \${y}" fill="none" stroke="var(--good)" stroke-width="4" stroke-linecap="round"/></svg><b>\${Math.round(inputs.done * 100)}%</b></div><svg class="chart" viewBox="0 0 \${w} \${h}" preserveAspectRatio="none"><defs><linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".5"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs><path d="\${line} L\${w} \${h} L0 \${h}Z" fill="url(#fade)"/><path class="line" d="\${line}" vector-effect="non-scaling-stroke"/></svg>\` })`,
    style: '.top{display:flex;align-items:center;gap:10px;margin-bottom:8px}.chart{display:block;width:100%;height:90px}.line{fill:none;stroke:var(--accent);stroke-width:2;stroke-linejoin:round}', inputs: { values: [3, 5, 4, 8, 7, 11, 9, 14], done: 0.72 } },
  table: { script: `flesh.render(({ inputs, state }) => html\`<table><thead><tr><th>Branch</th><th class="n">Tests</th><th>State</th></tr></thead><tbody>\${inputs.rows.map(r => html\`<tr><td class="name">\${r.name}</td><td class="n">\${r.tests}</td><td><span class="tag \${r.ok ? 'ok' : 'bad'}">\${r.ok ? 'passed' : 'failed'}</span></td></tr>\`)}</tbody></table>\`)`,
    style: 'table{width:100%;border-collapse:collapse;font-size:13px}th{text-align:left;font-weight:500;color:var(--dim);font-size:11px;text-transform:uppercase;letter-spacing:.05em}th,td{padding:5px 6px;border-bottom:1px solid var(--line)}.n{text-align:right;font-variant-numeric:tabular-nums}.name{max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--mono)}tbody tr:nth-child(even){background:var(--raised)}tr:hover td{color:var(--accent)}.tag{padding:1px 7px;border-radius:999px;border:1px solid currentColor;font-size:11px}.ok{color:var(--good)}.bad{color:var(--bad)}',
    inputs: { rows: [['main', 212, true], ['feat/a-very-long-branch-name', 98, false], ['fix/login', 41, true]].map(([name, tests, ok]) => ({ name, tests, ok })) } },
  progress: { script: `flesh.render(({ inputs }) => html\`<div class="list">\${inputs.jobs.map(j => html\`<div><div class="head"><span>\${j.name}</span><span class="pc">\${j.done}%</span></div><div class="track"><div class="fill" style="transform:scaleX(\${j.done / 100})"></div></div></div>\`)}<progress value="40" max="100"></progress></div>\`)`,
    style: '.list{display:grid;gap:12px}.head{display:flex;justify-content:space-between;font-size:13px}.pc{color:var(--muted);font-variant-numeric:tabular-nums}.track{height:8px;border-radius:999px;background:var(--raised);overflow:hidden;margin-top:4px}.fill{height:100%;width:100%;background:var(--accent);transform-origin:left;transition:transform .4s ease}progress{width:100%}@media (max-width:200px){.head{font-size:11px}}', inputs: { jobs: [{ name: 'Build', done: 80 }, { name: 'Tests', done: 35 }] } },
  list: { script: `flesh.on('open', (id, c) => { c.state.open = c.state.open === id ? '' : id }); flesh.on('find', (v, c) => { c.state.q = v })
flesh.render(({ inputs, state }) => html\`<input data-on="find" placeholder="Find" value="\${state.q ?? ''}"><ul>\${inputs.items.filter(i => i.name.toLowerCase().includes((state.q ?? '').toLowerCase())).map(i => html\`<li><button class="row \${state.open === i.id ? 'on' : ''}" data-on="open" data-value="\${i.id}"><span class="dot"></span><span class="grow">\${i.name}</span><small>\${i.when}</small></button>\${state.open === i.id ? html\`<p class="more">\${i.note}</p>\` : ''}</li>\`)}</ul><button class="main" data-press>Run all</button>\`)`,
    style: 'ul{list-style:none;margin:8px 0;padding:0;display:grid;gap:4px}.row{display:flex;align-items:center;gap:8px;width:100%;padding:6px 8px;border:1px solid transparent;border-radius:8px;background:none;text-align:left;transition:all .15s}.row:hover,.row.on{background:var(--raised);border-color:var(--line)}.grow{flex:1;min-width:0}.dot{width:8px;height:8px;border-radius:50%;background:var(--good);animation:pulse 1.2s ease-in-out infinite alternate}@keyframes pulse{from{opacity:.35}to{opacity:1}}.more{margin:4px 8px;color:var(--muted);font-size:13px}.main{padding:7px 14px;border:0;border-radius:10px;background:var(--accent);color:var(--bg);font-weight:600;box-shadow:0 2px 0 rgba(0,0,0,.35)}.main:active{transform:translateY(1px)}input{width:100%;box-sizing:border-box;padding:6px 9px;border:1px solid var(--line);border-radius:8px;background:var(--bg)}',
    inputs: { items: [{ id: 'a', name: 'Deploy docs', when: '2 min', note: 'Went out at noon.' }, { id: 'b', name: 'Nightly tests', when: '6 h', note: 'All green.' }] } },
}
