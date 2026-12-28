// Pushes the demo to a local backend from the packed npm tarball. Pass a version of
// Convex to try, or leave it out for the one used here.
import { createApp, manifest } from "./packed-app.mjs";

const { devDependencies } = manifest("package.json");
const { deploy } = createApp("example/convex", "convex", {
  dependencies: {
    convex: process.argv[2] ?? devDependencies.convex,
    typescript: "^7.1.2",
    "@types/node": devDependencies["@types/node"],
  },
});
deploy();
console.log("✓ typechecks and deploys");
