// Blood-aware ink for exposed text in the Flesh Light theme: black on paper, bone where
// dark blood runs behind it, split where both contrast equally.
//
// Each [data-ink-group] gets one small WebGL layer that redraws its [data-ink] text at
// device resolution. blood_fluid.js streams it the dye behind the text, and both share the
// same color shader, so the cut follows the visible blood. The DOM text stays in place
// (transparent) for selection, find-in-page and screen readers.
import { BLOOD_COLOR_GLSL, VERT_SRC, compileShader, linkProgram } from './blood_fluid.js?v=8'

const PAD = 6 // room for the wordmark's offset plate and glyph overhang
const SCROLL_MARGIN = 48 // extra dye around the text, so a scroll step has data to cut with

// Glyph texture channels: r = text, g = wordmark offset plate, b = wordmark tone
const INK_FRAG = `#version 300 es
precision highp float;
out vec4 outColor;
uniform sampler2D uGlyphs;
uniform vec2 uSize;   // layer, device px
uniform vec4 uMap;    // viewport uv: origin.xy, per device px.zw
${BLOOD_COLOR_GLSL}
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

void main() {
  vec3 g = texture(uGlyphs, vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y) / uSize).rgb;
  // Theme ink and bone for the wordmark; the full range keeps small text above 4.5:1 at the cut
  bool display = g.b > 0.0;
  vec3 ink = display ? vec3(0.0902, 0.0745, 0.0784) : vec3(0.0);
  vec3 bone = display ? vec3(0.9804, 0.9647, 0.9412) : vec3(1.0);
  float y = dot(srgbToLinear(bloodColor(uMap.xy + gl_FragCoord.xy * uMap.zw)), LUMA);
  float cut = sqrt((dot(srgbToLinear(ink), LUMA) + 0.05) * (dot(srgbToLinear(bone), LUMA) + 0.05)) - 0.05;
  float aa = max(fwidth(y), 0.0005);
  vec3 tone = mix(bone, ink, smoothstep(cut - aa, cut + aa, y));
  float plate = g.g * 0.36 * (1.0 - g.r);
  outColor = vec4(tone * g.r + vec3(0.6078, 0.1059, 0.1882) * plate, g.r + plate);
}
`

// Draw text where the DOM laid it out, so wrapping, kerning and tracking match.
function drawText(ctx, el, box, color, dy = 0) {
  ctx.fillStyle = color
  const range = document.createRange()
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const style = getComputedStyle(node.parentElement)
    ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    const tracked = parseFloat(style.letterSpacing) > 0
    for (const match of node.data.matchAll(tracked ? /\S/g : /\S+/g)) {
      range.setStart(node, match.index)
      range.setEnd(node, match.index + match[0].length)
      const r = range.getBoundingClientRect()
      if (!r.width) continue
      const m = ctx.measureText(match[0])
      const ascent = m.fontBoundingBoxAscent
      const top = r.top + (r.height - ascent - m.fontBoundingBoxDescent) / 2
      ctx.fillText(match[0], r.left - box.left + PAD, top + ascent - box.top + PAD + dy)
    }
    if (style.textDecorationLine.includes('underline')) {
      range.selectNodeContents(node)
      for (const r of range.getClientRects()) {
        ctx.fillRect(r.left - box.left + PAD, r.bottom - box.top + PAD - 1, r.width, 1)
      }
    }
  }
}

function createLayer(group) {
  const canvas = document.createElement('canvas')
  canvas.className = 'ink-layer'
  canvas.setAttribute('aria-hidden', 'true')
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, stencil: false })
  if (!gl) throw new Error('no WebGL2 context for text')
  const { program, uniforms: u } = linkProgram(gl, compileShader(gl, gl.VERTEX_SHADER, VERT_SRC), INK_FRAG)
  gl.useProgram(program)
  gl.bindVertexArray(gl.createVertexArray())
  const texture = (unit) => {
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR)
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE)
  }
  texture(0)
  texture(1)
  gl.uniform1i(u.uDye, 0)
  gl.uniform1i(u.uGlyphs, 1)
  gl.uniform1i(u.uLightMode, 1)

  const texts = group.matches('[data-ink]') ? [group] : Array.from(group.querySelectorAll('[data-ink]'))
  let dyeSize = 0
  let bounds = null // text extent relative to the group

  function layout() {
    const dpr = window.devicePixelRatio || 1
    const box = group.getBoundingClientRect()
    const w = Math.ceil((box.width + PAD * 2) * dpr)
    const h = Math.ceil((box.height + PAD * 2) * dpr)
    const rects = texts.map((el) => el.getBoundingClientRect())
    bounds = {
      left: Math.min(...rects.map((r) => r.left)) - box.left,
      right: Math.max(...rects.map((r) => r.right)) - box.left,
      top: Math.min(...rects.map((r) => r.top)) - box.top,
      bottom: Math.max(...rects.map((r) => r.bottom)) - box.top,
    }
    const glyphs = document.createElement('canvas')
    glyphs.width = w
    glyphs.height = h
    const ctx = glyphs.getContext('2d')
    ctx.scale(dpr, dpr)
    ctx.globalCompositeOperation = 'lighter'
    for (const el of texts) {
      const display = el.dataset.ink === 'display'
      if (display) drawText(ctx, el, box, '#0f0', 3)
      drawText(ctx, el, box, display ? '#f0f' : '#f00')
    }
    canvas.width = w
    canvas.height = h
    canvas.style.cssText = `left:${-PAD}px;top:${-PAD}px;width:${w / dpr}px;height:${h / dpr}px`
    gl.viewport(0, 0, w, h)
    gl.uniform2f(u.uSize, w, h)
    gl.activeTexture(gl.TEXTURE1)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, glyphs)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  }

  function draw() {
    if (!dyeSize) return
    const r = canvas.getBoundingClientRect()
    if (!r.width || r.bottom <= 0 || r.top >= window.innerHeight) return
    const vw = window.innerWidth
    const vh = window.innerHeight
    gl.uniform4f(u.uMap, r.left / vw, 1 - r.bottom / vh, r.width / canvas.width / vw, r.height / canvas.height / vh)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  return {
    canvas,
    layout,
    draw,
    attach() { group.append(canvas) },
    area() {
      const box = group.getBoundingClientRect()
      return {
        left: box.left + bounds.left - PAD,
        right: box.left + bounds.right + PAD,
        top: box.top + bounds.top - SCROLL_MARGIN,
        bottom: box.top + bounds.bottom + SCROLL_MARGIN,
      }
    },
    receive(data, rects, info) {
      gl.activeTexture(gl.TEXTURE0)
      if (dyeSize !== info.size) {
        dyeSize = info.size
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, dyeSize, dyeSize, 0, gl.RGBA, gl.FLOAT, null)
        gl.uniform2f(u.uTexel, 1 / dyeSize, 1 / dyeSize)
      }
      gl.uniform1f(u.uSpread, info.spread)
      for (const r of rects) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, r.x, r.y, r.w, r.h, gl.RGBA, gl.FLOAT, data, r.offset)
      }
      draw()
    },
  }
}

export function createInkText(root, blood) {
  const groups = Array.from(document.querySelectorAll('[data-ink-group]'))
  const layers = groups.map(createLayer)
  const redraw = () => { for (const layer of layers) layer.draw() }
  const relayout = () => {
    for (const layer of layers) layer.layout()
    redraw()
  }
  const lost = () => root.classList.remove('ink-live') // plain black text again

  for (const layer of layers) {
    layer.attach()
    layer.canvas.addEventListener('webglcontextlost', lost)
  }
  relayout()
  blood.setDyeTap({
    areas: () => layers.map((layer) => layer.area()),
    receive(data, rects, info) {
      for (const layer of layers) layer.receive(data, rects, info)
    },
    lost,
  })
  root.classList.add('ink-live')

  const observer = new ResizeObserver(relayout)
  for (const group of groups) observer.observe(group)
  window.addEventListener('resize', relayout)
  window.addEventListener('scroll', redraw, { passive: true })
}
