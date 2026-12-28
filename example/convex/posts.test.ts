import { convexTest } from "convex-test";
import { decisionArgs } from "convex-image-moderation";
import { register } from "convex-image-moderation/test";
import { makeFunctionReference, type FunctionReturnType } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api.js";
import type { Id } from "./_generated/dataModel.js";
import { internalMutation } from "./_generated/server.js";
import * as posts from "./posts.js";
import schema from "./schema.js";

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"]);

const realOnDecision = makeFunctionReference<"mutation">(
  "posts:realOnDecision",
);

/** Whether `onDecision` throws, as it would with a bug in the app. */
let broken = false;

async function setup() {
  const t = convexTest({
    schema,
    modules: {
      ...modules,
      "./posts.ts": async () => ({
        ...posts,
        onDecision: internalMutation({
          args: { ...decisionArgs, id: v.id("posts") },
          handler: async (ctx, args) => {
            if (broken) throw new Error("The app has a bug");
            await ctx.runMutation(realOnDecision, args);
          },
        }),
        realOnDecision: posts.onDecision,
      }),
    },
  });
  register(t);
  const id = await t.mutation(api.posts.create, { author: "ann", text: "Hi" });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  /** Every post in the feed, and how many posts each read of it brought. */
  const pages = async () => {
    const pages: Id<"posts">[][] = [];
    for (let cursor: string | null = null, isDone = false; !isDone;) {
      const read: FunctionReturnType<typeof api.posts.feed> = await t.query(
        api.posts.feed,
        { paginationOpts: { numItems: 20, cursor } },
      );
      pages.push(read.page.map(({ _id }) => _id));
      ({ continueCursor: cursor, isDone } = read);
    }
    return pages;
  };
  const feed = async () => (await pages()).flat();
  const flag = async () =>
    await t.run(async (ctx) => (await ctx.db.get("posts", id))!.visible);
  const resolve = async (decision: "allow" | "block") => {
    const [post] = await t.query(api.posts.mine, { author: "ann" });
    await t.mutation(api.posts.resolve, {
      id,
      version: post.moderation!.version,
      decision,
      moderator: "mod",
    });
  };
  expect(await feed()).toEqual([id]);
  return { t, id, pages, feed, flag, resolve };
}

beforeEach(() => {
  broken = false;
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the feed, when onDecision fails", () => {
  const report = async (
    t: Awaited<ReturnType<typeof setup>>["t"],
    id: Id<"posts">,
  ) => await t.mutation(api.posts.report, { id, reporter: "bob", reason: "" });

  test.each(["block", "report"] as const)(
    "hides a post right after a %s, and for good",
    async (how) => {
      const { t, id, feed, flag, resolve } = await setup();
      broken = true;
      await (how === "block" ? resolve("block") : report(t, id));
      // The very next read, before any retry. The flag is out of date.
      expect(await flag()).toBe(true);
      expect(await feed()).toEqual([]);

      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await flag()).toBe(true);
      expect(await feed()).toEqual([]);
    },
  );

  test("shows a post again when a person allows it before the retry", async () => {
    const { t, id, feed, flag, resolve } = await setup();
    broken = true;
    await resolve("block");
    expect(await feed()).toEqual([]);
    broken = false;
    await resolve("allow");
    expect(await feed()).toEqual([id]);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await flag()).toBe(true);
    expect(await feed()).toEqual([id]);
  });

  test("reaches older posts behind any number of hidden ones", async () => {
    const { t, id, pages } = await setup();
    // Visible as far as the app knows, but the component never allowed them.
    await t.run(async (ctx) => {
      for (let n = 0; n < 130; n++) {
        const post = { author: "eve", text: "", visible: true };
        await ctx.db.insert("posts", post);
      }
    });
    expect(await pages()).toEqual([[], [], [], [], [], [], [id]]);
  });

  test("catches up once the bug is fixed", async () => {
    const { t, feed, flag, resolve } = await setup();
    broken = true;
    await resolve("block");
    broken = false;
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await flag()).toBe(false);
    expect(await feed()).toEqual([]);
  });
});
