# Contributing

```sh
npm install
npm run dev        # the demo and a local Convex backend
npm run check      # tests, types and lint
npm run test:e2e   # the demo's whole flow on a local backend
```

`npm run check` builds the package first, which the tests need in a new clone.

Three more, for changes to packaging, open models or speed:

```sh
npm run test:package                       # installs the packed npm file in a new app
npm run test:open-model                    # the same, with a model from Hugging Face
CONVEX_URL=https://... npm run bench       # times a deployed demo
```

Please add a test that fails without your fix.

## Where things are

- `src/client`: the `Moderation` class and the models people import.
- `src/component`: the component. `check.ts` runs models, `items.ts` keeps
  decisions, `nsfw.ts`, `quick.ts` and `shrink.ts` each run one engine.
- `src/onnx.ts`: `openModel()`, for open models in a Node.js action. It is a
  separate import, because `onnxruntime-web` and `sharp` are large and optional.
- `engine`: the two built-in image models in Rust, and the code that makes small
  copies of photos for models elsewhere.
- `example`: the demo.
- `examples`: an app with an open model, and a server to host one yourself.

## Why policies hold functions

Convex 1.52 can bind a function to a component in `app.use`, with `v.function()`
in the component's `env`. We looked at that for `onDecision` and custom models,
and kept them in the policy. A binding is one function for the whole component,
while each policy has its own callback and models. It would split a policy over
two files, and it would raise the oldest supported Convex from 1.47 to 1.52.
TypeScript already checks the arguments of what you pass.

## The engines

`engine.wasm` (for `nsfw()`), `quick.wasm` and `shrink.wasm` in `src/component`
are built from `engine` and committed, so most changes need no Rust. To rebuild
them, install [Rust](https://rustup.rs) and [uv](https://docs.astral.sh/uv/),
then:

```sh
npm run build:engine
```

`image.rs` decodes and shrinks photos for both. `vit.rs` and `swiftformer.rs`
hold one network each, and `shrink.rs` writes the small copies. Cargo features
pick one. They are separate files because an action has 64 MB of memory and
should load one model.

The first build downloads the original models, checks their hashes, and writes
the 7-bit weights to `engine/*.bin`. CI rebuilds all three on Linux and fails if
a result differs from the committed file, so anybody can check where the
binaries came from. A build on macOS gives the same scores but orders its bytes
differently. If yours does not match, commit the `engines` artifact from the
failed run.

## The first release

npm can only trust a workflow for a package that exists. So publish the first
version by hand, from a new clone. Make the repository public before that,
because npm loads the pictures in the README from it:

```sh
npm ci && npm run check && npm run test:e2e
npm publish --access public
npx npm@latest trust github convex-image-moderation --allow-publish \
  --repo yoav0gal/convex-image-moderation --file release.yml --env npm
```

Then add an environment called `npm` in the repository's settings.

## Releasing

1. Describe the changes in `CHANGELOG.md`.
2. Run `npm version minor` (or `patch`) and `git push --follow-tags`.

The tag starts the release workflow, which tests the package again and publishes
it to npm.
