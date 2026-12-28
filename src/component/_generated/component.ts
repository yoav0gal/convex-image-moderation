/* eslint-disable */
/**
 * Generated `ComponentApi` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type { FunctionReference } from "convex/server";

/**
 * A utility for referencing a Convex component's exposed API.
 *
 * Useful when expecting a parameter like `components.myComponent`.
 * Usage:
 * ```ts
 * async function myFunction(ctx: QueryCtx, component: ComponentApi) {
 *   return ctx.runQuery(component.someFile.someQuery, { ...args });
 * }
 * ```
 */
export type ComponentApi<Name extends string | undefined = string | undefined> =
  {
    check: {
      now: FunctionReference<
        "action",
        "internal",
        {
          image?: ArrayBuffer;
          models: Array<
            | {
                block?: Record<string, number>;
                review?: Record<string, number>;
                type: "nsfw";
              }
            | {
                block?: Record<string, number>;
                review?: Record<string, number>;
                type: "quick";
              }
            | {
                block?: Record<string, number>;
                review?: Record<string, number>;
                type: "words";
                words: Array<string>;
              }
            | {
                block?: Record<string, number>;
                model: string;
                reads: Array<"text" | "image">;
                review?: Record<string, number>;
                rules: Record<string, string>;
                type: "rules";
              }
            | {
                block?: Record<string, number>;
                model: string;
                reads: Array<"text" | "image">;
                review?: Record<string, number>;
                type: "openai";
              }
            | {
                block?: Record<string, number>;
                handle: string;
                reads: Array<"text" | "image">;
                review?: Record<string, number>;
                shrink?: boolean;
                type: "custom";
              }
          >;
          text?: string;
        },
        {
          decision: "allow" | "review" | "block";
          error?:
            | "unsupported"
            | "corrupt"
            | "animated"
            | "too_large"
            | "missing"
            | "unavailable";
          reasons: Array<string>;
          scores: Record<string, number>;
        },
        Name
      >;
    };
    items: {
      get: FunctionReference<
        "query",
        "internal",
        { id: string; policy: string },
        {
          decision: "pending" | "allow" | "review" | "block";
          error?:
            | "unsupported"
            | "corrupt"
            | "animated"
            | "too_large"
            | "missing"
            | "unavailable";
          reasons: Array<string>;
          scores: Record<string, number>;
          source: "model" | "report" | "human";
          version: string;
        } | null,
        Name
      >;
      list: FunctionReference<
        "query",
        "internal",
        {
          decision: "pending" | "allow" | "review" | "block";
          paginationOpts: {
            cursor: string | null;
            endCursor?: string | null;
            id?: number;
            maximumBytesRead?: number;
            maximumRowsRead?: number;
            numItems: number;
          };
          policy?: string;
        },
        {
          continueCursor: string;
          isDone: boolean;
          page: Array<{
            by?: string;
            decision: "pending" | "allow" | "review" | "block";
            error?:
              | "unsupported"
              | "corrupt"
              | "animated"
              | "too_large"
              | "missing"
              | "unavailable";
            id: string;
            note?: string;
            policy: string;
            reasons: Array<string>;
            reportCount: number;
            reports: Array<{ at: number; by: string; reason?: string }>;
            scores: Record<string, number>;
            source: "model" | "report" | "human";
            version: string;
          }>;
          pageStatus?: "SplitRecommended" | "SplitRequired" | null;
          splitCursor?: string | null;
        },
        Name
      >;
      remove: FunctionReference<
        "mutation",
        "internal",
        { id: string; policy: string },
        null,
        Name
      >;
      report: FunctionReference<
        "mutation",
        "internal",
        {
          by: string;
          id: string;
          onDecision?: string;
          policy: string;
          reason?: string;
          reviewAfterReports: number;
        },
        null,
        Name
      >;
      resolve: FunctionReference<
        "mutation",
        "internal",
        {
          by?: string;
          decision: "allow" | "block";
          id: string;
          note?: string;
          onDecision?: string;
          policy: string;
          version: string;
        },
        null,
        Name
      >;
      submit: FunctionReference<
        "mutation",
        "internal",
        {
          id: string;
          imageUrl?: string;
          maxParallelism: number;
          models: Array<
            | {
                block?: Record<string, number>;
                review?: Record<string, number>;
                type: "nsfw";
              }
            | {
                block?: Record<string, number>;
                review?: Record<string, number>;
                type: "quick";
              }
            | {
                block?: Record<string, number>;
                review?: Record<string, number>;
                type: "words";
                words: Array<string>;
              }
            | {
                block?: Record<string, number>;
                model: string;
                reads: Array<"text" | "image">;
                review?: Record<string, number>;
                rules: Record<string, string>;
                type: "rules";
              }
            | {
                block?: Record<string, number>;
                model: string;
                reads: Array<"text" | "image">;
                review?: Record<string, number>;
                type: "openai";
              }
            | {
                block?: Record<string, number>;
                handle: string;
                reads: Array<"text" | "image">;
                review?: Record<string, number>;
                shrink?: boolean;
                type: "custom";
              }
          >;
          onDecision?: string;
          policy: string;
          reviewAfterReports: number;
          text?: string;
        },
        null,
        Name
      >;
    };
  };
