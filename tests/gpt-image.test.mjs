import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequest } from "../functions/api/[[path]].js";
import { createEnv, createRequest } from "./api-helpers.mjs";

const flare = "gpt-image-2.6-flare";
const sunburst = "gpt-image-2.6-sunburst";
const prompt = "秋日湖畔的一艘帆船";

function generate(env, params = {}) {
  return onRequest({ env, request: createRequest("/images/generations", { prompt, ...params }) });
}

test("GPT Image defaults to 2.6 Flare and omits automatic quality upstream", async (t) => {
  const env = createEnv();
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({ id: "flare-task" }));
  const result = await generate(env, { quality: "auto" });
  assert.deepEqual(await result.json(), { id: "flare-task" });
  const [url, options] = upstream.mock.calls[0].arguments;
  assert.equal(url, "https://duomiapi.com/v1/images/generations?async=true");
  assert.equal(options.method, "POST");
  assert.equal(options.headers.Authorization, `Bearer ${env.DUOMI_API_KEY}`);
  assert.deepEqual(JSON.parse(options.body), { model: flare, prompt, n: 1, size: "auto" });
  const insert = env.DB.statements.find(({ sql }) => sql.includes("INSERT INTO image_tasks"));
  assert.deepEqual(insert.args.slice(2, 7), [prompt, flare, "auto", "auto", 1]);
});

test("2.6 Sunburst preserves 4K, reference images, quality and per-image quota", async (t) => {
  const env = createEnv();
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({ id: "sun-task" }));
  const image = ["a", "b"].map((key) => `https://example.com/api/files/references%2Fuser-1%2F${key}.png`);
  const params = { model: sunburst, size: "3840x2160", quality: "high", n: 2, image };
  const result = await generate(env, params);
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(upstream.mock.calls[0].arguments[1].body), { prompt, ...params });
  const insert = env.DB.statements.find(({ sql }) => sql.includes("INSERT INTO image_tasks"));
  assert.deepEqual(insert.args.slice(2, 7), [prompt, sunburst, params.size, "high", 2]);
  assert.equal(env.DB.statements.filter(({ sql }) => sql.includes("INTO task_reference_images")).length, 2);
  assert.equal(env.DB.statements.find(({ sql }) => sql.includes("UPDATE users SET used_total")).args[0], 2);
});

test("GPT Image accepts a single reference URL and 5000 Unicode characters", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({ id: "single" }));
  const params = { model: flare, image: "https://example.com/ref.jpg", prompt: "🌅".repeat(5000), quality: "low" };
  assert.equal((await generate(createEnv(), params)).status, 200);
  const body = JSON.parse(upstream.mock.calls[0].arguments[1].body);
  assert.deepEqual(body.image, [params.image]);
  assert.equal(body.prompt, params.prompt);
  assert.equal(body.quality, "low");
});

test("invalid GPT Image settings and missing task IDs cannot consume quota", async (t) => {
  const env = createEnv();
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  for (const params of [{ model: "gpt-image-2" }, { prompt: "图".repeat(5001) }, { quality: "ultra" }]) {
    assert.equal((await generate(env, params)).status, 400);
  }
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal((await generate(env, { model: sunburst })).status, 502);
  assert.equal(env.DB.statements.length, 0);
});

test("polling saves the requested GPT Image model with its result", async (t) => {
  const task = { id: "sun-task", model: sunburst, prompt, size: "16:9", quality: "medium", media_type: "image" };
  const env = createEnv({ task });
  const url = "https://cdn.example.com/result.png";
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({ status: "succeeded", images: [url] }));
  const response = await onRequest({ env, request: createRequest("/tasks/sun-task", {}, "GET") });
  assert.equal(upstream.mock.calls[0].arguments[0], "https://duomiapi.com/v1/tasks/sun-task");
  assert.deepEqual((await response.json()).images, [url]);
  const work = env.DB.statements.find(({ sql }) => sql.includes("INTO works"));
  assert.deepEqual(work.args.slice(2, 8), [task.id, url, prompt, sunburst, "16:9", "medium"]);
});
