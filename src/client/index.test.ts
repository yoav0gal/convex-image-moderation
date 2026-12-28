import { convexTest } from "convex-test";
import {
  anyApi,
  defineSchema,
  defineTable,
  internalActionGeneric,
  internalMutationGeneric,
} from "convex/server";
import { v } from "convex/values";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  test,
  vi,
} from "vitest";
import {
  custom,
  customModelArgs,
  decisionArgs,
  Moderation,
  nsfw,
  quick,
  openai,
  rules,
  words,
  customModelReturns,
  type Outcome,
  type Policy,
} from "./index.js";
import componentSchema from "../component/schema.js";
import { register } from "../test.js";

vi.mock("convex/server", async (original) => ({
  ...(await original<typeof import("convex/server")>()),
  getServiceToken: async () => "gateway-token",
}));

/** Decisions that make `onDecision` throw, as a bug in the app would. */
const bugs = new Set<string>();
const heard = vi.fn();
const seesPhoto = vi.fn((_image: ArrayBuffer) => {});

const app = {
  onDecision: internalMutationGeneric({
    args: decisionArgs,
    handler: async (ctx, decided) => {
      heard(decided.decision);
      await ctx.db.insert("decisions", decided);
      if (bugs.has(decided.decision)) throw new Error("The app has a bug");
    },
  }),
  countWords: internalActionGeneric({
    args: customModelArgs,
    returns: customModelReturns,
    handler: async (_ctx, { text = "", image }) => {
      if (image) throw new Error("This model only asked for text");
      if (text === "crash") throw new Error("Model is down");
      if (text === "no number") return { words: NaN };
      if (text === "gibberish") return null;
      return { words: text.split(" ").length / 10 };
    },
  }),
  seesPhotos: internalActionGeneric({
    args: customModelArgs,
    returns: customModelReturns,
    handler: async (_ctx, { image }) => {
      seesPhoto(image!);
      return { boat: 0.2 };
    },
  }),
};
const { onDecision, countWords, seesPhotos } = anyApi.app;

function setup(
  options: {
    nsfw?: number;
    explicit?: number;
    gore?: number;
    policy?: Partial<Policy>;
  } = {},
) {
  const t = convexTest({
    schema: defineSchema({
      decisions: defineTable(v.object(decisionArgs)),
    }),
    modules: {
      "./_generated/api.js": async () => ({}),
      "./app.ts": async () => app,
    },
  });
  const component = register(t, "moderation", options);
  const moderation = new Moderation(component, {
    policies: {
      photo: { models: [nsfw()], onDecision, ...options.policy },
      text: {
        models: [
          custom(countWords, {
            reads: ["text"],
            review: { words: 0.5 },
            block: { words: 0.8 },
          }),
        ],
        onDecision,
      },
    },
  });
  const settled = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  const store = () =>
    t.run(async (ctx) => await ctx.storage.store(new Blob(["pixels"])));
  const told = () =>
    t.run(async (ctx) =>
      (await ctx.db.query("decisions").collect()).map(
        ({ id, decision, source }) => [id, decision, source],
      ),
    );
  const get = (policy: "photo" | "text", id: string) =>
    t.run(async (ctx) => await moderation.get(ctx, policy, id));
  const list = async (decision?: "pending" | "allow" | "review" | "block") =>
    (
      await t.run(
        async (ctx) =>
          await moderation.list(ctx, {
            decision,
            paginationOpts: { numItems: 10, cursor: null },
          }),
      )
    ).page;
  return { t, moderation, settled, store, told, get, list };
}

const say = (count: number) => Array(count).fill("word").join(" ");

beforeEach(() => {
  bugs.clear();
  heard.mockClear();
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("check", () => {
  test.each([
    [0.49, "allow", []],
    [0.5, "review", ["nsfw"]],
    [0.85, "block", ["nsfw"]],
  ])("turns a score of %d into %s", async (score, decision, reasons) => {
    const { t, moderation } = setup({ nsfw: score });
    const outcome = await t.action(
      async (ctx) =>
        await moderation.check(ctx, "photo", { image: new Blob(["pixels"]) }),
    );
    expect(outcome).toEqual({ decision, reasons, scores: { nsfw: score } });
  });

  test.each([
    [{ explicit: 0.49, gore: 0.29 }, "allow", []],
    [{ explicit: 0.1, gore: 0.3 }, "review", ["gore"]],
    [{ explicit: 0.6, gore: 0.1 }, "block", ["explicit"]],
  ])(
    "quick() keeps its other limits: %o",
    async (scores, decision, reasons) => {
      const models = [quick({ block: { explicit: 0.6 } })];
      const { t, moderation } = setup({ ...scores, policy: { models } });
      const outcome = await t.action(
        async (ctx) =>
          await moderation.check(ctx, "photo", { image: new Blob(["pixels"]) }),
      );
      expect(outcome).toEqual({ decision, reasons, scores });
    },
  );

  test("takes a stored file, a blob or bytes", async () => {
    const { t, moderation, store } = setup();
    const id = await store();
    await t.action(async (ctx) => {
      for (const image of [id, new Blob(["pixels"]), new ArrayBuffer(8)]) {
        const { decision } = await moderation.check(ctx, "photo", { image });
        expect(decision).toBe("allow");
      }
    });
  });

  test("never allows what it could not check", async () => {
    const { t, moderation, store } = setup();
    const deleted = await store();
    await t.run(async (ctx) => await ctx.storage.delete(deleted));
    await t.action(async (ctx) => {
      const huge = new ArrayBuffer(10_000_001);
      expect(
        await moderation.check(ctx, "photo", { image: huge }),
      ).toMatchObject({ decision: "review", error: "too_large" });
      expect(
        await moderation.check(ctx, "photo", { image: deleted }),
      ).toMatchObject({ decision: "review", error: "missing" });
      expect(
        await moderation.check(ctx, "text", { text: "crash" }),
      ).toMatchObject({ decision: "review", error: "unavailable" });
      expect(
        await moderation.check(ctx, "text", { text: "no number" }),
      ).toMatchObject({ decision: "review", error: "unavailable" });
      expect(
        await moderation.check(ctx, "text", { text: "gibberish" }),
      ).toMatchObject({ decision: "review", error: "unsupported" });
    });
  });

  test("refuses content that no model in the policy reads", async () => {
    const { t, moderation } = setup();
    await t.action(async (ctx) => {
      await expect(
        moderation.check(ctx, "photo", { text: "hi" }),
      ).rejects.toThrow('No model in the "photo" policy reads text');
      await expect(
        moderation.check(ctx, "text", { image: new ArrayBuffer(8) }),
      ).rejects.toThrow('No model in the "text" policy reads image');
      await expect(moderation.check(ctx, "photo", {})).rejects.toThrow(
        "Nothing to moderate",
      );
    });
  });

  test("shows a model only what it reads", async () => {
    const limits = { reads: ["text" as const], block: { words: 0.8 } };
    const { t, moderation } = setup({
      policy: { models: [nsfw(), custom(countWords, limits)] },
    });
    const outcome = await t.action(
      async (ctx) =>
        await moderation.check(ctx, "photo", {
          text: say(1),
          image: new ArrayBuffer(8),
        }),
    );
    expect(outcome.decision).toBe("allow");
  });

  test("runs the built-in models before anything leaves", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { t, moderation } = setup({
      nsfw: 0.6,
      gore: 0.9,
      policy: { models: [nsfw(), openai(), quick()] },
    });
    const outcome = await t.action(
      async (ctx) =>
        await moderation.check(ctx, "photo", { image: new ArrayBuffer(8) }),
    );
    expect(outcome).toMatchObject({
      decision: "block",
      reasons: ["nsfw", "gore"],
      scores: { nsfw: 0.6, gore: 0.9 },
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  test("looks for words before text leaves", async () => {
    const calls = vi.fn(async () => Response.json({}));
    vi.stubGlobal("fetch", calls);
    const { t, moderation } = setup({
      policy: {
        models: [
          rules({ rude: "Is rude." }, { reads: ["text"] }),
          words(["jerk"]),
        ],
      },
    });
    const outcome = await t.action(
      async (ctx) =>
        await moderation.check(ctx, "photo", { text: "You JERK!" }),
    );
    expect(outcome).toEqual({
      decision: "block",
      scores: { words: 1 },
      reasons: ["words"],
    });
    expect(calls).not.toHaveBeenCalled();
  });

  test("sends words to review when told to", async () => {
    const { t, moderation } = setup({
      policy: { models: [words(["jerk"], { decision: "review" })] },
    });
    const decide = (text: string) =>
      t.action(
        async (ctx) =>
          (await moderation.check(ctx, "photo", { text })).decision,
      );
    expect(await decide("jerk")).toBe("review");
    expect(await decide("hello")).toBe("allow");
  });

  test("runs models in order and stops at the first block", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { t, moderation } = setup({
      nsfw: 1,
      policy: { models: [nsfw(), openai()] },
    });
    const outcome = await t.action(
      async (ctx) =>
        await moderation.check(ctx, "photo", { image: new ArrayBuffer(8) }),
    );
    expect(outcome.decision).toBe("block");
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("openai", () => {
  const answer = (flagged: boolean, score: number) =>
    vi.fn(async () =>
      Response.json({
        results: [
          {
            categories: { hate: flagged },
            category_scores: { hate: score },
            category_applied_input_types: { hate: ["text"] },
          },
        ],
      }),
    );
  const ask = async (model = openai()) => {
    const { t, moderation } = setup({ policy: { models: [model] } });
    return await t.action(
      async (ctx) => await moderation.check(ctx, "photo", { text: "hello" }),
    );
  };

  test("blocks what OpenAI flags unless there are limits", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    vi.stubGlobal("fetch", answer(true, 0.6));
    expect(await ask()).toMatchObject({ decision: "block", reasons: ["hate"] });
    expect(await ask(openai({ review: { hate: 0.5 } }))).toMatchObject({
      decision: "review",
      reasons: ["hate"],
    });
    expect(await ask(openai({ block: { hate: 0.7 } }))).toMatchObject({
      decision: "allow",
    });
    vi.stubGlobal("fetch", answer(false, null as unknown as number));
    expect(await ask(openai({ block: { hate: 0.7 } }))).toMatchObject({
      decision: "review",
      error: "unavailable",
    });
    vi.stubGlobal("fetch", answer(true, 0.6));
    // A misspelled category must not pass quietly.
    await expect(ask(openai({ block: { haet: 0.7 } }))).rejects.toThrow(
      "OpenAI does not check text for haet",
    );
  });

  test("does not take an empty answer for a check", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    const read = { hate: ["text"] };
    for (const result of [
      { flagged: false, categories: {}, category_applied_input_types: {} },
      { flagged: true, categories: {}, category_applied_input_types: read },
      {
        flagged: true,
        categories: { hate: false },
        category_applied_input_types: read,
      },
      {
        flagged: false,
        categories: { hate: false },
        category_applied_input_types: {},
      },
      {
        flagged: false,
        categories: { hate: null },
        category_applied_input_types: read,
      },
    ]) {
      const scored = { ...result, category_scores: {} };
      vi.stubGlobal("fetch", async () => Response.json({ results: [scored] }));
      expect(await ask()).toMatchObject({
        decision: "review",
        error: "unavailable",
      });
    }
  });

  test("keeps what OpenAI sends back out of the logs", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const status of [200, 500]) {
      vi.stubGlobal("fetch", async () => new Response("secret", { status }));
      expect(await ask()).toMatchObject({ error: "unavailable" });
    }
    const logged = log.mock.calls.flat().map(String).join();
    log.mockRestore();
    expect(logged).toContain("did not send valid JSON");
    expect(logged).toContain("answered 500");
    expect(logged).not.toContain("secret");
  });

  test("refuses limits that do not cover images", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    vi.stubGlobal("fetch", answer(false, 0));
    const { t, moderation } = setup({
      policy: { models: [openai({ block: { hate: 0.5 } })] },
    });
    const image = new Uint8Array([0xff, 0xd8, 0xff]).buffer;
    await t.action(async (ctx) => {
      await expect(moderation.check(ctx, "photo", { image })).rejects.toThrow(
        "OpenAI does not check image for hate",
      );
    });
  });

  test("can leave photos out", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    const fetch = answer(false, 0);
    vi.stubGlobal("fetch", fetch);
    const { t, moderation } = setup({
      policy: { models: [nsfw(), openai({ reads: ["text"] })] },
    });
    await t.action(async (ctx) => {
      await moderation.check(ctx, "photo", {
        text: "hello",
        image: new Uint8Array([0xff, 0xd8, 0xff]).buffer,
      });
    });
    const [[, request]] = fetch.mock.calls as unknown as [
      [string, RequestInit],
    ];
    expect(JSON.parse(request.body as string).input).toEqual([
      { type: "text", text: "hello" },
    ]);
  });

  test("says what is missing without a key", async () => {
    await expect(ask()).rejects.toThrow("openai() needs OPENAI_API_KEY");
  });
});

describe("photos for models elsewhere", () => {
  // The real files, with the engine that `register` leaves out.
  const real = import.meta.glob([
    "../component/**/*.ts",
    "!../component/**/*.test.ts",
  ]);
  const files = import.meta.glob<string>(
    "../../test-fixtures/venus-rotated.jpg",
    { query: "?inline", import: "default", eager: true },
  );
  const original = async () =>
    await (await fetch(Object.values(files)[0])).blob();
  const latin1 = (bytes: string | ArrayBuffer) =>
    typeof bytes === "string"
      ? atob(bytes)
      : new TextDecoder("latin1").decode(bytes);

  test.each([
    ["rules()", rules({ boat: "Shows a boat." }, { reads: ["text", "image"] })],
    ["openai()", openai({ block: { sexual: 0.9 } })],
    [
      "custom()",
      custom(seesPhotos, {
        reads: ["image"],
        block: { boat: 0.9 },
      }),
    ],
  ])("%s gets a small copy without metadata", async (_name, model) => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    const image = await original();
    expect(latin1(await image.arrayBuffer())).toContain("Exif");
    const { t, moderation } = setup({ policy: { models: [model] } });
    t.registerComponent("moderation", componentSchema, real);
    const seen: string[] = [];
    seesPhoto.mockImplementation((bytes) => void seen.push(latin1(bytes)));
    vi.stubGlobal("fetch", async (_url: string, { body }: { body: string }) => {
      seen.push(latin1(/data:image\/jpeg;base64,([^"]+)/.exec(body)![1]));
      return Response.json({
        answers: { boat: { type: "noul", noul: 0.2 } },
        results: [
          {
            categories: { sexual: false },
            category_scores: { sexual: 0.2 },
            category_applied_input_types: { sexual: ["image"] },
          },
        ],
      });
    });
    const outcome = await t.action(
      async (ctx) => await moderation.check(ctx, "photo", { image }),
    );
    expect(outcome.decision).toBe("allow");
    expect(seen).toHaveLength(1);
    expect(seen[0].slice(0, 2)).toBe("\xff\xd8");
    expect(seen[0]).not.toContain("Exif");
  });

  test("rules() leaves photos alone when told to read text", async () => {
    const { t, moderation } = setup({
      policy: {
        models: [nsfw(), rules({ spam: "Is spam." }, { reads: ["text"] })],
      },
    });
    const fetch = vi.fn(async (_url: string, _init: { body: string }) =>
      Response.json({ answers: { spam: { type: "noul", noul: 0.6 } } }),
    );
    vi.stubGlobal("fetch", fetch);
    const outcome = await t.action(
      async (ctx) =>
        await moderation.check(ctx, "photo", {
          text: "Buy now",
          image: new Blob(["pixels"]),
        }),
    );
    expect(outcome).toMatchObject({ decision: "review", reasons: ["spam"] });
    expect(JSON.parse(fetch.mock.calls[0][1].body).state).toEqual(["Buy now"]);
  });
});

describe("submit", () => {
  test("decides in the background and tells the app", async () => {
    const { t, moderation, settled, told, get } = setup();
    await t.run(async (ctx) => {
      await moderation.submit(ctx, "text", "a", { text: say(1) });
      await moderation.submit(ctx, "text", "b", { text: say(9) });
    });
    expect(await get("text", "a")).toMatchObject({ decision: "pending" });
    expect(await told()).toEqual([]);
    await settled();
    expect(await get("text", "a")).toMatchObject({ decision: "allow" });
    expect(await get("text", "b")).toMatchObject({
      decision: "block",
      reasons: ["words"],
      source: "model",
    });
    expect((await told()).sort()).toEqual([
      ["a", "allow", "model"],
      ["b", "block", "model"],
    ]);
  });

  test("only decides about the newest content", async () => {
    const { t, moderation, settled, told, get } = setup();
    await t.run(async (ctx) => {
      await moderation.submit(ctx, "text", "a", { text: say(1) });
      await moderation.submit(ctx, "text", "a", { text: say(9) });
    });
    await settled();
    expect(await get("text", "a")).toMatchObject({ decision: "block" });
    expect(await told()).toEqual([["a", "block", "model"]]);
  });

  test("goes to review when a model stays down", async () => {
    const { t, moderation, settled, told, get } = setup();
    await t.run(
      async (ctx) =>
        await moderation.submit(ctx, "text", "a", { text: "crash" }),
    );
    await settled();
    expect(await get("text", "a")).toMatchObject({
      decision: "review",
      error: "unavailable",
    });
    expect(await told()).toEqual([["a", "review", "model"]]);
  });

  test("tries again for a model that is down when another cannot read it", async () => {
    const { t, moderation } = setup({
      policy: {
        models: [
          custom(countWords, { reads: ["text"], block: { words: 1 } }),
          rules({ spam: "Is spam." }, { reads: ["text"] }),
        ],
      },
    });
    vi.stubGlobal("fetch", async () => new Response(null, { status: 500 }));
    const outcome = await t.action(
      async (ctx) =>
        await moderation.check(ctx, "photo", { text: "gibberish" }),
    );
    expect(outcome).toMatchObject({ decision: "review", error: "unavailable" });
  });

  test("forgets removed items, even while they are being checked", async () => {
    const { t, moderation, settled, told, get, list } = setup();
    await t.run(async (ctx) => {
      await moderation.submit(ctx, "text", "a", { text: say(9) });
      await moderation.report(ctx, "text", "a", { by: "ann" });
      await moderation.remove(ctx, "text", "a");
      await moderation.remove(ctx, "text", "never existed");
    });
    await settled();
    expect(await get("text", "a")).toBeNull();
    expect(await list("block")).toEqual([]);
    expect(await told()).toEqual([]);
  });
});

describe("when onDecision throws", () => {
  const start = async () => {
    const parts = setup();
    const { t, moderation, get } = parts;
    const submit = (count: number) =>
      t.run(
        async (ctx) =>
          await moderation.submit(ctx, "text", "a", { text: say(count) }),
      );
    const resolve = async (decision: "allow" | "block") => {
      const { version } = (await get("text", "a"))!;
      await t.run(
        async (ctx) =>
          await moderation.resolve(ctx, "text", "a", { version, decision }),
      );
    };
    await submit(1);
    await parts.settled();
    expect(await parts.told()).toEqual([["a", "allow", "model"]]);
    heard.mockClear();
    return { ...parts, submit, resolve };
  };

  test("keeps the decision, tries for a day, then stops", async () => {
    const { get, told, settled, resolve } = await start();
    bugs.add("block");
    const began = Date.now();
    await resolve("block");
    expect(await get("text", "a")).toMatchObject({ decision: "block" });
    await settled();
    expect(heard).toHaveBeenCalledTimes(10);
    expect((Date.now() - began) / 3_600_000).toBeCloseTo(24.3, 0);
    expect(await get("text", "a")).toMatchObject({ decision: "block" });
    expect(await told()).toEqual([["a", "allow", "model"]]);
  });

  test("tells the app once it works again", async () => {
    const { t, told, settled, resolve, list } = await start();
    bugs.add("block");
    await resolve("block");
    await vi.advanceTimersByTimeAsync(1500);
    await t.finishInProgressScheduledFunctions();
    expect(heard).toHaveBeenCalledTimes(2);
    bugs.clear();
    await settled();
    expect(heard).toHaveBeenCalledTimes(3);
    expect(await told()).toEqual([
      ["a", "allow", "model"],
      ["a", "block", "human"],
    ]);
    expect(await list("block")).toHaveLength(1);
  });

  test("never sends a decision that was replaced", async () => {
    const { told, settled, resolve } = await start();
    bugs.add("block");
    await resolve("block");
    await resolve("allow");
    bugs.clear();
    await settled();
    expect(await told()).toEqual([
      ["a", "allow", "model"],
      ["a", "allow", "human"],
    ]);
  });

  test.each(["submitted again", "removed"])(
    "says nothing about content that was %s",
    async (how) => {
      const { t, moderation, told, settled, resolve, submit } = await start();
      bugs.add("block");
      await resolve("block");
      bugs.clear();
      if (how === "removed") {
        await t.run(async (ctx) => await moderation.remove(ctx, "text", "a"));
      } else {
        await submit(6);
      }
      await settled();
      expect(await told()).toEqual([
        ["a", "allow", "model"],
        ...(how === "removed" ? [] : [["a", "review", "model"]]),
      ]);
    },
  );
});

describe("reports and people", () => {
  test("counts each reporter once", async () => {
    const { t, moderation, settled, store, get, list, told } = setup({
      policy: { reviewAfterReports: 2 },
    });
    const report = (by: string, reason?: string) =>
      t.run(
        async (ctx) =>
          await moderation.report(ctx, "photo", "p", { by, reason }),
      );
    vi.stubGlobal("fetch", async () => new Response("pixels"));
    const image = await store();
    await t.run(
      async (ctx) => await moderation.submit(ctx, "photo", "p", { image }),
    );
    await settled();
    await report("ann", "rude");
    await report("ann", "very rude");
    expect(await get("photo", "p")).toMatchObject({ decision: "allow" });
    await report("bob");
    expect(await get("photo", "p")).toMatchObject({
      decision: "review",
      source: "report",
    });
    expect(await told()).toEqual([
      ["p", "allow", "model"],
      ["p", "review", "report"],
    ]);
    expect(await list()).toMatchObject([
      {
        id: "p",
        reportCount: 2,
        reports: [{ by: "bob" }, { by: "ann", reason: "rude" }],
      },
    ]);
  });

  test("an edit does not get rid of open reports", async () => {
    const { t, moderation, settled, get, list } = setup();
    const submit = async () => {
      await t.run(
        async (ctx) =>
          await moderation.submit(ctx, "text", "p", { text: say(1) }),
      );
      await settled();
    };
    const report = (by: string) =>
      t.run(async (ctx) => await moderation.report(ctx, "text", "p", { by }));
    await report("ann");
    await submit();
    expect(await get("text", "p")).toMatchObject({ source: "report" });
    await submit();
    const [item] = await list();
    expect(item).toMatchObject({
      decision: "review",
      reportCount: 1,
      reports: [{ by: "ann" }],
    });

    await t.run(
      async (ctx) =>
        await moderation.resolve(ctx, "text", "p", {
          version: item.version,
          decision: "allow",
        }),
    );
    await submit();
    expect(await get("text", "p")).toMatchObject({ decision: "allow" });
    await report("ann");
    expect(await get("text", "p")).toMatchObject({ decision: "review" });
  });

  test("a person's decision stands until somebody new reports", async () => {
    const { t, moderation, get, list, told } = setup();
    const report = (by: string) =>
      t.run(async (ctx) => await moderation.report(ctx, "photo", "p", { by }));
    await report("ann");
    const { version } = (await get("photo", "p"))!;
    const allow = () =>
      t.run(
        async (ctx) =>
          await moderation.resolve(ctx, "photo", "p", {
            version,
            decision: "allow",
            by: "mod",
          }),
      );
    await allow();
    await report("ann");
    expect(await get("photo", "p")).toMatchObject({
      decision: "allow",
      source: "human",
    });
    await report("bob");
    // Sending the old verdict again must not clear a report nobody has seen.
    await expect(allow()).rejects.toThrow("since it was reviewed");
    expect(await get("photo", "p")).toMatchObject({ decision: "review" });
    expect(await list()).toMatchObject([
      { reportCount: 1, reports: [{ by: "bob" }] },
    ]);
    expect(await told()).toEqual([
      ["p", "review", "report"],
      ["p", "allow", "human"],
      ["p", "review", "report"],
    ]);
  });

  test("content that was never submitted can be reported", async () => {
    const { t, moderation, get, list } = setup({
      policy: { reviewAfterReports: 2 },
    });
    const report = (by: string) =>
      t.run(async (ctx) => await moderation.report(ctx, "photo", "p", { by }));
    await report("ann");
    expect(await get("photo", "p")).toBeNull();
    await report("bob");
    expect(await get("photo", "p")).toMatchObject({ decision: "review" });
    expect(await list()).toMatchObject([{ id: "p", reportCount: 2 }]);
  });

  test("a decision about replaced or removed content is refused", async () => {
    const { t, moderation, settled, get } = setup();
    const submit = (text: string) =>
      t.run(async (ctx) => await moderation.submit(ctx, "text", "a", { text }));
    await submit(say(6));
    await settled();
    const { version } = (await get("text", "a"))!;
    const allow = () =>
      t.run(
        async (ctx) =>
          await moderation.resolve(ctx, "text", "a", {
            version,
            decision: "allow",
          }),
      );
    await submit(say(9));
    await expect(allow()).rejects.toThrow("since it was reviewed");
    await settled();
    expect(await get("text", "a")).toMatchObject({ decision: "block" });
    await t.run(async (ctx) => await moderation.remove(ctx, "text", "a"));
    await expect(allow()).rejects.toThrow("since it was reviewed");
  });

  test("a person can decide before the model does", async () => {
    const { t, moderation, settled, get, told } = setup();
    await t.run(async (ctx) => {
      await moderation.submit(ctx, "text", "a", { text: say(9) });
      const { version } = (await moderation.get(ctx, "text", "a"))!;
      await moderation.resolve(ctx, "text", "a", {
        version,
        decision: "allow",
      });
    });
    await settled();
    expect(await get("text", "a")).toMatchObject({
      decision: "allow",
      source: "human",
    });
    expect(await told()).toEqual([["a", "allow", "human"]]);
  });

  test("reports during a check count once it allows the content", async () => {
    const { t, moderation, settled, get } = setup();
    await t.run(async (ctx) => {
      await moderation.submit(ctx, "text", "a", { text: say(1) });
      await moderation.report(ctx, "text", "a", { by: "ann" });
    });
    await settled();
    expect(await get("text", "a")).toMatchObject({
      decision: "review",
      source: "report",
    });
  });
});

test("limits that make no sense fail right away", () => {
  expect(() =>
    rules({ spam: "Is spam." }, { reads: ["text"], block: 90 }),
  ).toThrow("Moderation limits go from 0 to 1, not 90");
  expect(() => custom(countWords, { reads: [], block: { words: 1 } })).toThrow(
    "has to read",
  );
  expect(() => custom(countWords, { reads: ["text"] })).toThrow(
    "would allow everything",
  );
  expect(() => openai({ review: {} })).toThrow("would allow everything");
  expect(() => words([])).toThrow("needs words");
  expect(() => words(["jerk", "..."])).toThrow("needs words");
  const misspelled = { review: { goer: 0.2 } } as object;
  expect(() => quick(misspelled)).toThrow('not "goer"');
});

test("types", () => {
  type Check = ReturnType<typeof setup>["moderation"]["check"];
  expectTypeOf<Parameters<Check>[1]>().toEqualTypeOf<"photo" | "text">();
  expectTypeOf<Awaited<ReturnType<Check>>>().toEqualTypeOf<Outcome>();
});
