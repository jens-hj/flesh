#!/usr/bin/env node
// What custom components may write, without a browser: node scripts/test-component-rules.mjs
// The rules let through only what is on their lists (apps/web/ui-web/embeds/component_rules.js). The attacks themselves
// run in real browsers, see scripts/test-components.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { crc32, deflateSync } from 'node:zlib'
import { LIMITS } from '../apps/web/ui-web/embeds/component_frame.js'
import { rulebook } from '../apps/web/ui-web/embeds/component_rules.js'

const R = rulebook(LIMITS), css = s => R.sheet(s).css

test('what charts, tables, progress bars, buttons and lists need comes through unchanged', () => {
  for (const line of [
    'display:grid', 'grid-template-columns:repeat(auto-fit, minmax(120px, 1fr))', 'grid-template-columns:1fr repeat(2, 40px) auto', 'grid-column:1 / span 2', 'grid-column:span 12', 'grid-column:1 / -1', 'grid-column:2 / 14', 'grid-row:25', 'grid-column-start:3', 'grid-auto-flow:column', 'gap:8px 12px', 'flex:1 1 0', 'justify-content:space-between',
    'width:calc(100% - 12px)', 'width:min(100%, 300px)', 'max-width:none', 'margin:0 auto -4px', 'padding:4px 8px', 'position:absolute', 'inset:0', 'aspect-ratio:16 / 9', 'overflow:hidden',
    'color:var(--muted)', 'color:color-mix(in srgb, var(--fg) 40%, transparent)', 'background:rgb(20 30 40 / 50%)', 'background:linear-gradient(90deg,var(--accent) 40%,transparent 0)', 'background:conic-gradient(var(--good) 70%,var(--line) 0)',
    'border:1px solid var(--line)', 'border-radius:999px', 'box-shadow:inset 0 0 0 1px var(--line)', 'opacity:0.5', 'font:600 13px/1.4 var(--mono)', 'font-size:clamp(14px, 3vw, 22px)', 'font-variant-numeric:tabular-nums',
    'letter-spacing:0.04em', 'text-transform:uppercase', 'text-overflow:ellipsis', 'white-space:nowrap', 'list-style:none', 'border-collapse:collapse', 'transform:translate(-50%,-50%) rotate(45deg)', 'transform:scaleX(0.4)',
    'transition:transform 0.3s ease', 'animation:pulse 1.2s ease-in-out infinite alternate', 'fill:var(--accent)', 'stroke-width:2', 'cursor:pointer',
  ]) {
    const [name, value] = [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1)]
    assert.equal(R.declaration(name, value).toLowerCase(), line.toLowerCase())
  }
  assert.equal(css('/* rows */ .a, .b > li:nth-child(2n+1){color:red; padding:3px 4px}@media (max-width: 300px){.a{gap:4px}}@keyframes in{from{opacity:0}to{opacity:1}}.t[data-on="x y"]:not(.off) + p{margin:0}'),
    '.a,.b > li:nth-child(2n+1){color:red;padding:3px 4px}\n@media (max-width: 300px){.a{gap:4px}}\n@keyframes in{from{opacity:0}to{opacity:1}}\n.t[data-on="x y"]:not(.off) + p{margin:0}')
})

test('what would be drawn differently is written as FLESH draws it', () => {
  assert.equal(R.declaration('box-shadow', '0 2px 12px 1px rgba(0,0,0,.4)'), 'box-shadow:0 2px 0 1px rgba(0 , 0 , 0 , 0.4)', 'shadows are flat')
  assert.equal(R.declaration('font-size', '1.5em'), 'font-size:21px', 'sizes do not multiply')
  assert.equal(R.declaration('font-family', '"Comic Sans", Inter, var(--font)'), 'font-family:var(--font)')
  assert.match(R.declaration('transition', 'all .2s'), /^transition:transform 0\.2s, opacity 0\.2s, .*stroke 0\.2s$/)
  assert.equal(R.declaration('transition', 'width .2s, background .3s'), 'transition:background-color 0.3s')
})

test('everything else is left out', () => {
  for (const line of [
    'quotes:"a" "b"', 'content:open-quote', 'content:"x"', 'shape-outside:linear-gradient(#000,#0000)', 'float:left', 'list-style:inside "long"', 'list-style-type:"long"', 'stroke-dasharray:0.004', 'text-shadow:0 0 4px red',
    'filter:blur(9px)', 'backdrop-filter:blur(9px)', 'mask:linear-gradient(#000,#000)', 'mix-blend-mode:screen', 'columns:2', 'writing-mode:vertical-rl', '-webkit-box-reflect:below 1px', '-webkit-text-security:disc', 'will-change:transform', 'position:fixed', 'position:sticky', 'overflow:auto', 'zoom:3', 'all:revert',
    '--x:red', 'background:var(--x)', 'background:var(--x, red)', 'color:var(--font)', 'background:url(#a)', 'background:url("data:image/png;base64,AAAA")', 'background:image-set("x" 1x)', 'background:repeating-linear-gradient(red, blue 1px)', 'background:element(#a)', 'background-size:1px 1px', 'width:attr(data-x px)', 'width:env(x)',
    'width:2001px', 'width:1e9px', 'width:9999999px', 'width:calc(100% * 3)', 'width:calc(1px + calc(2px))', 'width:max-content', 'width:101%', 'font-size:97px', 'font-size:calc(6em + 1px)', 'line-height:900', 'border:41px solid red', 'box-shadow:0 0 0 99px red', 'box-shadow:0 0 red,0 0 red,0 0 red',
    'grid-template-columns:repeat(9000,1px)', 'grid-template-columns:repeat(12,1px 1px 1px)', 'grid-template-columns:repeat(auto-fill,1px)', 'grid-template-columns:repeat(auto-fit,minmax(1px,1fr))', 'grid-template-columns:var(--fg)', 'grid-column:9000', 'grid-column:span 13', 'grid-row:span 100', 'grid-column:1 / 14', 'grid-row:-1 / -14', 'grid-row:auto / span 24', 'grid-column-end:span 13', 'grid-column-end:26', 'grid-row:26 / 27', 'grid-auto-flow:dense', 'grid-auto-flow:column dense', 'grid-template-areas:"a b"', 'transform:scale(3)', 'transform:translateZ(0)', 'transform:perspective(9px)',
    'transition:width 2s', 'transition:--x 1s', 'animation:a 1s,b 1s,c 1s', `background:${Array(4).fill('linear-gradient(red,blue)').join()}`, `background:linear-gradient(${Array(8).fill('red').join()})`, `margin:${' '.repeat(500)}0`, 'constructor:1', '__proto__:1', 'transform:constructor(1)',
  ]) assert.equal(R.declaration(line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1)), '', line)
  for (const rule of ['p::before{color:red}', 'p:has(b){color:red}', 'a~b{color:red}', ':is(a,b){color:red}', ':root{color:red}', 'a b c d e{color:red}', '@import "x";', '@layer x{p{color:red}}', '@font-face{font-family:x}', '@property --x{color:red}', '@container (min-width:1px){p{color:red}}', '@supports (color:red){p{color:red}}',
    '@media print and (x){p{color:red}}', '@media (max-width:9px){@media (max-width:9px){p{color:red}}}', '.a{&:hover{color:red}}', '.a:hover{width:9px;display:none;position:absolute}', 'input:checked + div{display:none}', '@keyframes x{to{width:9px;font-size:9px}}']) assert.doesNotMatch(css(rule), /[{;](color:red|width|display|position|font-size)/, rule)
  assert.equal(css('.a:hover, .b{width:9px;color:red}'), '.b{width:9px;color:red}\n.a:hover{color:red}', 'pointing at something repaints, and lays out nothing')
  const shown = 'box-shadow:0 0 0 1px red;transform:scale(1.1);opacity:1;color:red'
  assert.equal(css(`.a > .b:hover{${shown}}`), '.a > .b:hover{box-shadow:0 0 0 1px red;transform:scale(1.1);opacity:1;color:red}')
  for (const all of ['.a:hover .b', '.a:hover > .b', '.a:not(:hover) *', '.a:hover .b:first-child', '.a:focus-within + i', '.a:nth-child(2n + 1):hover i']) assert.equal(css(`${all}{${shown}}`), `${all}{opacity:1;color:red}`)
  assert.match(R.sheet('.a{color:\\72 ed}').why, /has a \\ or a </)
  assert.match(R.sheet('</style><script>').why, /has a \\ or a </)
  assert.match(R.sheet('a{color:red}'.repeat(301)).why, /more than 300 selectors/)
  assert.match(R.sheet(' '.repeat(40_001)).why, /too long/)
  assert.equal(R.inline('color:red!important;x:y;--a:1;width:9px'), 'color:red;width:9px', 'the frame has the last word')
})

test('whatever is thrown at it, only listed words come out, and soon', () => {
  const bits = ['{', '}', '(', ')', '"', "'", ';', ':', ',', '/*', '*/', '@media ', '@keyframes ', '(max-width:9px)', ' and ', '.a', '#b', ' > ', '+', '*', 'p', ':not(', ':nth-child(', '2n + 1', '[data-x="', ']', 'color', 'red', 'background', 'var(--fg)', 'var(--', 'calc(', 'linear-gradient(', '1px', '-', '9', '%', ' ', '\n', 'url(', 'content', '!important', 'width', '--x', 'e', '&', '::before', '\u0000', 'é']
  let seed = 7
  const next = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
  for (let i = 0; i < 4000; i++) {
    const s = Array.from({ length: 1 + next(60) }, () => bits[next(bits.length)]).join(''), out = css(s) ?? ''
    assert.doesNotMatch(out, /url|content|::|&|--(?!fg)|@(?!media \(|keyframes [a-z])|\\|</, s)
    assert.doesNotMatch(R.inline(s), /url|content|[{}!<\\@]|--(?!fg)/, s)
  }
  const from = performance.now()
  for (const s of ['.a'.repeat(9000), ':not('.repeat(5000), `${'a '.repeat(140)}{color:red}`, `${'.a:not(.a)'.repeat(29)}!{color:red}`.repeat(60), `${':focus'.repeat(45)}-x{color:red}`.repeat(90), '('.repeat(20_000), 'a{'.repeat(9000), '/*'.repeat(9000), `a{width:${'calc('.repeat(70)}}`, `@media ${'(max-width:9px) and '.repeat(900)}{}`,
    `a{${'color:rgb(1 1 1);'.repeat(2200)}}`, `@keyframes x{${'1%,'.repeat(9000)}{opacity:0}}`, `a{color${' '.repeat(38_000)}:red}`, `${' '.repeat(38_000)}x`]) R.sheet(s)
  for (const s of ['M0 0'.repeat(20_000), ' '.repeat(90_000)]) for (const name of ['d', 'points', 'viewBox', 'transform', 'fill', 'x']) R.attribute('path', true, name, s)
  assert.ok(performance.now() - from < 500, `${performance.now() - from} ms`)
})

test('elements and attributes have types and limits', () => {
  const given = (tag, svg, name, v) => R.attribute(tag, svg, name, v)?.[1] ?? null
  assert.deepEqual([...'td|SVG|details|select|a|iframe|form|use|x'.split('|')].map(t => R.element(t)), ['td', 'svg', '', '', '', '', '', '', ''])
  assert.deepEqual(['LINEARGRADIENT', 'svg', 'pattern', 'mask', 'use', 'a', 'div', 'image'].map(t => R.element(t, { svg: true })), ['linearGradient', '', '', '', '', '', '', ''])
  assert.equal(R.element('table', { table: true }), '')
  for (const [tag, svg, name, v, want] of [
    ['td', false, 'COLSPAN', '3', '3'], ['td', false, 'colspan', '1000', null], ['td', false, 'rowspan', '60000', null], ['col', false, 'span', '21', null], ['p', false, 'colspan', '2', null], ['p', false, 'onclick', 'x', null], ['p', false, 'title', 'hi', 'hi'],
    ['p', false, 'class', 'a b-c', 'a b-c'], ['p', false, 'style', 'width:40%;float:left', 'width:40%'], ['p', false, 'data-on', 'x', 'x'], ['input', false, 'type', 'password', null], ['input', false, 'type', 'range', 'range'], ['ol', false, 'start', '99999999', null],
    ['path', true, 'd', 'M0 0a9 9 0 1 1 3-4z', 'M0 0a9 9 0 1 1 3-4z'], ['path', true, 'd', 'url(x)', null], ['path', true, 'stroke-dasharray', '4', null], ['path', true, 'pathLength', '1', null], ['text', true, 'textLength', '9', null], ['svg', true, 'viewbox', '0 0 300 180', '0 0 300 180'], ['svg', true, 'viewBox', '0 0 0.0001 1', null],
    ['rect', true, 'width', '50%', '50%'], ['rect', true, 'width', '1e9', null], ['rect', true, 'width', '-20001', null], ['rect', true, 'fill', 'url(#g1)', 'url(#g1)'], ['rect', true, 'fill', 'url(http://x/#a)', null], ['rect', true, 'fill', 'var(--good)', 'var(--good)'], ['g', true, 'transform', 'translate(10, 20) rotate(45)', 'translate(10 20) rotate(45)'], ['g', true, 'transform', 'matrix(1 0 0 1 0 0)', null], ['g', true, 'transform', 'scale(1000)', null],
    ['rect', true, 'filter', 'url(#a)', null], ['rect', true, 'href', '#a', null], ['p', false, 'constructor', 'x', null], ['p', false, '__proto__', 'x', null],
  ]) assert.equal(given(tag, svg, name, v), want, `${tag} ${name}=${v}`)
})

test('pictures are PNG or plain JPEG, and only their needed parts are used', () => {
  const chunk = (kind, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length); b.write(kind, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b }
  const png = (w, h, ...more) => { const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), ...more, chunk('IDAT', deflateSync(Buffer.alloc((w + 1) * h))), chunk('IEND', Buffer.alloc(0))]) }
  const seg = (mark, ...bytes) => Buffer.from([255, mark, (bytes.length + 2) >> 8, bytes.length + 2 & 255, ...bytes]), size = (w, h) => [8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 17, 0]
  const jpeg = (...parts) => Buffer.concat([Buffer.from([255, 0xD8]), ...parts, Buffer.from([255, 0xD9])]), scan = Buffer.concat([seg(0xDA, 1, 1, 0, 0, 63, 0), Buffer.from([1, 2, 255, 0, 3])])
  const pixels = (b, kind = 'png') => { const p = R.picture(`data:image/${kind};base64,${b.toString('base64')}`); return p.url ? p.pixels : 0 }
  assert.equal(pixels(png(30, 20)), 600)
  assert.equal(pixels(png(30, 20, chunk('iCCP', Buffer.alloc(500)))), 600)
  assert.equal(pixels(png(30, 20, chunk('acTL', Buffer.alloc(8)))), 0, 'moving')
  assert.equal(pixels(png(30, 0)), 0)
  assert.equal(pixels(png(2000, 2000)), 0, 'too large')
  assert.equal(pixels(jpeg(seg(0xC0, ...size(40, 20)), scan), 'jpeg'), 800)
  assert.equal(pixels(jpeg(seg(0xC2, ...size(40, 20)), scan), 'jpeg'), 0, 'progressive')
  assert.equal(pixels(jpeg(seg(0xC0, ...size(4, 2)), seg(0xC0, ...size(9000, 9000)), scan), 'jpeg'), 0, 'two sizes')
  assert.equal(pixels(jpeg(seg(0xC0, ...size(40, 0)), scan), 'jpeg'), 0, 'its height comes later')
  assert.equal(pixels(Buffer.concat([Buffer.from('GIF89a'), Buffer.from([1, 0, 1, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, 40, 35, 40, 35, 0])]), 'gif'), 0)
  assert.equal(R.picture('data:image/svg+xml,<svg/>').url, '')
  assert.equal(R.picture('https://example.com/x.png').url, '')
})
