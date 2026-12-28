import {
  useAction,
  useMutation,
  usePaginatedQuery,
  useQuery,
} from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import portrait from "../../test-fixtures/astronaut.jpg";
import nude from "../../test-fixtures/venus.jpg";

const me =
  (sessionStorage.me ??= `guest-${Math.random().toString(36).slice(2, 6)}`);

type Post = FunctionReturnType<typeof api.posts.mine>[number];
type Decision = "pending" | "allow" | "review" | "block";

const LABELS: Record<Decision, string> = {
  pending: "Checking",
  allow: "Allowed",
  review: "In review",
  block: "Blocked",
};

export default function App() {
  return (
    <main>
      <header>
        <h1>Convex Image Moderation</h1>
        <p>
          Post something. The photo is scored inside this Convex deployment, and
          nobody sees the post until it is allowed.
        </p>
      </header>
      <div className="columns">
        <section aria-labelledby="yours">
          <h2 id="yours">Your posts</h2>
          <Composer />
          <Mine />
        </section>
        <section aria-labelledby="feed">
          <h2 id="feed">What everyone sees</h2>
          <Feed />
        </section>
        <section aria-labelledby="queue">
          <h2 id="queue">What moderators see</h2>
          <Queue />
        </section>
      </div>
      <Playground />
    </main>
  );
}

function Composer() {
  const generateUploadUrl = useMutation(api.posts.generateUploadUrl);
  const create = useMutation(api.posts.create);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  async function send(file?: Blob, caption = text) {
    setBusy(true);
    setProblem(undefined);
    try {
      let image: Id<"_storage"> | undefined;
      if (file) {
        const response = await fetch(await generateUploadUrl(), {
          method: "POST",
          headers: { "Content-Type": file.type },
          body: file,
        });
        if (!response.ok) throw new Error("The upload did not finish.");
        image = (await response.json()).storageId;
      }
      await create({ author: me, text: caption, image });
      setText("");
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const sample = async (url: string, caption: string) =>
    await send(await (await fetch(url)).blob(), caption);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (text.trim()) void send();
  }

  return (
    <form className="composer" onSubmit={submit}>
      <label htmlFor="text">Say something</label>
      <textarea
        id="text"
        rows={2}
        value={text}
        placeholder="Try an email address, or the word jerk"
        onChange={(event) => setText(event.target.value)}
      />
      <div className="row">
        <button className="primary" disabled={busy || !text.trim()}>
          Post text
        </button>
        <label className={busy ? "button disabled" : "button"}>
          Choose a photo
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void send(file);
            }}
          />
        </label>
      </div>
      <p className="hint">Or post a sample</p>
      <div className="row">
        <button
          type="button"
          disabled={busy}
          onClick={() => void sample(portrait, "Portrait")}
        >
          Portrait
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void sample(nude, "Nude painting")}
        >
          Nude painting
        </button>
      </div>
      {problem && <p role="alert">{problem}</p>}
    </form>
  );
}

function Mine() {
  const posts = useQuery(api.posts.mine, { author: me });
  const remove = useMutation(api.posts.remove);
  if (!posts?.length) return null;
  return (
    <ul className="cards">
      {posts.map((post) => (
        <li key={post._id} className="card">
          <Verdict moderation={post.moderation} />
          {post.text && <p>{post.text}</p>}
          <Scores moderation={post.moderation} />
          <button onClick={() => void remove({ id: post._id })}>Delete</button>
        </li>
      ))}
    </ul>
  );
}

function Verdict({ moderation }: { moderation: Post["moderation"] }) {
  if (!moderation) return null;
  const { decision, source, error } = moderation;
  const by = { model: "", report: "after a report", human: "by a moderator" };
  return (
    <p className={`verdict ${decision}`}>
      <strong>{LABELS[decision]}</strong>{" "}
      {error ? `could not be checked: ${error.replace("_", " ")}` : by[source]}
    </p>
  );
}

function Scores({
  moderation,
}: {
  moderation: Pick<NonNullable<Post["moderation"]>, "scores"> | null;
}) {
  const scores = Object.entries(moderation?.scores ?? {});
  if (!scores.length) return null;
  return (
    <dl className="scores">
      {scores.map(([name, score]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>
            <meter
              min={0}
              max={1}
              low={0.5}
              high={0.85}
              optimum={0}
              value={score}
            />
            {score.toFixed(2)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Feed() {
  const {
    results: posts,
    status,
    loadMore,
  } = usePaginatedQuery(api.posts.feed, {}, { initialNumItems: 20 });
  const report = useMutation(api.posts.report);
  // The feed leaves hidden posts out, so a page can be empty with more behind it.
  const skip = !posts.length && status === "CanLoadMore";
  useEffect(() => {
    if (skip) loadMore(20);
  }, [skip, loadMore]);
  if (!posts.length)
    return status === "Exhausted" ? (
      <p className="empty">Allowed posts show up here.</p>
    ) : null;
  return (
    <>
      <ul className="cards">
        {posts.map((post) => (
          <li key={post._id} className="card">
            {post.imageUrl && (
              <img src={post.imageUrl} alt={`Posted by ${post.author}`} />
            )}
            {post.text && <p>{post.text}</p>}
            <div className="row">
              <span className="author">{post.author}</span>
              <button
                onClick={() =>
                  void report({
                    id: post._id,
                    reporter: me,
                    reason: "Reported from the demo",
                  })
                }
              >
                Report
              </button>
            </div>
          </li>
        ))}
      </ul>
      {status === "CanLoadMore" && (
        <button onClick={() => loadMore(20)}>Show more</button>
      )}
    </>
  );
}

function Queue() {
  const { results, status, loadMore } = usePaginatedQuery(
    api.posts.reviewQueue,
    {},
    { initialNumItems: 10 },
  );
  const resolve = useMutation(api.posts.resolve);
  if (status === "LoadingFirstPage") return null;
  if (!results.length) return <p className="empty">Nothing to review.</p>;
  return (
    <>
      <ul className="cards">
        {results.map((item) => (
          <li key={item.id} className="card">
            {item.imageUrl && (
              <details>
                <summary>Show the photo</summary>
                <img src={item.imageUrl} alt="The photo in question" />
              </details>
            )}
            {item.text && <p>{item.text}</p>}
            {item.error && (
              <p>Could not be checked: {item.error.replace("_", " ")}</p>
            )}
            {item.reports.map((report) => (
              <p key={report.by}>
                {report.by}: “{report.reason}”
              </p>
            ))}
            <Scores moderation={item} />
            <div className="row">
              {(["allow", "block"] as const).map((decision) => (
                <button
                  key={decision}
                  onClick={() =>
                    void resolve({
                      id: item.id as Id<"posts">,
                      version: item.version,
                      decision,
                      moderator: me,
                    })
                  }
                >
                  {decision === "allow" ? "Allow" : "Block"}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ul>
      {status === "CanLoadMore" && (
        <button onClick={() => loadMore(10)}>Show more</button>
      )}
    </>
  );
}

const MODELS = [
  "typesafe/jev-1.14",
  "cloudflare/clef-2",
  "google/gemini-decision-2",
  "microsoft/microsoft-decision-1.1",
  "quick() and nsfw()",
  "quick()",
  "nsfw()",
];

function Preview({ photo }: { photo: Blob }) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(photo);
    image.current!.src = url;
    return () => URL.revokeObjectURL(url);
  }, [photo]);
  return <img ref={image} alt="The photo to check" />;
}

function Playground() {
  const check = useAction(api.playground.check);
  const [model, setModel] = useState(MODELS[0]);
  const [rule, setRule] = useState("Somebody wears a spacesuit.");
  const [photo, setPhoto] = useState<Blob>();
  const [last, setLast] = useState<{
    asked: { model: string; rule: string; photo?: Blob };
    outcome?: FunctionReturnType<typeof api.playground.check>;
    problem?: string;
  }>();
  const [busy, setBusy] = useState(false);
  // An answer belongs to what was asked, not to what is on the screen now.
  const current =
    last?.asked.model === model &&
    last.asked.rule === rule &&
    last.asked.photo === photo;
  const { outcome, problem } = (current && last) || {};

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setLast(undefined);
    const asked = { model, rule, photo };
    try {
      const image = await photo!.arrayBuffer();
      setLast({ asked, outcome: await check({ model, rule, image }) });
    } catch (error) {
      const problem =
        error instanceof ConvexError ? String(error.data) : String(error);
      setLast({ asked, problem });
    } finally {
      setBusy(false);
    }
  }

  const builtIn = model.endsWith("()");
  return (
    <section className="playground" aria-labelledby="playground">
      <h2 id="playground">Try a model</h2>
      <p>
        The first four are decision models. They answer a rule you write, and
        get a small copy of the photo through the Convex AI Gateway. The others
        run inside this deployment.
      </p>
      <form className="composer" onSubmit={(event) => void submit(event)}>
        <label htmlFor="model">Model</label>
        <select
          id="model"
          value={model}
          onChange={(event) => setModel(event.target.value)}
        >
          {MODELS.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        {!builtIn && (
          <>
            <label htmlFor="rule">Rule</label>
            <input
              id="rule"
              value={rule}
              onChange={(event) => setRule(event.target.value)}
            />
          </>
        )}
        <div className="row">
          <button
            type="button"
            onClick={() =>
              void fetch(portrait).then(async (r) => setPhoto(await r.blob()))
            }
          >
            Portrait
          </button>
          <button
            type="button"
            onClick={() =>
              void fetch(nude).then(async (r) => setPhoto(await r.blob()))
            }
          >
            Nude painting
          </button>
          <label className="button">
            Choose a photo
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) setPhoto(file);
              }}
            />
          </label>
        </div>
        <button
          className="primary"
          disabled={busy || !photo || (!builtIn && !rule.trim())}
        >
          {busy ? "Checking" : "Check"}
        </button>
      </form>
      <div className="card result">
        {photo ? (
          <Preview photo={photo} />
        ) : (
          <p className="hint">Pick a photo to see what the model says.</p>
        )}
        {problem && <p role="alert">{problem}</p>}
        {outcome && (
          <>
            <p className={`verdict ${outcome.decision}`}>
              <strong>{LABELS[outcome.decision]}</strong>{" "}
              {outcome.error
                ? `could not be checked: ${outcome.error.replace("_", " ")}`
                : `in ${outcome.ms} ms`}
            </p>
            <Scores moderation={outcome} />
          </>
        )}
      </div>
    </section>
  );
}
