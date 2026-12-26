import assert from "node:assert/strict";
import { test } from "node:test";

import { onRequest } from "../functions/api/[[path]].js";
import { createEnv, createRequest } from "./api-helpers.mjs";

const endpoint = "https://duomiapi.com/api/gemini/nano-banana";
const model = "gemini-nano-banana-3";
const prompt = "一张中文海报";
const task = { id: "banana-1", model, prompt, media_type: "image", size: "2K", quality: "auto" };

function submit(env, params = {}) {
  return onRequest({ env, request: createRequest("/images/generations", { model, prompt, ...params }) });
}

function poll(env) {
  return onRequest({ env, request: createRequest("/tasks/banana-1", {}, "GET") });
}

test("Banana 3 defaults to 2K and consumes one image credit", async (t) => {
  const env = createEnv();
  const upstream = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ code: 200, msg: "success", data: { task_id: task.id } }));
  const response = await submit(env, { n: 4 });
  assert.deepEqual(await response.json(), { id: task.id });
  const [url, options] = upstream.mock.calls[0].arguments;
  assert.equal(url, endpoint);
  assert.equal(options.method, "POST");
  assert.equal(options.headers.Authorization, env.DUOMI_API_KEY);
  assert.deepEqual(JSON.parse(options.body), { model, prompt, aspect_ratio: "auto", image_size: "2K" });
  const insert = env.DB.statements.find(({ sql }) => sql.includes("INSERT INTO image_tasks"));
  assert.deepEqual(insert.args.slice(0, 7), [task.id, "user-1", prompt, model, "2K", "auto", 1]);
  const usage = env.DB.statements.filter(({ sql }) => sql.includes("UPDATE users SET used_total"));
  assert.equal(usage.length, 1);
  assert.equal(usage[0].args[0], 1);
});

test("Banana 3 rejects new 1K tasks before calling the provider or charging quota", async (t) => {
  const env = createEnv();
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const response = await submit(env, { image_size: "1K" });
  assert.equal(response.status, 400);
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal(env.DB.statements.length, 0);
});

test("Banana 3 sends multiple references and saves their association at 4K", async (t) => {
  const env = createEnv();
  const upstream = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ code: 200, data: { task_id: task.id } }));
  const image_urls = ["a", "b"].map((key) => `https://example.com/api/files/references%2Fuser-1%2F${key}.png`);
  const params = { aspect_ratio: "21:9", image_size: "4K", image_urls };
  assert.equal((await submit(env, params)).status, 200);
  assert.deepEqual(JSON.parse(upstream.mock.calls[0].arguments[1].body), { model, prompt, ...params });
  assert.equal(env.DB.statements.filter(({ sql }) => sql.includes("INTO task_reference_images")).length, 2);
});

test("rejects other Gemini models and invalid Banana inputs before making requests", async (t) => {
  const env = createEnv();
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  for (const params of [
    { model: "gemini-3.1-flash-image-preview" }, { model: "gemini-nano-banana-2.1" },
    { model: "gemini-3-pro-image-preview" }, { model: "gemini-2.5-flash-image" },
    { prompt: " " }, { aspect_ratio: "7:1" }, { image_size: "2k" },
    { image_urls: "bad" }, { image_urls: [123] }, { image_urls: Array(11).fill("https://example.com/a") },
  ]) {
    assert.equal((await submit(env, params)).status, 400, JSON.stringify(params));
  }
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal(env.DB.statements.length, 0);
});

test("Banana business errors and missing task IDs never consume quota", async (t) => {
  const env = createEnv({ task });
  const error = { code: 400, msg: "请求失败，API账户余额不足或没有权限", data: null };
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json(error));
  for (const request of [submit, poll]) {
    const response = await request(env);
    assert.equal(response.status, 502);
    assert.equal((await response.json()).message, error.msg);
  }
  upstream.mock.mockImplementation(async () => Response.json({ code: 200, data: {} }));
  assert.equal((await submit(env)).status, 502);
  assert.equal(env.DB.statements.length, 0);
});

test("Banana polling still saves nested image results for existing 1K tasks", async (t) => {
  const env = createEnv({ task: { ...task, size: "1K" } });
  const image = "https://cdn.example.com/result.png";
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({
    code: 200, msg: "success",
    data: { task_id: task.id, state: "succeeded", status: "3", data: { images: [{ url: image }] } },
  }));
  const result = await (await poll(env)).json();
  const [url, options] = upstream.mock.calls[0].arguments;
  assert.equal(url, endpoint + "/" + task.id);
  assert.equal(options.headers.Authorization, env.DUOMI_API_KEY);
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.images, [image]);
  const works = env.DB.statements.filter(({ sql }) => sql.includes("INTO works"));
  assert.equal(works.length, 1);
  assert.deepEqual(works[0].args.slice(2, 7), [task.id, image, prompt, model, "1K"]);
});

test("failed Banana tasks return the provider message without creating a work", async (t) => {
  const env = createEnv({ task });
  t.mock.method(globalThis, "fetch", async () => Response.json({
    code: 200, msg: "success", data: { state: "failed", msg: "生成失败", status: "4" },
  }));
  const result = await (await poll(env)).json();
  assert.equal(result.status, "failed");
  assert.equal(result.message, "生成失败");
  assert.deepEqual(result.images, []);
  assert.ok(!env.DB.statements.some(({ sql }) => sql.includes("INTO works")));
});
