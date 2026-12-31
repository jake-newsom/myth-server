const path = require("node:path");
const fs = require("node:fs");
const { parseArgs } = require("node:util");
const { Client } = require("pg");
require("dotenv").config({ path: path.join(__dirname, "../.env") });
require("ts-node").register({
  transpileOnly: true,
  project: path.join(__dirname, "../tsconfig.json"),
});
const { read, review, assert, sha } = require("./content");
const { stage } = require("./import");
const { publish } = require("./publish");

async function run(id) {
  const { values: v } = parseArgs({
    options: {
      db: { type: "string" },
      phase: { type: "string" },
      "min-app-version": { type: "string" },
      "confirm-prod": { type: "string" },
      apply: { type: "boolean" },
      "dry-run": { type: "boolean" },
      release: { type: "string" },
      order: { type: "string" },
      start: { type: "string" },
      end: { type: "string" },
      "confirm-revision": { type: "string" },
      "client-assets": { type: "string" },
    },
  });
  assert(
    ["local", "staging", "prod"].includes(v.db),
    "Specify --db local|staging|prod"
  );
  assert(!(v.apply && v["dry-run"]), "Conflicting modes");
  const url =
    process.env[
      {
        local: "DATABASE_URL",
        staging: "DATABASE_URL_STAGING",
        prod: "DATABASE_URL_PROD",
      }[v.db]
    ];
  assert(url, "Missing target connection");
  const target = new URL(url);
  if (v.phase === "publish" && v.db !== "local") {
    assert(
      v["confirm-revision"] && /^[a-f0-9]{64}$/.test(v["confirm-revision"]),
      "Supply the approved revision"
    );
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname);
  if (v.db === "local") assert(local, "Local requires a loopback database");
  if (v.db !== "prod" && process.env.DATABASE_URL_PROD) {
    const prod = new URL(process.env.DATABASE_URL_PROD);
    assert(
      target.host !== prod.host || target.pathname !== prod.pathname,
      "Target is production"
    );
  }
  const d = read(id);
  const { revision, files, issues } = review(d);
  const identity = target.host + target.pathname;
  console.log({ identity, id, revision, issues });
  if (v.db === "prod")
    assert(
      v["confirm-prod"] === identity,
      "Confirm the target using --confirm-prod HOST:PORT/DATABASE"
    );
  if (
    v.phase === "publish" ||
    (v.phase === "preview" && v.db !== "local" && v.apply)
  ) {
    assert(!issues.length, "Resolve asset issues before remote preview");
    assert(
      v.release,
      "Specify --release with the frozen Composer release directory"
    );
    const lock = JSON.parse(
      fs.readFileSync(path.join(v.release, "manifest.json"))
    );
    assert(
      lock.revision === revision &&
        lock.version === v["min-app-version"] &&
        JSON.stringify(lock.files) === JSON.stringify(files),
      "Release drift"
    );
    for (const file of files)
      assert(
        sha(fs.readFileSync(path.join(v.release, "assets", file.path))) ===
          file.sha256,
        "Changed " + file.path
      );
    const zip = fs.readFileSync(path.join(v.release, "patch.zip"));
    assert(sha(zip) === lock.zip.sha256, "ZIP mismatch");
    if (v.phase === "publish") {
      assert(
        v["confirm-revision"] === revision,
        "Pass the tested --confirm-revision hash"
      );
      assert(v["client-assets"], "Specify the built --client-assets directory");
      for (const file of files)
        assert(
          sha(fs.readFileSync(path.join(v["client-assets"], file.path))) ===
            file.sha256,
          "Built client differs: " + file.path
        );
      const origin =
        process.env.R2_ASSET_ORIGIN || "https://assets.cardsofmyth.com";
      const key =
        "patches/" +
        id +
        "-" +
        lock.version +
        "-" +
        revision.slice(0, 16) +
        ".zip";
      assert(lock.zip.r2Key === key, "Invalid patch key");
      const res = await fetch(new URL("/" + key, origin), {
        signal: AbortSignal.timeout(30000),
      });
      assert(
        res.ok && sha(Buffer.from(await res.arrayBuffer())) === lock.zip.sha256,
        "Public ZIP differs from frozen patch"
      );
    }
  }
  const caPath =
    process.env.SAGA_DB_CA_FILE ||
    path.join(
      require("node:os").homedir(),
      ".postgresql",
      "myth-" + v.db + ".crt"
    );
  const trustedCa =
    !local && (process.env.SAGA_DB_CA_FILE || fs.existsSync(caPath));
  if (
    trustedCa &&
    [...target.searchParams.keys()].some((k) => k.startsWith("ssl"))
  ) {
    throw Error(
      "Remove conflicting SSL query options before using the saga CA file."
    );
  }
  const client = new Client({
    connectionString: url,
    connectionTimeoutMillis: 7000,
    ...(!local
      ? {
          ssl: trustedCa
            ? { ca: fs.readFileSync(caPath, "utf8"), rejectUnauthorized: true }
            : true,
        }
      : {}),
  });
  try {
    await client.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout='5s'");
    const result = await (v.phase === "publish" ? publish : stage)(client, d, {
      revision,
      version: v["min-app-version"],
      phase: v.phase,
      order: v.order,
      start: v.start,
      end: v.end,
    });
    await client.query(v.apply ? "COMMIT" : "ROLLBACK");
    console.log(
      v.apply ? "Committed " + v.phase : "Dry run rolled back",
      result
    );
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    await client.end();
  }
}
module.exports = (id) =>
  run(id).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
