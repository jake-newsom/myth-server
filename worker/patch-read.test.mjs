import { test } from "node:test";
import assert from "node:assert/strict";
import { readPatch } from "./patch-read.mjs";
const bucket = {
  head: async () => ({ size: 5, etag: "v", httpEtag: '"v"' }),
  get: async (_, { range }) => ({
    body: range
      ? "abcde".slice(range.offset, range.offset + range.length)
      : "abcde",
  }),
};
const read = (headers = {}, method = "GET") =>
  readPatch(
    new Request("https://example.com/patches/a.zip", { headers, method }),
    bucket
  );
test("legacy and ranged patch reads", async () => {
  assert.equal(await (await read()).text(), "abcde");
  assert.equal((await read({}, "HEAD")).headers.get("Content-Length"), "5");
  const part = await read({ Range: "bytes=2-" });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("Content-Range"), "bytes 2-4/5");
  assert.equal(await part.text(), "cde");
  assert.equal(await (await read({ Range: "bytes=0-0" })).text(), "a");
  assert.equal((await read({ Range: "bytes=5-" })).status, 416);
  assert.equal(
    (await read({ Range: "bytes=1-", "If-Range": '"old"' })).status,
    200
  );
  assert.equal(await read({}, "PUT"), null);
});
