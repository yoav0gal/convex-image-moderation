# Contributing

```sh
npm install
npm run dev        # the demo and a local Convex backend
npm run check      # tests, types and lint
npm run test:e2e   # the demo's whole flow on a local backend
```

Two more, for changes to packaging or speed:

```sh
npm run test:package                       # installs the packed npm file in a new app
CONVEX_URL=https://... npm run bench       # times a deployed demo
```

Please add a test that fails without your fix.

## Where things are

- `src/client`: the `Moderation` class and the models people import.
- `src/component`: the component. `check.ts` runs models, `items.ts` keeps
  decisions, `nsfw.ts` calls the engine.
- `engine`: the image model in Rust.
- `example`: the demo.

## The engine

`src/component/engine.wasm` is built from `engine` and committed, so most
changes need no Rust. To rebuild it, install [Rust](https://rustup.rs) and
[uv](https://docs.astral.sh/uv/), then:

```sh
npm run build:engine
```

The first build downloads the original model, checks its hash, and writes the
7-bit weights to `engine/weights.bin`. CI rebuilds the engine on Linux and fails
if the result differs from the committed file, so anybody can check where the
binary came from. A build on macOS gives the same scores but orders its bytes
differently. If yours does not match, commit the `engine` artifact from the
failed run.

## Releasing

1. Describe the changes in `CHANGELOG.md`.
2. Run `npm version minor` (or `patch`) and `git push --follow-tags`.

The tag starts the release workflow, which tests the package again and publishes
it to npm.
