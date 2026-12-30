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
handler, and on `flesh.update()`. `data-agent="proof-reader"` on an element opens the page of that agent when it is pressed. HTML and inline SVG are allowed, within the limits below; colours come from CSS variables
such as `var(--fg)`.
It is drawn inside `#root`, which has 16 px of space around it. All of it follows the interface size, so a component
need not think of that. `components.list` returns this whole guide to an agent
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
  If it replaces another one of that name, the answer says so and the old one goes to `removed.json`.
- **Change** of a component for all projects makes an own copy in the project. Promoting that copy replaces the shared one.
- **Demote** gives each project that uses it its own copy, here and on the paired machines, and drops the shared one.
- **Remove** keeps the definition in `removed.json` (the last 20) for undo. Paired machines keep a copy where it is in use.
  It names the templates that still carry it, and takes it out of them on request (`components.take_out`, or `templates`).
- **Restore** swaps: what has the name now takes the place of what comes back.
- **Templates** carry the components they use (`parts`). Using a template adds what the project does not have yet, and says so.

A component gets a random `id` when it is made, and keeps it through versions and copies. That tells a newer version from
another component with the same name.

## Who may do what

| | Agent with `change` access | Agent with full access, and the user |
|---|---|---|
| A component of the project | Save, restore | Also remove, and take out of templates |
| One for all projects | Read; saving makes a copy in the project | Promote, demote, remove, restore |
| One that is used in a locked place | Its code stays | Save, restore |
| One that waits after an end without a goodbye | Start, unless FLESH ended three times within the hour | The user always; an agent like the others |

A paired machine needs full access. It cannot put another component under a name that is in use, nor an older version over a
newer one, nor other code under the same version. The machine that sent it shows the reason.

## Protocol

    page  ->  frame   one message on load, checked by source and a random number, hands over a MessagePort
    page  ->  frame   {start: {runtime, script, style}} | {theme, data: {inputs, live, theme}} | {fonts} | {labelled: true}
    frame ->  page    {press: true} | {agent: "handle"} | {alive} | {drawn} | {fields: boolean} | {error: true} | {stopped} | {leave} | {wheel} | {pan} | {menu}
    frame ->  worker  {data} | {event: {name, value}} | {ping}
    worker -> frame   {tree} | {error} | {pong}

The frame holds only FLESH's own code. The component runs in a **worker inside that frame** and can answer with text and
nothing else. FLESH's code in the worker turns the HTML into a plain tree, so the browser never parses HTML of a component.
The frame counts what is in the tree, and only then builds it. It cannot fetch, so the page also sends it the bytes of the
fonts it uses itself. `leave`, `wheel`, `pan` and `menu` give keys, scrolling and the right-click menu back to the page; the
page keeps the places they report inside the frame's own area.

The first drawing with a typing field waits for the page to acknowledge `fields` with `labelled`.
Checkboxes, radio buttons and sliders need no cue. Blocked controls such as file and colour pickers are omitted
so they cannot fall back to text boxes. An unknown input type gets the cue.
A worker error may contain typed text. The frame displays its message as text and sends only `{error: true}` to the page.

When a component changes, the daemon sends the event `components` and every open page asks for the library again, also while
an agent's turn runs and whichever thread is on screen.

A press comes from trusted pointer, keyboard or assistive input on an element with `data-press`. The message carries no
action and no values: the page looks up the action that the workspace placed on that component, as it does for a `Button`.

A press on an element with `data-agent` asks the page to show one agent. This is the only wish that names something, so it is
kept small:

- It takes the same trusted input, and the frame's own code reads the handle. The worker has no message for it.
- The page takes a plain handle and nothing beside it, from a visible component, at most once in 0.4 s (`openAllowed`).
- FLESH looks the handle up among the agents of the project on screen, those on other machines included, and does what a press in
  the sidebar does (`component_opens`): it shows a page. Nothing is sent, started or changed, and the way back is the usual one.
  Not in Edit Mode or in a preview.
- The component gets no answer, so it cannot find out which agents exist. If there is none, the user stays where they are.
- The frame records the innermost action and target on pointer down or key down. It compares both on release.
  The pointer can pause drawing for two seconds. The check still applies when drawing resumes.
- When the resolved workspace action changes, the host discards the old frame. Its action fingerprint stays in the host
  and never goes to the worker or frame. Updating ordinary live data leaves the frame in place.

## Threats

The code is untrusted: the agent that wrote it may have followed instructions from a web page.

| Attack | What stops it |
|---|---|
| Network: fetch, sockets, images, styles, imports | FLESH's code takes these away from the worker before the component starts, and rebuilds no address. CSP `default-src 'none'`, inherited by the worker, stops `import()` and is a second lock for the rest, except that Firefox 140 ESR lets `EventSource` and `FontFace` in a worker past it |
| Network by navigating, WebRTC, preconnect, nested frames | A worker has none of these, and such tags are not rebuilt. Nothing else stops them fully: the page's own policy (`frame-src about:`) keeps a frame from opening another page, but Chromium looks up the host name and connects before it refuses. So only FLESH's own code may run in the frame |
| Token, cookies, storage, page, other frames, API | `sandbox="allow-scripts"` without `allow-same-origin`; a worker has no `parent` |
| Pretending a press, or another action | The worker has no message for it; see above |
| Opening something else than the user pressed | Only the page of an agent of the project can be opened. The label may still mislead, see "Known limits" |
| Endless loop | It runs in the worker. No answer to a ping for some seconds ends it |
| Flood of messages, huge or slow drawings | Counted, capped and drawn at most ten times a second, and less often when drawing is slow. Too much ends it |
| A small drawing that costs the browser a lot | Only what is on a list, and limits before anything is painted, see "Work for the browser" |
| Freezing or ending FLESH all the same | It waits for a start afterwards, see "After an end without a goodbye" |
| Names and ids that stand in for what the frame calls | The frame takes all it calls before the first drawing. No forms |
| Asking for a password | Before showing a text field, the frame waits for FLESH to put “by an agent” outside it. A press carries no field value. The frame reports a mistake with a flag and keeps the details inside. FLESH requests autocomplete off and disallows password fields. |
| Drawing outside its card | No `select`, date or colour fields and no `title`: the browser shows those in windows of their own |
| Names and paths | One name check before any path is made; files are read without following links and with a size limit |
| Paired machine | Signed request, full access needed, same checks as for an agent; it can only write `all/`, see "Who may do what" |

A plain frame was not enough. Measured in Firefox 161 and Brave with the CSP of `HtmlFrame`: a loop in the frame froze the
whole page in Firefox, and in both browsers a frame could send data out by navigating itself and over WebRTC.

## Work for the browser

In Firefox and WebKitGTK the frame shares its thread with the page: a drawing that takes the browser ten seconds stops FLESH
for ten seconds, and no timer can end it. Two rounds of forbidding what was too slow left something else each time. So it is
the other way round now: **a component uses only what is on a list** (`component_rules.js`). Style sheet, `style`, attributes
and pictures are read by FLESH's own code, which writes them out again from what it understood. The browser never sees a
character that did not come through there. What is not on a list is left out without a message.

| | Allowed | Left out |
|---|---|---|
| Elements | Text, layout, lists, tables, `button`, `img`, `progress`, `meter`, `input`, `textarea`; `svg` with shapes, text and gradients | A table in a table, `details`, `select`, `pattern`, `mask`, `clipPath`, `use` |
| Attributes | Each with a type, a range and a length. `colspan`, `rowspan` and `span` up to 20 | `stroke-dasharray`, `pathLength`, `textLength`, everything unknown |
| CSS properties | Boxes, flex, grid, position, colours, borders, flat shadows, text, transform, transition, animation | `float`, `content`, `quotes`, `columns`, filters, masks, blend modes, `writing-mode`, `overflow: auto`, `dense`, own variables |
| CSS values | Colours, theme variables, three kinds of gradient, `calc()` with + and -, `min()`, `max()`, `clamp()`. Lengths up to 2000 px, 24 grid columns, `span` up to 12, 7 stops in a gradient, 3 gradients, 2 shadows | `var()` of anything else, `url()`, texts, nested functions |
| Rules | Tags, classes, ids, `data-` attributes, a few states, `@media` on sizes, `@keyframes`. 300 selectors of 4 parts | `::before`, `:has()`, `~`, nesting, `@layer`, `@container`, `@import` |
| Motion | `transform`, `opacity` and colours | Everything that needs a new layout |
| Pictures | PNG and JPEG that is not progressive, 20 of them with 1 million pixels together. Only the parts that are needed to show them are kept | GIF and WebP: one frame can be far larger than the picture says |

What is allowed is counted (`LIMITS` in `component_frame.js`):

- **Before it is built:** 100 KB, 1200 elements and texts, 12 levels, 20 000 characters, 400 different ones outside Latin
  letters (each is looked for in all fonts), 20 000 characters of paths, 2000 table cells including what they span, 60 fields.
- **Grid and flex** double the work with every level inside each other. They work in the first six levels; further in, every
  element has its usual display. `aspect-ratio` does not count on them, because each level would be measured many times. An element
  spans at most 12 rows and columns, or all 24 from the first line to the last.
- **Before it is painted:** how many pixels all elements cover together, whether or not they can be seen now, because they
  could move or scroll into view. 120 times the card at most, and 40 million. Gradients, shadows, clipped, turned and
  see-through boxes count more, and there may be 800 such things in all.
- **State rules** such as `:hover` may only repaint, because the count is made once per drawing. For what is inside or next to
  the element they may change only colours and opacity.
- **Motion** of more than 40 elements, or of more than four cards full, is turned off, and so is motion that comes out at less
  than about 20 pictures a second.
- **Slow all the same:** the next drawing waits ten times as long as the last one took, painting included. Three drawings in a
  row above 0.4 s, or one above 1.5 s, end the component, and this version of it waits from then on (see below).
- **Memory:** the worker has no typed arrays, buffers, blobs, WebAssembly or canvas, and sends no drawing above 100 KB. No
  answer for three seconds ends it. Browsers offer no limit for the rest.

Longest pause of the page and the memory it cost: with the limits of the round before, and now. A browser was ended at 3 GB.
`scripts/fixtures/component-attacks.mjs` has the components.

| Component | WebKitGTK before | now | Firefox before | now |
|---|---|---|---|---|
| Long `quotes` on 900 elements (`quotes`) | page ended | 15 ms | page ended | 12 ms |
| 800 cells that span 1000 columns and 60 000 rows (`colspan`) | stands still | 15 ms | 12 ms | 11 ms |
| `shape-outside` with a gradient on huge floats (`shape`) | page ended | 17 ms | 17523 ms, 326 MB | 13 ms |
| Shadows from variables that double (`varshadow`) | stands still | 13 ms | 12 ms | 13 ms |
| Grids from variables that double (`vargrid`) | page ended | 15 ms | 11 ms | 14 ms |
| Text shadows from variables that double (`vartext`) | 4898 ms | 14 ms | 11 ms | 15 ms |
| Backgrounds from variables that double (`varbg`) | 2441 ms, 974 MB | 14 ms | 193 ms, 673 MB | 14 ms |
| 600 lines with dashes of 0.004 px (`dash2`) | stands still | 15 ms | 17 ms, 217 MB | 13 ms |
| Long text as the mark of 900 list items (`marks`) | 1682 ms | 14 ms | 536 ms | 14 ms |
| A grid of 9000 columns (`gridbig`) | 1843 ms, 826 MB | 15 ms | 12 ms | 13 ms |
| 1190 small dotted, turned, see-through boxes (`boxes`) | 583 ms | 36 ms | 12 ms | 17 ms |
| 19 000 characters that no font has (`glyphs`) | 297 ms | 16 ms | 13 ms | 11 ms |
| A GIF whose frame is 9000 times its size (`gifbig`) | 429 ms, 310 MB | 14 ms | 11 ms | 12 ms |
| A drawing of 500 MB (`bigpost`) | 161 ms, 1.9 GB | 18 ms | 11 ms, 491 MB | 14 ms |

An idle page shows 10 to 25 ms as well. In Firefox a page can go on while the browser's own window stands still, which this does
not show. The other attacks, those of the first round included, stay below 60 ms now, and as much as the limits allow
(`FULL` in the same file) below 100 ms, also when it is drawn again all the time. Only grids with 1180 elements that span as much
as they may, five more grids deep, take 0.4 s in WebKitGTK, and 0.9 s on a busy computer. The third review found grids with `dense` and spans of 100
(no answer for 19 s) and `aspect-ratio` on six levels of flex or grid (6 s); now they take 56 ms and 0.5 s there.

## After a drawing that took too long

Such a drawing holds up FLESH and then ends by itself. The frame measures it, stops the component, and the page tells the
daemon (`slow`). The daemon pauses exactly this code in this project, by its hash, so the next start is not held up again. It is not
counted as an end, and nothing else waits for it. The card says so and has **Start again**. Changed code runs.

## After an end without a goodbye

A component can still use up the memory with plain lists and texts, or find something slow that nobody thought of. Then it
happens once, and FLESH does not guess which one it was:

1. Each page that shows components keeps a note in `localStorage` of their projects, and holds a Web Lock while it lives.
   Closing the page, loading it again and closing the desktop window take the note away.
2. A page that finds a note whose page is gone, or does not answer within six seconds, tells the daemon (`ended`). On a
   phone, a page in the background does not count, because phones end those. A hidden tab on a computer does.
3. The daemon pauses **every** component that can run in that project (`ComponentPause`, kept in `paused.json` by the hash of the
   code). Nothing pushes a pause out. Each shows a still card with its name, "FLESH stopped unexpectedly while custom parts
   were running" and **Start**.
4. The user or an agent (`components.start`) starts them one at a time, 20 seconds apart. If FLESH ends again, all wait again.
5. After three ends within an hour, code that is new waits as well, whatever it is called, and agents cannot start anything
   until the hour is over. The user always can.

Closing a desktop window that hides in the tray asks its page first. If that does not answer within five seconds, the program ends,
or the tray would show the same hanging window again.

**Signing out** ends Chrome, Brave, Edge and Firefox without a word to their pages, also those in front (measured on Linux with
SIGTERM; closing the window or the tab does tell them). To a page that looks like a crash. So each note also says whether its
page had `settled`: all code on it had been running for a minute. The end of a settled page is excused, but only once an hour, and tabs that
went together count as one. What stops FLESH at every start does not get as far as a minute, or is back within the hour.
A page that is still there and hangs is never excused.

A desktop window from before this version closes without a word, so nothing could tell a crash in it. No component runs there:
the card says that the window has to be updated. In Chromium the frames have a process of their own, all of them the same one.
So there a hang does not reach the page: it ends the frames that are silent for eight seconds, and each has **Start again**.

Firefox writes `localStorage` to the disk every five seconds, so a computer that loses its power can lose the note.

## Checks

`node scripts/test-components.mjs firefox` (or `brave`, `webkit`) tries all of this in a real browser, with a memory limit. A
second argument picks tests by name. `FLESH_MEASURE=all` prints the numbers of the table, and `FLESH_WEB` takes another
`apps/web` folder, for example of an older version. Run it in all three after a change to `component_frame.js`,
`component_rules.js`, `component.js` or the page's policy. `node scripts/test-component-rules.mjs` checks the lists without a browser.

## Known limits

- A component decides what a click on it means, so it can draw a misleading label on its button, and open another agent than it says.
- A component can imitate a password prompt, read what you type and display it again. Never enter secrets.
  Browsers or password managers may ignore autocomplete settings. The page removes the cue only after the frame
  has removed its last typing field. For other cards, check the right-click menu or the list in settings.
- In WebKitGTK the policy alone does not close Cache storage in a worker. FLESH's code takes it away before the component
  starts; there is no second lock. The frame has an origin of its own that no other page shares, so what would be kept there reaches nobody.
- **A worker that fills the memory quickly ends the page the first time** (measured: 3 GB within a few seconds, in Firefox and
  WebKitGTK). Browsers give a page no way to see or limit that. At the next start nothing custom runs by itself.
- A worker can use one processor core without being noticed.
- **An agent can hold FLESH up again on purpose.** On Auto it can start what is paused, or save it with one space more, which is new
  code. After an end that works for the first and the second time within an hour, and also skips the 20 seconds; the third stops it.
  A drawing that ends by itself is not counted, so that can be repeated, once per start or saved version.
- Signing out within a minute after a component was opened or changed, or twice within an hour, looks like an end. So does a
  computer's browser that unloads a hidden tab to save memory. Then the components wait for a start.
- A component that ends FLESH only after a minute does so twice before all of them wait. The same goes for one that hangs at once
  on a settled page, if the browser is ended before it has written the note to the disk, which takes up to five seconds.
- Several components that each stay just below 1.5 s add up at every start.
- What is not on the lists is left out silently. The guide tells agents to look at the result.
- A component starts again, without its state, after it was out of sight for 10 seconds.
- A paired machine that was off hears nothing until the component is sent again.
- An agent does not see the mistakes its component makes in the page.
