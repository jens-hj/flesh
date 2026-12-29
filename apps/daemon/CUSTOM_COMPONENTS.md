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
handler, and on `flesh.update()`. HTML and inline SVG are allowed, within the limits below; colours come from CSS variables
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
| A component of the project | Save, remove, restore | The same |
| One for all projects | Read; saving makes a copy in the project | Promote, demote, remove, restore, take out of templates |
| One that is used in a locked place | Its code stays | Save, restore |
| One that FLESH paused | Start, up to three pauses in an hour | The user always; an agent no more often than that |

A paired machine needs full access. It cannot put another component under a name that is in use, nor an older version over a
newer one, nor other code under the same version. The machine that sent it shows the reason.

## Protocol

    page  ->  frame   one message on load, checked by source and a random number, hands over a MessagePort
    page  ->  frame   {start: {runtime, script, style}} | {theme, data: {inputs, live, theme}} | {fonts} | {go}
    frame ->  page    {press: true} | {begun} | {ask} | {idle} | {drawn} | {error} | {stopped} | {leave} | {wheel} | {pan} | {menu}
    frame ->  worker  {data} | {event: {name, value}} | {ping}
    worker -> frame   {tree} | {error} | {pong}

The frame holds only FLESH's own code. The component runs in a **worker inside that frame** and can answer with text and
nothing else. FLESH's code in the worker turns the HTML into a plain tree, so the browser never parses HTML of a component.
The frame counts what is in the tree, and only then builds it from lists of allowed tags and attributes. It cannot fetch, so
the page also sends it the bytes of the fonts it uses itself. `leave`, `wheel`, `pan` and `menu` give keys, scrolling and the
right-click menu back to the page; the page keeps the places they report inside the frame's own area.

Only one component draws at a time: the frame says `ask`, waits for `go` and answers `idle` when it is painted. So the page
always knows whose drawing it is waiting for.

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
| A small drawing that costs the browser a lot | Limits before anything is built, see "Work for the browser" |
| Freezing or ending FLESH all the same | It waits for a start afterwards, see "After a crash" |
| Names and ids that stand in for what the frame calls | The frame takes all it calls before the first drawing. No forms |
| Asking for a password | No password field, no `-webkit-text-security`, no fonts of its own. The card says "made by an agent" under it |
| Drawing outside its card | No `select`, date or colour fields and no `title`: the browser shows those in windows of their own |
| Names and paths | One name check before any path is made; files are read without following links and with a size limit |
| Paired machine | Signed request, full access needed, same checks as for an agent; it can only write `all/`, see "Who may do what" |

A plain frame was not enough. Measured in Firefox 161 and Brave with the CSP of `HtmlFrame`: a loop in the frame froze the
whole page in Firefox, and in both browsers a frame could send data out by navigating itself and over WebRTC.

## Work for the browser

In Firefox and WebKitGTK the frame shares its thread with the page: a drawing that takes the browser ten seconds stops FLESH
for ten seconds, and no timer can end it. So the limits hold before the work starts (`LIMITS` in `component_frame.js`):

- **A drawing:** 100 000 characters, 2000 elements and texts, 16 levels.
- **Grid and flex** double the work with every level inside each other. They work in the first six levels; further in, every
  element has its usual display.
- **Left out**, because they multiply or cost much: `pattern`, `mask`, `clipPath`, `use`, `filter`, `backdrop-filter`, blend
  modes, `columns`, `will-change`, and pictures from CSS. The rules for this are in a CSS layer without a name, which comes
  first and is `!important`, so that no style of a component wins over them or can write into it.
- **Pictures** are png, jpeg, gif or webp in `<img>`, together at most 4 million pixels. The frame reads their size from the
  first bytes. SVG is no picture here, because it can hold copies of copies.
- **The style sheet** is read before it applies: nesting with `&` at most 64 copies, at most 40 times `~`, `:has()` or
  `:nth-child(... of ...)`, and no long `content`.
- **Slow all the same:** three drawings in a row above 0.4 s, or one above 1.5 s, end the component.
- **Memory:** the worker has no typed arrays, buffers, blobs, WebAssembly or canvas. Browsers offer no limit for the rest.

Longest pause of the page, and the memory it cost, before these limits and with them. `scripts/fixtures/component-attacks.mjs`
has the components. A browser was ended at 3 GB.

| Component | WebKitGTK before | now | Firefox before | now | Brave before | now |
|---|---|---|---|---|---|---|
| 38 grids inside each other (`grid`) | stands still | 19 ms | 13 ms | 13 ms | 12 ms | 15 ms |
| The same, after five seconds (`late`) | stands still | 17 ms | 13 ms | 11 ms | 12 ms | 13 ms |
| 1000 unclosed tags (`parse`) | 621 ms, 452 MB | 16 ms | 1040 ms, 595 MB | 12 ms | 12 ms | 13 ms |
| The same, with a form named like a function (`clobber`) | 835 ms | 13 ms | 1141 ms, 2.4 GB | 12 ms | 13 ms | 13 ms |
| Patterns in patterns (`pattern`) | 15 ms | 13 ms | page ended | 11 ms | 12 ms | 13 ms |
| Masks in masks (`mask`) | 72 ms | 15 ms | 519 ms, 251 MB | 11 ms | 11 ms | 19 ms |
| SVG picture that copies itself (`picture`) | page ended | 19 ms | page ended | 11 ms | 12 ms, 2.9 GB | 10 ms |
| The same as a background (`backdrop`) | page ended | 18 ms | page ended | 11 ms | 12 ms, 2.9 GB | 13 ms |
| Fills typed arrays (`hog`) | page ended | 23 ms | page ended | 12 ms | 10 ms, 2.9 GB | 13 ms |
| `&` inside `&` (`nest`) | stands still | 14 ms | page ended | 16 ms | 12 ms | 18 ms |
| 300 rules with `:has()` (`has`) | 870 ms | 16 ms | 2159 ms | 14 ms | 10 ms | 14 ms |
| 200 rules with `~` (`siblings`) | 391 ms | 15 ms | 109 ms | 12 ms | 10 ms | 12 ms |
| Long `content` on 900 elements (`quote`) | 2343 ms | 17 ms | 934 ms, 236 MB | 12 ms | 10 ms, 950 MB | 11 ms |
| Columns in columns (`columns`) | 531 ms | 15 ms | 11 ms | 14 ms | 10 ms | 13 ms |
| 60 blurred layers (`blur`) | 557 ms | 19 ms | 13 ms, 513 MB | 20 ms | 16 ms | 13 ms |
| Pictures of 72 million pixels each (`bigpng`) | 17 ms | 15 ms | 17 ms | 16 ms | 13 ms, 371 MB | 15 ms |
| As many grids as fit (`edges`) | 191 ms | 83 ms | 24 ms | 25 ms | 10 ms | 13 ms |
| Balanced text of 75 000 characters (`text`) | 51 ms | 63 ms | 18 ms | 11 ms | 11 ms | 13 ms |
| 950 layers on top of each other (`layers`) | 17 ms | 20 ms | 14 ms | 32 ms | 10 ms, 331 MB | 15 ms, 327 MB |

The others (`flex`, `edge`, `mixed`, `grids`, `flexes`, `scrollers`, `tables`, `percent`, `shadows`, `huge`, `move`, `few`, `above`, `vars`, `dashes`) stay below 76 ms now. An idle page shows 10 to 25 ms as well.

Brave gives the frame a process of its own, so there only the frame stops, and the page removes it after three seconds.

## After a crash

A component can still use up the memory with plain lists and texts, or find something slow that is not listed. Then it
happens once:

1. Each page keeps a note in `localStorage` of the components it runs and of the one that is drawing, and holds a Web Lock while
   it lives. Closing the page, loading it again and closing the desktop window take the note away.
2. A page that finds the note of a page that is gone knows whom to blame: the one that was drawing; otherwise those that have
   not yet run for ten minutes; otherwise, if it happens twice within an hour, all that ran. A page in the background blames
   nobody, because phones end those.
3. It tells the daemon, which keeps the pause in `stopped.json`, by the hash of the code. The card says "paused", with the reason
   and **Start**. The others run.
4. An agent sees `paused` in `components.list` and can use `components.start`. After three pauses of one name within an hour only
   the user can, and new code under that name starts paused as well.

Not certain: when the memory ran out, several new components may be paused although one was to blame. Firefox writes
`localStorage` to the disk every five seconds, so a computer that loses its power can lose the note. A desktop window from
before this version closes without a word, so there only an unfinished drawing counts.

## Checks

`node scripts/test-components.mjs firefox` (or `brave`, `webkit`) tries all of this in a real browser, with a memory limit. A
second argument picks tests by name. `FLESH_MEASURE=all` prints the numbers of the table, and `FLESH_WEB` takes another
`apps/web` folder, for example of an older version. Run it in all three after a change to `component_frame.js`,
`component.js` or the page's policy.

## Known limits

- A component decides what a click on it means, so it can draw a misleading label on its button.
- It can draw something that looks like a password field over an ordinary one. What is typed stays in the component, which
  has no way to send it anywhere. That is why the card says who made it.
- In WebKitGTK the policy alone does not close Cache storage in a worker. FLESH's code takes it away before the component
  starts; there is no second lock. The frame has an origin of its own that no other page shares, so what would be kept there reaches nobody.
- A worker can use one processor core without being noticed. Heavy CSS animation costs what it costs.
- A component starts again, without its state, after it was out of sight for 10 seconds.
- A paired machine that was off hears nothing until the component is sent again.
- An agent does not see the mistakes its component makes in the page.
