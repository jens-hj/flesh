# Mobile verification

Run `./scripts/test-mobile.sh` from the repository root with Node 24. Layer 1 needs only Node and the compiled surface. Pass `--wasm apps/web/surface.wasm.next` to check a candidate before installation.

The gate uses the web host's ABI decoder, synthetic workspace and mesh data, and no server. It visits six viewport sizes, including landscape, keyboard-open, and a 150% scale simulation. Each viewport exercises the workspace, a 16-project drawer, a blocking three-question prompt, Usage, Edit Mode with the heading tapped, all five Settings tabs with one and three machines, and all six picker tabs.

## Reading the results

A PASS means no new or worse findings relative to `baseline.json`. Counts include existing findings repeated across screens. Use `--strict` to see each failing control and return a nonzero exit code for any finding. Baseline keys are viewport, screen, rule, and control label. Repeated labels use the worst measurement. Tap size records the shortfall from 44 CSS pixels. Other measurements record off-screen or clipped pixels, or 1 for a failed assertion.

Use `--write-baseline` only after inspecting a deliberate change. Review the diff for unexpected new exceptions and remove fixed entries. A missing navigation target or a rejected fixture stops the walk. Add destinations and required controls in `states.mjs`.

The drawer and prompt checks scroll through fixture labels. The landscape test uses the sidebar when the drawer is absent and reports the missing menu. The slider cancellation probe sends raw Down and Cancel to WASM. The browser suite separately checks that the host suppresses these events during a vertical swipe. The current ABI exposes slider tracks as 28px input groups. Concentricity checks cover rounded quads with a uniform inset on all four sides.

## Optional browser suite

```sh
(cd tests/mobile && npm ci && npx playwright install chromium webkit)
./scripts/test-mobile.sh --e2e
```

Missing Playwright packages or engines produce a SKIP with setup instructions. On NixOS, point `PLAYWRIGHT_BROWSERS_PATH` at matching Playwright browser builds or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` or `PLAYWRIGHT_WEBKIT_EXECUTABLE_PATH` to a compatible executable. If a custom Chromium inherits incompatible libraries, launch the runner with `env -u LD_LIBRARY_PATH`.

Each test starts its own loopback mock on a random port. It serves the web assets, responds with synthetic data, and records POSTs in memory. Browser requests to any other origin are blocked. Chromium uses CDP touch gestures. WebKit uses synthetic touch pointer events for drags. Keyboard offsets and safe areas are simulated. Test on hardware before release.

Use `./scripts/test-mobile.sh --update` to create or refresh optional workspace screenshots and `FLESH_COMPARE_SCREENSHOTS=1 ./scripts/test-mobile.sh --e2e` to compare them on a matching browser and OS.
