import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { decisionArgs } from "convex-image-moderation";
import {
  action,
  internalMutation,
  mutation,
  query,
} from "./_generated/server.js";
import { moderation } from "./moderation.js";

// A real app would take `author`, `reporter` and `moderator` from `ctx.auth`, and
// check that whoever calls `reviewQueue` and `resolve` is allowed to.

export const generateUploadUrl = mutation({
  args: {},
  returns: v.string(),
  handler: async (ctx) => await ctx.storage.generateUploadUrl(),
});

export const create = mutation({
  args: {
    author: v.string(),
    text: v.string(),
    image: v.optional(v.id("_storage")),
  },
  returns: v.id("posts"),
  handler: async (ctx, post) => {
    const id = await ctx.db.insert("posts", { ...post, visible: false });
    await moderation.submit(ctx, "post", id, {
      text: post.text,
      image: post.image,
    });
    return id;
  },
});

export const onDecision = internalMutation({
  args: { ...decisionArgs, id: v.id("posts") },
  returns: v.null(),
  handler: async (ctx, { id, decision }) => {
    if (!(await ctx.db.get("posts", id))) return null;
    await ctx.db.patch("posts", id, { visible: decision === "allow" });
    return null;
  },
});

export const feed = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const posts = await ctx.db
      .query("posts")
      .withIndex("by_visible", (q) => q.eq("visible", true))
      .order("desc")
      .paginate(paginationOpts);
    const page = [];
    for (const { image, ...post } of posts.page) {
      // `visible` finds posts fast, but the component has the last word. If
      // `onDecision` ever fails, `visible` is out of date and this is not.
      const standing = await moderation.get(ctx, "post", post._id);
      if (standing?.decision !== "allow") continue;
      const imageUrl = image && (await ctx.storage.getUrl(image));
      page.push({ ...post, imageUrl });
    }
    return { ...posts, page };
  },
});

export const mine = query({
  args: { author: v.string() },
  handler: async (ctx, { author }) => {
    const posts = await ctx.db
      .query("posts")
      .withIndex("by_author", (q) => q.eq("author", author))
      .order("desc")
      .take(20);
    return await Promise.all(
      posts.map(async (post) => ({
        ...post,
        moderation: await moderation.get(ctx, "post", post._id),
      })),
    );
  },
});

export const report = mutation({
  args: { id: v.id("posts"), reporter: v.string(), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, { id, reporter, reason }) => {
    await moderation.report(ctx, "post", id, { by: reporter, reason });
    return null;
  },
});

export const remove = mutation({
  args: { id: v.id("posts") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const post = await ctx.db.get("posts", id);
    if (!post) return null;
    await moderation.remove(ctx, "post", id);
    if (post.image) await ctx.storage.delete(post.image);
    await ctx.db.delete("posts", id);
    return null;
  },
});

export const reviewQueue = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const items = await moderation.list(ctx, {
      policy: "post",
      paginationOpts,
    });
    const page = await Promise.all(
      items.page.map(async (item) => {
        const id = ctx.db.normalizeId("posts", item.id);
        const post = id && (await ctx.db.get("posts", id));
        const imageUrl = post?.image && (await ctx.storage.getUrl(post.image));
        return { ...item, text: post?.text, imageUrl };
      }),
    );
    return { ...items, page };
  },
});

export const resolve = mutation({
  args: {
    id: v.id("posts"),
    version: v.string(),
    decision: v.union(v.literal("allow"), v.literal("block")),
    moderator: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { id, version, decision, moderator }) => {
    await moderation.resolve(ctx, "post", id, {
      version,
      decision,
      by: moderator,
    });
    return null;
  },
});

/** Checks a photo as soon as it is picked, before the post is sent. Stores no decision. */
export const checkPhoto = action({
  args: { image: v.id("_storage") },
  handler: async (ctx, { image }) => {
    const outcome = await moderation.check(ctx, "post", { image });
    if (outcome.decision === "block") await ctx.storage.delete(image);
    return outcome;
  },
});
