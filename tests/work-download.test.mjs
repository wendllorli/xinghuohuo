import assert from "node:assert/strict";
import { test } from "node:test";
import { onRequest } from "../functions/api/[[path]].js";
import { createEnv, createRequest } from "./api-helpers.mjs";

const image = { id: "work-1", userId: "user-1", mediaType: "image", url: "https://cdn.example.com/photo?sig=a%2Fb" };
const path = "/works/download?id=work-1";

function download(work = image, url = path) {
  return onRequest({ env: createEnv({ work }), request: createRequest(url, {}, "GET") });
}

test("work downloads require login and ownership before any provider request", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const sessionless = new Request("https://example.com/api" + path);
  assert.equal((await onRequest({ env: createEnv({ work: image }), request: sessionless })).status, 401);
  assert.equal((await download(image, "/works/download")).status, 400);
  assert.equal((await download(image, path + "-absent")).status, 404);
  assert.equal((await download({ ...image, userId: "user-2" })).status, 404);
  assert.equal(upstream.mock.callCount(), 0);
});

test("work download preserves original bytes without forwarding credentials or provider headers", async (t) => {
  const bytes = new Uint8Array([0xff, 0xd8, 0x01, 0x00, 0xff, 0xd9]);
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(bytes, {
    headers: { "Content-Type": "image/jpeg; charset=binary", "Set-Cookie": "unused=true" },
  }));
  const result = await download(image, path + "&url=https://other.example.com/file");
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("content-type"), "image/jpeg");
  assert.equal(result.headers.get("content-disposition"), "attachment");
  assert.match(result.headers.get("cache-control"), /no-store/);
  assert.equal(result.headers.get("set-cookie"), null);
  assert.deepEqual(new Uint8Array(await result.arrayBuffer()), bytes);
  const [url, options] = upstream.mock.calls[0].arguments;
  assert.equal(url, image.url);
  assert.equal(options.redirect, "manual");
  assert.equal(options.headers, undefined);
});

test("video downloads support CDN redirects and binary responses", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch", async (src) => src === image.url
    ? new Response(null, { status: 302, headers: { location: "/output.mp4?signature=test" } })
    : new Response("original video", { headers: { "Content-Type": "application/octet-stream" } }));
  const result = await download({ ...image, mediaType: "video" });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("content-type"), "video/mp4");
  assert.equal(await result.text(), "original video");
  assert.equal(upstream.mock.calls[1].arguments[0], "https://cdn.example.com/output.mp4?signature=test");
});

test("invalid destinations, expired links and non-media responses are never served as downloads", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response(null, {
    status: 302, headers: { location: "https://localhost/file" },
  }));
  assert.equal((await download({ ...image, url: "https://127.0.0.1/file" })).status, 502);
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal((await download()).status, 502);
  assert.equal(upstream.mock.callCount(), 1);
  for (const response of [
    new Response(null, { status: 403 }),
    new Response("<html>Expired</html>", { headers: { "Content-Type": "text/html" } }),
    Response.json({ message: "Expired" }),
  ]) {
    upstream.mock.mockImplementation(async () => response);
    const result = await download();
    assert.equal(result.status, 502);
    assert.equal(result.headers.get("content-disposition"), null);
  }
});
