# Custom components

Workspace parts that an agent writes itself, for when the ready-made ones and `Live` cannot do it. This page is the
design; `AGENTS.md` holds the rules to keep.

## Format

A component is a folder with three plain files:

    ~/.config/flesh/components/projects/<project id>/<name>/component.json, script.js, style.css
    ~/.config/flesh/components/all/<name>/...                      every project on this machine

`component.json` holds `format` (1), `name`, `version`, `description`, `height` and `inputs`: a list of
`{"name","type","default","note"}` with type `text`, `number`, `boolean` or `json`. FLESH raises `version` by one with every
change. Unknown keys are ignored, so a later format can add an author or a licence for publishing.

Names are `a-z`, `0-9` and `-`, up to 40 characters. Limits: script 64 KB, style 16 KB, 16 inputs, 40 components per project.
One function, `component_from_json`, checks a component, wherever it comes from: disk, agent, template or paired machine.
FLESH never reads components from a project's checkout, or a cloned repository could bring code along.

The script draws, it does not build a page:

    flesh.render(({ inputs, live, theme, state }) => html`<h2>${inputs.title}</h2><button data-press>Fix</button>`)
    flesh.on('filter', (value, ctx) => { ctx.state.q = value })      // from an element with data-on="filter"

`html` escapes every value. FLESH draws again when an input, the live data or the theme changes, after every `flesh.on`
handler, and on `flesh.update()`. HTML and inline SVG are allowed; colours come from CSS variables such as `var(--fg)`.
It is drawn inside `#root`, which has 16 px of space around it. `components.list` returns this whole guide to an agent
(`COMPONENT_GUIDE` in `components.blood`).

## Use

    {"id":"burn","component":"Custom","props":{"name":"burndown","inputs":{"title":"Sprint 4","done":{"path":"/done"}},
     "live":{"source":"command","command":"./burn.sh","every":60}},"height":220,"text":"12 of 40 done","action":{"name":"..."}}

`inputs` are checked against the declared types; a missing or wrong one gets its default. `{"path"}` follows the data of the
surface. `live` takes the sources of a `Live` card, with the same Start rule for commands. `text` is shown where there is no
HTML frame (desktop app) and when the component is missing or broken. The definition is looked up by name at every draw, so
a change reaches all places at once.

## Scope

- **Project first.** A new component belongs to the project it was made in. The project's own wins over one for all projects.
- **Promote** moves it to `all/` and sends it to every paired machine. Promoting again sends it again, for a machine that was off.
- **Change** of a component for all projects makes an own copy in the project. Promoting that copy replaces the shared one.
- **Demote** gives each project that uses it its own copy, here and on the paired machines, and drops the shared one.
- **Remove** keeps the definition in `removed.json` (the last 20) for undo. Paired machines keep a copy where it is in use.
- **Templates** carry the components they use (`parts`). Using a template adds what the project does not have yet.

## Protocol

    page  ->  frame   one message on load, checked by source and a random number, hands over a MessagePort
    page  ->  frame   {start: {runtime, script, style}} | {theme, data: {inputs, live, theme}} | {fonts}
    frame ->  page    {press: true} | {drawn} | {error} | {stopped} | {leave} | {wheel} | {pan} | {menu}
    frame ->  worker  {data} | {event: {name, value}} | {ping}
    worker -> frame   {html} | {error} | {pong}

The frame holds only FLESH's own code. The component runs in a **worker inside that frame** and can answer with text and
nothing else. The frame rebuilds that HTML from lists of allowed tags and attributes. It cannot fetch, so the page also
sends it the bytes of the fonts it uses itself. `leave`, `wheel`, `pan` and `menu` give keys, scrolling and the right-click
menu back to the page.

When a component changes, the daemon sends the event `components` and every open page asks for the library again, also while
an agent's turn runs and whichever thread is on screen.

A press is a trusted click on an element with `data-press`, which only the frame's own code can see. The message carries no
action and no values: the page looks up the action that the workspace placed on that component, as it does for a `Button`.

## Threats

The code is untrusted: the agent that wrote it may have followed instructions from a web page.

| Attack | What stops it |
|---|---|
| Network: fetch, sockets, images, styles, imports | CSP `default-src 'none'`, inherited by the worker |
| Network by navigating, WebRTC, preconnect, nested frames | A worker has none of these, and such tags are not rebuilt. The page's own policy (`frame-src about:`) also stops any frame from leaving |
| Token, cookies, storage, page, other frames, API | `sandbox="allow-scripts"` without `allow-same-origin`; a worker has no `parent` |
| Pretending a press, or another action | The worker has no message for it; see above |
| Endless loop | It runs in the worker. No answer to a ping for some seconds ends it |
| Flood of messages, huge or slow drawings | Counted, capped and drawn at most ten times a second, and less often when drawing is slow. Too much ends it |
| Crash on every start | A component that was starting when the page died (kept in `sessionStorage`) waits for a press on Start |
| Names and paths | One name check before any path is made; files are read without following links and with a size limit |
| Paired machine | Signed request, full access needed, same checks as for an agent; it can only write `all/` |

A plain frame was not enough. Measured in Firefox 161 and Brave with the CSP of `HtmlFrame`: a loop in the frame froze the
whole page in Firefox, and in both browsers a frame could send data out by navigating itself and over WebRTC.

`node scripts/test-components.mjs firefox` (or `brave`) tries these attacks in a real browser. Run it after a change to
`component_frame.js`, `component.js` or the page's policy.

Known limits: a component decides what a click on it means, so it can draw a misleading label on its button. A worker can use
one processor core and memory in small steps without being noticed. Heavy CSS animation costs what it costs. A component starts
again, without its state, after it was out of sight for 10 seconds. A paired machine that was off hears nothing until the
component is sent again. An agent does not see the mistakes its component makes in the page.
