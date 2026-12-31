# Building FLESH

## Set up

With Nix, one command gives you a shell with Clang 21, the linkers, OpenSSL and `wgpu-native`:

```sh
git clone https://github.com/jens-hj/flesh.git
cd flesh
nix develop
```

Without Nix, install [Blood v0.0.23](https://blood-lang.org) and the system packages that the [release workflow](../.github/workflows/release.yml) installs for your platform.

## Check and test

```sh
blood check          # types, all packages
blood lint
scripts/test.sh      # all unit tests, one part at a time
```

Use `scripts/test.sh` instead of `blood test`. All daemon tests at once need up to 12 GB of memory; the script stays under 6 GB. Name packages to run only those: `scripts/test.sh pkg/ui pkg/mesh`.

The `scripts/test-*.mjs` files test the finished interface and daemon. Each one says at its top how to run it.

## Build

Building the daemon needs about 10.5 GB of memory.

```sh
blood build flesh.daemon.main -o ./flesh-daemon
blood build flesh.web --emit cdylib --target wasm32-unknown-unknown -o apps/web/surface.wasm
```

Run your build next to an installed FLESH, on another port and with a home folder of its own:

```sh
mkdir -p /tmp/flesh-dev
HOME=/tmp/flesh-dev ./flesh-daemon --port 8790 --web-root apps/web
```

Then open `http://127.0.0.1:8790` and paste the key from `/tmp/flesh-dev/.config/flesh/mesh/owner.header`.

On a Mac with Apple Silicon, build and package the app. The last argument is the version:

```sh
blood build flesh.desktop.main -o ./flesh-desktop
./scripts/package-macos-app.sh ./flesh-desktop ./flesh-daemon ./apps/web ./dist 0.3.4
```

The Linux window is built differently, see [Linux](linux.md#the-window).

## Find your way

- [Architecture](architecture.md): the parts and what they do.
- [AGENTS.md](../AGENTS.md): the rules for the interface and the code. Read it before you change something; coding agents read it too.
- [Sharing memory between agents](build-queue.md): `flesh heavy`, for builds that agents start.
