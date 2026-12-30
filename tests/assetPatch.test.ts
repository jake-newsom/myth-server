import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import router, {
  AssetPatchManifest,
} from "../src/api/routes/assetPatch.routes";

test("manifest v1 retains version gates, ZIP fields, and delete-only cleanup", async () => {
  const app = express();
  app.use(router);
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address === "object");
    for (const version of ["1.0.11", "1.0.12", "1.0.16"]) {
      const res: Response = await fetch(
        "http://127.0.0.1:" + address.port + "/manifest",
        { headers: { "X-Client-Version": version } }
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "no-store");
      const manifest = (await res.json()) as AssetPatchManifest;
      assert.equal(manifest.version, 1);
      assert.equal(manifest.patches[0].id, "patch-1");
      const seen = new Set<string>();
      for (const p of manifest.patches) {
        assert(!seen.has(p.id));
        assert(p.dependencies?.every((id) => seen.has(id)));
        seen.add(p.id);
        assert.equal(typeof p.required, "boolean");
        if (p.url) {
          assert.match(p.checksum, /^sha256:[a-f0-9]{64}$/);
          assert(p.size >= 0);
        } else assert(p.delete?.length);
      }
      assert.equal(seen.has("vfx-video-cleanup"), version !== "1.0.11");
      assert.equal(seen.has("ragnarok-saga-june-2026"), version === "1.0.11");
      assert.equal(seen.has("holo-masks"), version !== "1.0.16");
    }
  } finally {
    server.close();
  }
});
