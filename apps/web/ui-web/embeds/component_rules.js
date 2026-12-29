// What a custom component may ask the browser for (design: apps/daemon/CUSTOM_COMPONENTS.md).
// Everything is a list of what is allowed. CSS, attributes and pictures are read here, and only what was understood is
// written out again: the browser never sees a character that this file did not put there on purpose. Whatever is not on
// a list is left out without a word; the guide for agents says what is on them.
//
// `rulebook` is sent into the frame as text, so it may use nothing from outside itself. It needs no page either: the
// tests call it in Node.

export function rulebook(L) {
  'use strict'
  const words = s => new Set(s.split(' '))
  const THEME = words('fg muted dim bg card raised line accent good warn bad font display mono'), FONTS = words('font display mono')

  // ---- Values. A value becomes a list of tokens; anything else in it makes it unreadable, and then it is left out
  const TOKEN = /\s+|(#[0-9a-f]{3,8})(?![\w-])|([+-]?(?:\d{1,6}(?:\.\d{1,8})?|\.\d{1,8}))([a-z]+|%)?(?![\w.%])|var\(\s*--([a-z]+)\s*(?:,[^()]*(?:\([^()]*\))?[^()]*)?\)|(-?[a-z][a-z0-9-]{0,40})(\()?|([,/+*)-])|"[^"\n]{0,80}"|'[^'\n]{0,80}'/y
  function read(text) {
    if (text.length > L.value) return null
    const s = text.toLowerCase(), top = [], open = [top]
    let gap = true
    for (TOKEN.lastIndex = 0; TOKEN.lastIndex < s.length;) {
      const m = TOKEN.exec(s)
      if (!m) return null
      const list = open[open.length - 1], put = token => { token.gap = gap; gap = false; list.push(token) }
      if (m[1]) put({ hash: m[1] })
      else if (m[2]) put({ n: +m[2], unit: m[3] ?? '' })
      else if (m[4]) { if (!THEME.has(m[4])) return null; put({ own: m[4] }) }
      else if (m[6]) { if (open.length > 3) return null; const args = []; put({ call: m[5], args }); open.push(args); gap = true }
      else if (m[5]) put({ word: m[5] })
      else if (m[7] === ')') { if (open.length < 2) return null; open.pop(); gap = false }
      else if (m[7]) { put({ sign: m[7] }); gap = false }
      else if (/^["']/.test(m[0])) put({ quoted: true })
      else gap = true
    }
    return open.length === 1 && top.length ? top : null
  }
  /** Cuts a list at one sign. */
  const cut = (list, sign) => {
    const out = [[]]
    for (const t of list) if (t.sign === sign) out.push([]); else out[out.length - 1].push(t)
    return out
  }
  // A check takes one token, or a list of them, and gives back the text to write, or null
  const is = names => { const set = words(names); return t => set.has(t.word) ? t.word : null }
  const any = (...checks) => t => { for (const check of checks) { const out = check(t); if (out !== null) return out } return null }
  const some = (most, ...checks) => { const check = any(...checks); return list => {
    if (!list.length || list.length > most) return null
    const out = list.map(check)
    return out.includes(null) ? null : out.join(' ')
  } }
  const parts = (most, check, between = ',') => list => {
    const out = cut(list, between).map(check)
    return out.length > most || out.includes(null) ? null : out.join(between)
  }
  const number = (lo, hi) => t => t.unit === '' && t.n >= lo && t.n <= hi ? String(t.n) : null
  const whole = (lo, hi) => t => Number.isInteger(t.n) ? number(lo, hi)(t) : null
  const measure = (units, lo, hi) => t => t.unit in units && t.n * units[t.unit] >= lo && t.n * units[t.unit] <= hi ? `${t.n}${t.unit}` : null
  const angle = any(measure({ deg: 1, rad: 57.3, turn: 360 }, -3600, 3600), number(0, 0)), time = measure({ s: 1000, ms: 1 }, -60_000, 60_000)

  /** A length, also as calc() with + and - or a part of one, min(), max() and clamp(). None of them makes it longer. */
  const length = (lo, hi, units = null) => {
    const plain = units ? any(measure(units, lo, hi), number(0, 0)) : any(measure({ px: 1, em: 14, rem: 16, ch: 8 }, lo, hi), measure({ '%': 1, vw: 1, vh: 1 }, lo < 0 ? -100 : 0, 100), number(0, 0))
    const sum = list => {
      let out = '', due = true
      if (list.length > 11) return null
      for (let i = 0; i < list.length; i++) {
        const t = list[i], next = list[i + 1]
        if (due) { const v = plain(t); if (v === null) return null; out += v; due = false }
        else if (t.sign === '+' || t.sign === '-') { if (!t.gap || !next?.gap) return null; out += ` ${t.sign} `; due = true }
        else if (t.sign === '/' && next?.unit === '' && next.n >= 1 && next.n <= 1000) { out += ` / ${next.n}`; i++ }
        else if (t.sign === '*' && next?.unit === '' && next.n >= 0 && next.n <= 1) { out += ` * ${next.n}`; i++ }
        else return null
      }
      return due ? null : out
    }
    return t => {
      if (!t.call) return plain(t)
      const args = cut(t.args, ',').map(sum)
      const fits = t.call === 'calc' ? args.length === 1 : t.call === 'clamp' ? args.length === 3 : (t.call === 'min' || t.call === 'max') && args.length < 5
      return fits && !args.includes(null) ? `${t.call}(${args.join(', ')})` : null
    }
  }

  const NAMED = words('transparent currentcolor aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen')
  const SPACES = words('rgb rgba hsl hsla hwb lab lch oklab oklch')
  const amount = any(number(-1000, 1000), measure({ '%': 1 }, 0, 100), measure({ deg: 1 }, -3600, 3600), is('none'), t => t.sign === '/' || t.sign === ',' ? t.sign : null)
  const plainColour = t => {
    if (t.hash) return t.hash
    if (t.own) return FONTS.has(t.own) ? null : `var(--${t.own})`
    if (NAMED.has(t.word)) return t.word
    return SPACES.has(t.call) ? (v => v && `${t.call}(${v})`)(some(9, amount)(t.args)) : null
  }
  const colour = t => {
    if (t.call !== 'color-mix') return plainColour(t)
    const [how, ...mixed] = cut(t.args, ',')
    const space = some(2, is('in srgb srgb-linear hsl hwb lab lch oklab oklch'))(how), two = mixed.map(some(2, plainColour, measure({ '%': 1 }, 0, 100)))
    return space && two.length === 2 && !two.includes(null) ? `color-mix(${space}, ${two.join(', ')})` : null
  }
  const stop = some(4, colour, angle, length(-400, 2000), is('to top right bottom left at center from circle ellipse closest-side closest-corner farthest-side farthest-corner'))
  const gradient = t => {
    if (!/^(linear|radial|conic)-gradient$/.test(t.call ?? '')) return null
    const list = parts(7, stop)(t.args)
    return list && `${t.call}(${list})`
  }

  // ---- Properties: name -> check of the whole list of tokens
  const P = new Map(), put = (names, ...checks) => { for (const name of names.split(' ')) P.set(name, checks.length === 1 && checks[0].whole ? checks[0].whole : some(1, ...checks)) }
  const all = whole => ({ whole }) // sees the list itself
  const size = length(0, 2000), gap = length(0, 200), side = length(-200, 200)
  put('display', is('none block inline inline-block flex inline-flex grid inline-grid'))
  put('box-sizing', is('content-box border-box'))
  put('width height min-width min-height max-width max-height', size, is('auto none'))
  put('aspect-ratio', all(list => { const v = cut(list, '/').map(some(1, number(0.01, 1000))); return v.length < 3 && !v.includes(null) && list.length !== 2 ? v.join(' / ') : null }))
  put('margin', all(some(4, side, is('auto'))))
  put('margin-top margin-right margin-bottom margin-left', side, is('auto'))
  put('margin-inline margin-block', all(some(2, side, is('auto'))))
  put('padding', all(some(4, gap)))
  put('padding-top padding-right padding-bottom padding-left', gap)
  put('padding-inline padding-block gap border-spacing', all(some(2, gap)))
  put('row-gap column-gap', gap)
  put('position', is('static relative absolute'))
  put('inset', all(some(4, length(-2000, 2000), is('auto'))))
  put('top right bottom left', length(-2000, 2000), is('auto'))
  put('z-index', whole(-100, 1000), is('auto'))
  put('overflow overflow-x overflow-y', is('visible hidden clip'))
  put('visibility', is('visible hidden collapse'))
  put('opacity fill-opacity stroke-opacity stop-opacity', number(0, 1), measure({ '%': 1 }, 0, 100))
  // Boxes in rows and grids
  put('flex-direction', is('row row-reverse column column-reverse'))
  put('flex-wrap', is('nowrap wrap wrap-reverse'))
  put('flex-flow', all(some(2, is('row row-reverse column column-reverse nowrap wrap wrap-reverse'))))
  put('flex', all(some(3, number(0, 1000), size, is('auto none'))))
  put('flex-grow flex-shrink', number(0, 1000))
  put('flex-basis', size, is('auto'))
  put('order', whole(-1000, 1000))
  put('align-items align-self align-content justify-content justify-items justify-self', is('normal auto stretch center start end flex-start flex-end left right baseline space-between space-around space-evenly'))
  put('place-items place-content place-self', all(some(2, is('normal auto stretch center start end flex-start flex-end baseline space-between space-around space-evenly'))))
  put('grid-auto-flow', all(some(2, is('row column'))))
  const track = any(size, measure({ fr: 1 }, 0, 100), is('auto min-content max-content')), tracks = L.tracks
  const minmax = t => { if (t.call !== 'minmax') return null; const v = cut(t.args, ',').map(some(1, track)); return v.length === 2 && !v.includes(null) ? `minmax(${v.join(', ')})` : null }
  put('grid-template-columns grid-template-rows', all(list => {
    let count = 0
    const out = list.map(t => {
      if (t.call !== 'repeat') { count++; return any(track, minmax)(t) }
      const [times, what, more] = cut(t.args, ',')
      if (times.length !== 1 || !what || more) return null
      if (times[0].word === 'auto-fit' || times[0].word === 'auto-fill') { // as many as there is room for, so each needs a width
        const low = what[0]?.call === 'minmax' ? what[0].args[0] : null
        count += 2
        return what.length === 1 && low?.unit === 'px' && low.n >= 40 && what[0].args[2]?.unit === 'fr' && minmax(what[0]) ? `repeat(${times[0].word}, ${minmax(what[0])})` : null
      }
      const n = whole(1, tracks)(times[0]), each = some(tracks, track, minmax)(what)
      count += n * what.length
      return n && each && `repeat(${n}, ${each})`
    })
    return count > tracks || out.includes(null) || (list.length === 1 && list[0].word === 'none') ? null : out.join(' ')
  }))
  put('grid-auto-columns grid-auto-rows', track, minmax)
  // `span 3`, or a line. The browser works through each cell that an element spans, so there are no more lines than a grid
  // of the most columns has, and two of them counted from the same side are not further apart than a span may be
  const line = list => {
    if (list.length === 1) return any(whole(-tracks - 1, tracks + 1), is('auto'))(list[0])
    const n = list.length === 2 && list[0].word === 'span' ? whole(1, L.gridSpan)(list[1]) : null
    return n && `span ${n}`
  }
  put('grid-column grid-row', all(list => {
    const out = cut(list, '/').map(line), [from, to] = out.map(Number)
    return out.length > 2 || out.includes(null) || (from * to > 0 && Math.abs(to - from) > L.gridSpan) ? null : out.join(' / ')
  }))
  put('grid-column-start grid-column-end grid-row-start grid-row-end', all(line))
  // Paint
  const LINES = 'none solid dashed dotted double', thick = length(0, 40)
  put('color background-color caret-color outline-color text-decoration-color border-top-color border-right-color border-bottom-color border-left-color stop-color', colour)
  put('accent-color', colour, is('auto'))
  put('border-color', all(some(4, colour)))
  put('background', all(list => list.length === 1 && list[0].word === 'none' ? 'none' : parts(L.layers, some(1, gradient, colour))(list)))
  P.set('background-image', P.get('background'))
  put('border border-top border-right border-bottom border-left border-inline border-block outline', all(some(3, thick, is(LINES), colour)))
  put('border-width', all(some(4, thick)))
  put('border-style', all(some(4, is(LINES))))
  put('border-top-width border-right-width border-bottom-width border-left-width outline-width outline-offset stroke-width', thick, number(0, 1000))
  put('border-top-style border-right-style border-bottom-style border-left-style outline-style', is(LINES))
  put('border-radius', all(some(4, length(0, 2000), measure({ px: 1 }, 0, 9999))))
  put('border-top-left-radius border-top-right-radius border-bottom-right-radius border-bottom-left-radius', length(0, 2000))
  put('border-collapse', is('collapse separate'))
  put('caption-side', is('top bottom'))
  put('table-layout', is('auto fixed'))
  // FLESH has flat shadows only, so what would be the blur becomes 0. That is also the part that takes long to draw
  const shade = length(-24, 24)
  put('box-shadow', all(list => list.length === 1 && list[0].word === 'none' ? 'none' : parts(2, one => {
    const tone = one.filter(t => colour(t)), inset = one.filter(t => t.word === 'inset'), at = one.filter(t => !tone.includes(t) && !inset.includes(t)).map(shade)
    if (tone.length > 1 || inset.length > 1 || at.length < 2 || at.length > 4 || at.includes(null)) return null
    return [inset.length ? 'inset' : '', at[0], at[1], '0', at[3] ?? '0', tone[0] ? colour(tone[0]) : ''].filter(Boolean).join(' ')
  })(list)))
  // Text. A font size above that of its parent would multiply level by level, so it counts from the usual 14 pixels
  const flat = t => (t.unit === 'em' || t.unit === '%') && t.n > (t.unit === 'em' ? 1 : 100) ? { n: Math.round(t.n * (t.unit === 'em' ? 14 : 0.14) * 100) / 100, unit: 'px' } : t
  const typeSize = t => t.call ? length(0, 96, { px: 1, rem: 16, vw: 5, vh: 5 })(t) : any(measure({ px: 1, em: 14, rem: 16, '%': 0.14, vw: 5, vh: 5 }, 0, 96), number(0, 0), is('x-small small medium large x-large xx-large smaller'))(flat(t))
  const leading = any(number(0, 4), measure({ px: 1 }, 0, 150), is('normal')), weight = any(whole(1, 1000), is('normal bold bolder lighter'))
  const family = list => { // only what is there already; asking for others makes the browser search the disk
    const out = cut(list, ',').map(one => one.length !== 1 ? null : FONTS.has(one[0].own) ? `var(--${one[0].own})` : is('serif sans-serif monospace system-ui ui-monospace')(one[0])).filter(Boolean)
    return out.length ? out.slice(0, 4).join(', ') : null
  }
  put('font-size', typeSize)
  put('font-weight', weight)
  put('font-style', is('normal italic oblique'))
  put('font-family', all(family))
  put('font-variant-numeric', all(some(3, is('normal tabular-nums lining-nums slashed-zero proportional-nums'))))
  put('font-variant', all(some(2, is('normal small-caps tabular-nums'))))
  put('font', all(list => {
    const at = list.findIndex(t => typeSize(t) !== null && !(t.unit === '' && t.n > 0))
    if (at < 0) return null
    const before = at ? some(3, weight, is('normal italic small-caps'))(list.slice(0, at)) : ''
    const line = list[at + 1]?.sign === '/' ? list[at + 2] && leading(list[at + 2]) : '', rest = family(list.slice(at + (line === '' ? 1 : 3)))
    return before === null || line === null || line === undefined || !rest ? null : `${before} ${typeSize(list[at])}${line && `/${line}`} ${rest}`.trim()
  }))
  put('line-height', leading)
  put('letter-spacing word-spacing', length(-4, 20), is('normal'))
  put('text-align', is('left right center start end justify'))
  put('text-transform', is('none uppercase lowercase capitalize'))
  put('text-decoration text-decoration-line', all(some(4, is('none underline overline line-through solid dotted dashed'), colour, length(0, 10))))
  put('text-underline-offset', length(-10, 20), is('auto'))
  put('text-overflow', is('clip ellipsis'))
  put('text-indent', side)
  put('white-space', is('normal nowrap pre pre-wrap pre-line'))
  put('overflow-wrap word-wrap', is('normal break-word anywhere'))
  put('vertical-align', is('baseline top middle bottom sub super text-top text-bottom'), side)
  put('list-style list-style-type', all(some(2, is('none disc circle square decimal inside outside'))))
  put('list-style-position', is('inside outside'))
  // The rest
  put('cursor', is('auto default pointer text help grab grabbing not-allowed move crosshair wait progress'))
  put('pointer-events', is('auto none'))
  put('user-select -webkit-user-select', is('auto none text'))
  put('appearance -webkit-appearance', is('auto none'))
  put('object-fit', is('contain cover fill none scale-down'))
  put('fill stroke', colour, is('none'))
  put('stroke-linecap', is('butt round square'))
  put('stroke-linejoin', is('miter round bevel'))
  put('fill-rule', is('nonzero evenodd'))
  put('text-anchor', is('start middle end'))
  put('dominant-baseline', is('auto middle central hanging alphabetic'))
  put('transform-box', is('fill-box view-box border-box'))
  put('transform-origin', all(some(2, length(-2000, 2000), is('left right top bottom center'))))
  const shift = length(-2000, 2000), grow = number(-2, 2), MOVES = new Map([['translate', [2, shift]], ['translatex', [1, shift]], ['translatey', [1, shift]], ['scale', [2, grow]], ['scalex', [1, grow]], ['scaley', [1, grow]], ['rotate', [1, angle]]])
  put('transform', all(some(4, is('none'), t => {
    const [most, check] = MOVES.get(t.call) ?? []
    const v = most && parts(most, some(1, check))(t.args)
    return v ? `${t.call}(${v})` : null
  })))
  // Motion: only what a browser can move without laying out or painting everything again, and colours
  const MOVING = words('transform opacity color background-color border-color fill stroke')
  // What may change by itself while the user points at something: nothing that needs a new layout, because how much a
  // drawing covers is measured when it is drawn. All that is inside of it may change colours only, and show or hide
  const TINT = words('opacity visibility color background-color border-color border-top-color border-right-color border-bottom-color border-left-color text-decoration-color fill stroke cursor')
  const PAINT = words('transform opacity visibility color background-color background border-color border-top-color border-right-color border-bottom-color border-left-color outline outline-color outline-width outline-style outline-offset text-decoration text-decoration-line text-decoration-color box-shadow fill fill-opacity stroke stroke-opacity cursor accent-color')
  const pace = any(is('linear ease ease-in ease-out ease-in-out step-start step-end'), t => {
    if (t.call === 'cubic-bezier') return (v => v && cut(t.args, ',').length === 4 ? `cubic-bezier(${v})` : null)(parts(4, some(1, number(-3, 3)))(t.args))
    return t.call === 'steps' ? (v => v && `steps(${v})`)(parts(2, some(1, whole(1, 100), is('start end')))(t.args)) : null
  })
  put('transition', all(list => {
    if (list.length === 1 && list[0].word === 'none') return 'none'
    const MEANS = { all: [...MOVING], background: ['background-color'], border: ['border-color'] }, out = new Set()
    for (const one of cut(list, ',')) {
      const what = one.filter(t => t.word && !pace(t)), how = one.filter(t => !what.includes(t)), when = some(3, time, pace)(how)
      if (what.length > 1 || when === null) return null
      const word = what[0]?.word ?? 'all'
      for (const name of MOVING.has(word) ? [word] : Object.hasOwn(MEANS, word) ? MEANS[word] : []) out.add(`${name} ${when}`)
    }
    return out.size && out.size <= 16 ? [...out].join(', ') : null
  }))
  const NAME = /^[a-z][a-z0-9-]{0,40}$/, name = t => NAME.test(t.word ?? '') ? t.word : null
  put('animation', all(parts(2, some(8, time, pace, number(0, 1000), name))))
  put('animation-delay animation-duration', all(parts(2, some(1, time))))
  put('animation-play-state', is('running paused'))

  /** One declaration, written out again, or "". */
  function declaration(name, value) {
    const check = P.get(name)
    if (!check) return ''
    const list = read(value)
    const out = !list ? null : list.length === 1 && (list[0].word === 'inherit' || list[0].word === 'initial') ? list[0].word : check(list)
    return out === null || out === undefined ? '' : `${name}:${out}`
  }
  // Cuts at `sign`, but not inside quotes, brackets or braces. A block ends its piece as well
  function pieces(s, sign, most) {
    const out = []
    let from = 0, deep = 0, quote = ''
    for (let i = 0; i < s.length; i++) {
      const c = s[i]
      if (quote) { if (c === quote || c === '\n') quote = '' } else if (c === '"' || c === "'") quote = c
      else if (c === '(' || c === '[' || c === '{') deep++
      else if (c === ')' || c === ']' || c === '}') { deep = Math.max(0, deep - 1); if (c === '}' && !deep) { out.push(s.slice(from, i + 1)); from = i + 1 } } else if (c === sign && !deep) { out.push(s.slice(from, i)); from = i + 1 }
      if (out.length > most) return out.slice(0, most)
    }
    out.push(s.slice(from))
    return out
  }
  function declarations(s, only = null) {
    const out = []
    for (const one of pieces(s, ';', 100)) {
      const m = /^\s*(-?[a-z][a-z-]{1,40})\s*:([^{}!]+)(!\s*important\s*)?$/i.exec(one), name = m?.[1].toLowerCase()
      if (!m || (only && !only.has(name))) continue
      const text = declaration(name, m[2].trim())
      if (text) out.push(m[3] && only !== MOVING ? `${text}!important` : text)
    }
    return out
  }
  const BAD = /[\\<\0]/, bare = s => s.replace(/\/\*[\s\S]*?(\*\/|$)/g, ' ')

  /** The content of a `style` attribute. It takes no `!`, because a layer of FLESH's own must be able to win. */
  const styles = new Map() // the same few texts come back in every drawing
  function inline(text) {
    if (text.length > L.inline || BAD.test(text)) return ''
    if (!styles.has(text)) {
      if (styles.size > 2000) styles.clear()
      styles.set(text, declarations(bare(text).replace(/!\s*important/gi, '')).join(';'))
    }
    return styles.get(text)
  }

  // ---- The style sheet
  const TYPE = '(?:[a-z][a-z0-9]{0,14}|\\*)', TAIL = '(?:[.#][a-z_-][\\w-]{0,60}|\\[(?:data|aria)-[a-z0-9-]{1,40}(?:="[\\w .:/-]{0,60}"|=\'[\\w .:/-]{0,60}\'|=[\\w-]{1,60})?\\])'
  const STATE = ':(?:hover|active|focus|focus-visible|focus-within|first-child|last-child|only-child|disabled|checked|empty|nth-child\\((?:odd|even|\\d{1,4}|-?\\d{0,3}n(?:\\s*[+-]\\s*\\d{1,3})?)\\))'
  const COMPOUND = `(?:${TYPE}(?:${TAIL}|${STATE}|:not\\((?:${TYPE}|${TAIL}|${STATE})\\)){0,6}|(?:${TAIL}|${STATE}|:not\\((?:${TYPE}|${TAIL}|${STATE})\\)){1,6})`
  const SELECTOR = new RegExp(`^${COMPOUND}(?:(?:\\s*[>+]\\s*|\\s+)${COMPOUND}){0,${L.compounds - 1}}$`, 'i')
  const MEDIA = /^(?:\((?:(?:min|max)-(?:width|height)\s*:\s*\d{1,4}px|prefers-reduced-motion(?:\s*:\s*(?:reduce|no-preference))?|prefers-color-scheme\s*:\s*(?:dark|light)|hover\s*:\s*(?:hover|none))\)(?:\s+and\s+(?=\()|$)){1,4}$/i
  const LIVELY = /:(hover|active|focus|checked)/i
  // True if it means the element itself, not something inside of it or next to it
  const atEnd = x => { const alone = x.replace(/\([^)]*\)/g, m => LIVELY.test(m) ? ':hover' : ''); return !LIVELY.test(alone.replace(/[^\s>+]+$/, '')) }
  function sheet(text) {
    text = String(text)
    if (text.length > L.sheet) return { why: 'Its style sheet is too long' }
    if (BAD.test(text)) return { why: 'Its style sheet has a \\ or a < in it' }
    let selectors = 0, frames = 0, long = false
    const rules = (s, deep) => {
      const out = []
      for (const one of pieces(s, ';', 2000)) {
        const at = one.indexOf('{')
        if (at < 0 || !one.endsWith('}')) continue
        const head = one.slice(0, at).trim().replace(/\s+/g, ' '), body = one.slice(at + 1, -1), rule = /^@([a-z-]+) ?(.*)$/i.exec(head)
        if (rule) {
          const what = rule[1].toLowerCase()
          if (what === 'media' && !deep && MEDIA.test(rule[2])) out.push(`@media ${rule[2]}{${rules(body, 1)}}`)
          if (what === 'keyframes' && !deep && NAME.test(rule[2].toLowerCase()) && ++frames <= 20) {
            const steps = pieces(body, ';', 20).map(step => /^\s*((?:(?:from|to|\d{1,3}(?:\.\d{1,3})?%)\s*,?\s*){1,10})\{([^{}]*)\}$/i.exec(step)).filter(Boolean)
            out.push(`@keyframes ${rule[2].toLowerCase()}{${steps.map(([, when, how]) => `${when.trim().replace(/,$/, '')}{${declarations(how, MOVING).join(';')}}`).join('')}}`)
          }
          continue
        }
        const chosen = pieces(head, ',', L.selectors).map(x => x.trim()).filter(x => x.length < 300 && SELECTOR.test(x))
        if ((selectors += chosen.length) > L.selectors) { long = true; return '' }
        for (const [list, only] of [[chosen.filter(x => !LIVELY.test(x)), null], [chosen.filter(x => LIVELY.test(x) && atEnd(x)), PAINT], [chosen.filter(x => LIVELY.test(x) && !atEnd(x)), TINT]]) {
          const inside = list.length ? declarations(body, only).join(';') : ''
          if (inside) out.push(`${list.join(',')}{${inside}}`)
        }
      }
      return out.join('\n')
    }
    const css = rules(bare(text), 0)
    return long ? { why: `Its style sheet has more than ${L.selectors} selectors` } : { css }
  }

  // ---- Elements and their attributes
  // No select, date or colour field: their lists open outside the card
  const TAGS = words('div span p br hr h1 h2 h3 h4 h5 h6 b strong i em u s small sub sup code pre kbd samp blockquote ul ol li dl dt dd table caption thead tbody tfoot tr th td colgroup col figure figcaption img section article header footer main aside nav button input textarea label progress meter output fieldset legend time mark abbr wbr')
  // No pattern, mask, clipPath or use: inside each other they multiply
  const SHAPES = words('svg g path rect circle ellipse line polyline polygon text tspan defs linearGradient radialGradient stop title desc')
  const cased = new Map()
  const matches = pattern => v => pattern.test(v) ? v : null
  const value = check => v => { const list = read(v); const out = list && check(list); return out ?? null }
  const N = (lo, hi) => v => /^\s*[+-]?(\d{1,7}(\.\d{0,12})?|\.\d{1,12})\s*$/.test(v) && +v >= lo && +v <= hi ? String(+v) : null
  const I = (lo, hi) => v => /^\s*[+-]?\d{1,6}\s*$/.test(v) && +v >= lo && +v <= hi ? String(+v) : null
  const upTo = most => v => v.length <= most ? v : null
  const flag = () => ''
  const one = names => { const set = words(names); return v => set.has(v) ? v : null }
  const FAR = 20_000, far = N(-FAR, FAR), near = v => /%\s*$/.test(v) ? (n => n === null ? null : `${n}%`)(N(-400, 400)(v.replace(/%\s*$/, ''))) : N(-FAR, FAR)(v.replace(/px\s*$/, ''))
  const link = v => { const m = /^\s*url\(\s*["']?#([\w-]{1,60})["']?\s*\)\s*$/i.exec(v); return m ? `url(#${m[1]})` : null }
  const paint = v => link(v) ?? value(some(1, colour, is('none')))(v)
  const turns = v => { // transform of a shape: numbers without units
    if (v.length > 200) return null
    const out = []
    const rest = v.replace(/\s*(translate|scale|rotate)\(\s*([^()]*?)\s*\)\s*,?/g, (_, what, inside) => {
      const list = inside.split(/\s*,\s*|\s+/).map(what === 'scale' ? N(-100, 100) : far)
      out.push(list.length > (what === 'rotate' ? 3 : 2) || list.includes(null) ? null : `${what}(${list.join(' ')})`)
      return ''
    })
    return rest.trim() || !out.length || out.length > 4 || out.includes(null) ? null : out.join(' ')
  }
  const ANY = { class: matches(/^[\w\s-]{0,300}$/), id: matches(/^[\w-]{1,80}$/), style: v => inline(v) || null, role: matches(/^[a-z ]{1,40}$/), tabindex: one('0 -1'), hidden: flag, dir: one('ltr rtl auto'), lang: matches(/^[a-z-]{1,20}$/i) }
  const shut = { disabled: flag }, spans = { colspan: I(1, L.span), rowspan: I(1, L.span) }
  const typed = { placeholder: upTo(200), name: upTo(80), disabled: flag, readonly: flag, maxlength: I(0, 2000) }
  const OWN = {
    img: { src: v => picture(v).url || null, alt: upTo(300), width: I(0, 2000), height: I(0, 2000) },
    td: spans, th: { ...spans, scope: one('col row') }, col: { span: I(1, L.span) }, ol: { start: I(-9999, 9999), reversed: flag, type: one('1 a A i I') }, li: { value: I(-9999, 9999) },
    input: { ...typed, type: one('text number range checkbox radio search'), value: upTo(2000), checked: flag, min: upTo(20), max: upTo(20), step: upTo(20) },
    textarea: { ...typed, rows: I(1, 60), cols: I(1, 200) }, button: shut, fieldset: shut,
    progress: { value: far, max: far }, meter: { value: far, min: far, max: far, low: far, high: far, optimum: far }, time: { datetime: upTo(40) }, label: { for: upTo(80) },
  }
  const SVG_OWN = {
    viewBox: v => { const list = v.trim().split(/\s*,\s*|\s+/).map(far); return list.length === 4 && !list.includes(null) && +list[2] >= 1 && +list[3] >= 1 ? list.join(' ') : null },
    preserveAspectRatio: matches(/^(none|x(Min|Mid|Max)Y(Min|Mid|Max)( (meet|slice))?)$/), d: matches(/^[MmLlHhVvCcSsQqTtAaZz\d\s,.eE+-]*$/), points: matches(/^[\d\s,.eE+-]*$/),
    ...Object.fromEntries('width height x y x1 y1 x2 y2 cx cy r rx ry fx fy dx dy offset'.split(' ').map(k => [k, near])),
    transform: turns, gradientUnits: one('userSpaceOnUse objectBoundingBox'),
    fill: paint, stroke: paint, 'stop-color': value(some(1, colour)),
    ...Object.fromEntries('opacity fill-opacity stroke-opacity stop-opacity'.split(' ').map(k => [k, N(0, 1)])),
    'fill-rule': one('nonzero evenodd'), 'stroke-width': v => N(0, 2000)(v.replace(/px\s*$/, '')), 'stroke-linecap': one('butt round square'), 'stroke-linejoin': one('miter round bevel'),
    'text-anchor': one('start middle end'), 'dominant-baseline': one('auto middle central hanging alphabetic'), 'font-size': v => N(0, 2000)(v.replace(/px\s*$/, '')), 'font-weight': value(some(1, weight)),
    'font-family': value(family), 'letter-spacing': N(-100, 100), 'vector-effect': one('none non-scaling-stroke'),
  }
  for (const known of [...Object.keys(SVG_OWN), ...SHAPES]) cased.set(known.toLowerCase(), known) // HTML may write viewbox
  const has = (o, key) => Object.hasOwn(o, key) ? o[key] : null

  /** The element that `tag` may become there, or "". A drawing holds no drawing, and a table no table. */
  function element(tag, { svg = false, table = false } = {}) {
    const low = tag.toLowerCase(), shape = cased.get(low) ?? ''
    if (svg) return low !== 'svg' && SHAPES.has(shape) ? shape : ''
    return low === 'svg' || (TAGS.has(low) && !(table && low === 'table')) ? low : ''
  }
  /** The attribute to set, as [name, value], or null. */
  function attribute(tag, svg, key, text) {
    const low = key.toLowerCase(), name = low === 'title' ? 'aria-label' : svg ? cased.get(low) ?? low : low // a tooltip would lie outside the card
    const check = has(ANY, name) ?? (/^(aria|data)-[a-z0-9-]{1,40}$/.test(name) ? upTo(L.attribute) : has(svg ? SVG_OWN : has(OWN, tag) ?? {}, name))
    const out = check ? check(text) : null
    return out === null || out === undefined ? null : [name, String(out)]
  }

  // ---- Pictures: PNG and JPEG, taken apart and put together again from the parts that are needed to show them. No GIF
  // or WebP: a frame in those can be far larger than the picture says it is, and they can move
  const pictures = new Map() // data: address -> { url, pixels }
  const at = (b, i, n) => { let v = 0; for (let k = 0; k < n; k++) v = v * 256 + (b[i + k] ?? 0); return v }
  function png(b) {
    if (at(b, 0, 4) !== 0x89504E47 || at(b, 4, 4) !== 0x0D0A1A0A) return null
    const out = [b.subarray(0, 8)]
    let size = null
    for (let i = 8; i + 12 <= b.length;) {
      const long = at(b, i, 4), kind = String.fromCharCode(...b.subarray(i + 4, i + 8)), end = i + 12 + long
      if (end > b.length || (kind === 'IHDR') !== (i === 8) || (kind === 'IHDR' && long !== 13)) return null
      if (kind === 'IHDR') size = [at(b, i + 8, 4), at(b, i + 12, 4)]
      if (kind === 'acTL' || kind === 'fcTL' || kind === 'fdAT') return null
      if (kind === 'IHDR' || kind === 'PLTE' || kind === 'tRNS' || kind === 'IDAT' || kind === 'IEND') out.push(b.subarray(i, end))
      if (kind === 'IEND') return { type: 'image/png', size, bytes: out }
      i = end
    }
    return null
  }
  function jpeg(b) {
    if (b[0] !== 255 || b[1] !== 0xD8) return null
    const out = [b.subarray(0, 2)]
    let size = null, scans = 0
    for (let i = 2; i + 4 <= b.length;) {
      const mark = b[i + 1]
      if (b[i] !== 255) return null
      if (mark === 255) { i++; continue }
      if (mark === 0xD9) break
      const end = i + 2 + at(b, i + 2, 2)
      if (at(b, i + 2, 2) < 2 || end > b.length) return null
      if (mark === 0xC0 || mark === 0xC1) { if (size) return null; size = [at(b, i + 7, 2), at(b, i + 5, 2)]; out.push(b.subarray(i, end)); i = end; continue }
      if (mark === 0xC4 || mark === 0xDB || mark === 0xDD || mark === 0xE0 || mark === 0xEE) { out.push(b.subarray(i, end)); i = end; continue }
      if (mark !== 0xDA) { if ((mark > 0xE0 && mark < 0xF0) || mark === 0xFE) { i = end; continue } return null } // notes are left out, all other kinds refused
      if (!size || ++scans > 4) return null
      let to = end
      while (to < b.length && !(b[to] === 255 && b[to + 1] !== 0 && !(b[to + 1] >= 0xD0 && b[to + 1] <= 0xD7))) to++
      out.push(b.subarray(i, to))
      i = to
    }
    return scans ? { type: 'image/jpeg', size, bytes: [...out, Uint8Array.of(255, 0xD9)] } : null
  }
  function picture(src) {
    if (pictures.has(src)) return pictures.get(src)
    let out = { url: '', pixels: 0 }
    const [, data] = /^data:image\/(?:png|jpeg|jpg);base64,([a-z0-9+/=\s]*)$/i.exec(src) ?? []
    try {
      const bytes = Uint8Array.from(atob(data ?? ''), c => c.charCodeAt(0)), found = png(bytes) ?? jpeg(bytes), pixels = found ? found.size[0] * found.size[1] : 0
      if (pixels > 0) out = { url: pixels > L.pixels ? '' : URL.createObjectURL(new Blob(found.bytes, { type: found.type })), pixels }
    } catch {}
    pictures.set(src, out)
    return out
  }
  /** Lets go of all pictures that are not in this set of addresses. */
  function keep(used) { for (const [src, { url }] of pictures) if (!used.has(src)) { if (url) URL.revokeObjectURL(url); pictures.delete(src) } }

  return { sheet, inline, declaration, element, attribute, picture, keep }
}
