# Protecting Cards of Myth graphics patches

**Status** — Proposed implementation and rollout checklist. No production changes have been made.

**Goal** — A copied permanent link or an anonymous manifest request must no longer give someone the collection. Keep existing installs, repairs, interrupted downloads and OTA updates working.

**Limit** — A player can save anything delivered to their device. If every account receives every ZIP, one account can still copy the collection. Steps 1–6 close anonymous distribution. Step 7 reduces what an account receives. Neither can recall previously downloaded files.

## 1. Confirm the delivery paths before changing access

- [ ] Compare the deployed Express route and Cloudflare Worker with [the manifest](./src/api/routes/assetPatch.routes.ts), [Worker helper](./worker/patch-read.mjs) and local rollout notes in docs/asset-patch-rollout.md. Record the full Worker entry point, routes, bucket bindings, custom domains, public development URLs and cache rules. The helper alone does not show deployed access checks.
- [ ] In staging, record anonymous manifest, ZIP, inventory, HEAD and one-byte Range results. Repeat with an authorized test session. Save status and cache headers only. The route builds direct URLs and filters by client version. The signed-link comment in [app.ts](./src/app.ts) does not match that code. Correct the comment with the implementation.
- [ ] Inventory all current and retired graphics, mixed, audio and inventory objects, including aliases and copies in other buckets. Map each active object to its patch ID, version, key, byte count and checksum. Flag any keys outside the Worker helper's accepted paths before migration.
- [ ] Audit bundled files in myth/public/assets, generated dist and OTA archives separately. Remove unused originals, unreleased art and working files from future builds. Patch controls cannot protect bundled copies.
- [ ] Record supported store binaries, OTA versions, guest flows and login dependencies. Measure successful clean installs, repair rates and download times by platform for comparison during rollout.

## 2. Put private storage behind the existing Worker

Use a dedicated private R2 bucket bound to the Worker as PATCH_BUCKET. Keep the current asset hostname and Range implementation. The [OTA updater](./src/api/routes/updater.routes.ts) shares the asset origin, so leave updater-bundles and unrelated public routes alone.

- [ ] Disable public bucket access, including r2.dev and direct public domains on the new bucket. Copy active ZIPs and inventory JSON without changing bytes or keys. Verify sizes and SHA-256 against the release records. Keep the old path available only during the compatibility window in step 6.
- [ ] Reserve a new route such as /protected/patches/… for private reads. Validate access before any cache lookup, bucket operation or call to readPatch. Map the verified canonical key to the helper's existing /patches/… form. Reject unknown paths, ambiguous encodings and unsupported methods. A null helper result on this route must end in 404, never fall through to public storage.
- [ ] Use a maintained JWT library in Express and the Worker. Sign short-lived grants with an Express-only private key. Pin the algorithm, issuer and audience in the Worker and select a trusted public key by key ID. Require expiry, issued-at, a random grant ID and one exact object key. Allow only GET and HEAD on that key. Start with **15 minutes per object** and check expiry at request start. Allow an accepted transfer to finish. Limit clock skew to 30 seconds. Test key rotation with overlapping verification keys.
- [ ] Treat the signed URL as a reusable bearer credential until expiry. Strip query strings from access logs, analytics, crash reports and client errors. Never put a player session token or admin key in a download URL.
- [ ] Replace the helper's year-long public cache header on protected responses with `Cache-Control: private, no-store`. Bypass shared caching for protected paths, including errors. Retain the installer's local file cache. Return 403 for missing, invalid or expired grants.
- [ ] Preserve 200, 206, 416, ETag, If-Range and Content-Range behavior. Handle OPTIONS without serving bytes. Allow approved web and actual Capacitor origins, GET/HEAD and Range/If-Range headers. Expose Content-Length, Content-Range, Accept-Ranges and ETag. Include CORS headers on errors for approved origins. Native requests may omit Origin. Always require the grant for reads.

Cloudflare references cover [public bucket access](https://developers.cloudflare.com/r2/buckets/public-buckets/) and [CORS](https://developers.cloudflare.com/r2/buckets/cors/). These are application grants checked by the Worker. R2's [S3 presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/) use the S3 endpoint and would change the download hostname.

## 3. Add an authenticated API alongside the legacy route

Implement in [assetPatch.routes.ts](./src/api/routes/assetPatch.routes.ts) using authMiddleware.protect as in [user.routes.ts](./src/api/routes/user.routes.ts). Use the existing authenticated client transport for both calls. Return no-store on all responses.

| Request | Required behavior |
| --- | --- |
| GET /api/asset-patches/v2/manifest | Return schema version 2, ordered eligible entries, existing installation metadata and explicit hasArchive and hasInventory flags. Omit storage keys and URLs. |
| POST /api/asset-patches/v2/grant | Accept patch ID, patch version and kind (archive or inventory). Resolve the key from the server catalog. Return url and expiresAt for one object. |
| Invalid or expired login | Return 401. Refresh the session once or return to login. |
| Ineligible or absent object | Return 404. Delete-only entries never receive grants. |
| Stale patch version | Return 409. Reload the manifest before continuing. |
| Rate limit | Return 429 with Retry-After. Back off without discarding partial files. |

- [ ] Share eligibility logic between both endpoints. Recheck account status, release visibility and access on every grant. Version headers are for compatibility only. Keep unreleased assets out of eligible archives. Preserve dependencies, ordering, required flags, min/max versions and delete-only entries.
- [ ] Limit grant issuance by account and IP using shared counters across server instances. Start in report-only mode. Size limits against a full install plus one repair and retries. Track actual requests and bytes at the Worker because grants can be reused. Alert on repeated collection-sized transfers. Avoid blocking shared networks based on IP alone.
- [ ] Fail closed on absent signing configuration. Keep signing keys separate from login tokens and publisher credentials. Document rotation and emergency key removal.

## 4. Update startup and the installer in the myth checkout

- [ ] In src/main.ts, separate auth restoration from profile loading. Startup currently starts user initialization and patching concurrently. Wait for a usable session before requesting v2. Bundle enough UI for login, recovery and offline messaging. Trigger patching after first login as well as returning login. For anonymous play, ship a small starter set. If guests have server sessions, enforce their starter scope on both endpoints.
- [ ] In src/services/assetPatchService.ts, update PatchManifest types, validateManifest, repair checks, staging and commit conditions together. Replace URL-presence tests with hasArchive and hasInventory. Keep existing installed IDs, versions and hashes so migration alone triggers no re-download.
- [ ] Request the archive grant immediately before transfer and a separate inventory grant just before verification. Do not persist signed URLs. Key partial downloads by checksum and version. Preserve checksum verification, extraction limits, inventory comparison, ordered replay and atomic activation.
- [ ] In src/services/patchDownload.ts and both native MythPatch implementations, expose HTTP status without logging URLs. On Worker 403 renew once per object and resume the same bytes with Range. If renewal fails, stop and offer retry. Avoid nested retries of expired links. Verify that a 200 restart never appends to partial data. Keep cancellation and low-storage handling.
- [ ] Exercise Settings repair, app restart, account switch, logout, the older OTA web installer fallback and CardCaptureHarness. Cancel outstanding grants/downloads on logout. Use a staging test account for capture. Never embed publisher credentials in a client.

## 5. Change how releases are published

- [ ] Update myth-tools/admin/admin-r2.ts, packs/server.cjs, patch-inventory.ts and any saga, audio or manual publishing flows found in step 1. Route patch writes to the private bucket through an authenticated admin operation. Keep unrelated public uploads unchanged.
- [ ] Replace public existence checks and read-back verification with authenticated checks against private storage. Reject overwrites of changed bytes. Upload the immutable ZIP and optional inventory, verify stored bytes and counts, then publish catalog metadata. Never publish a temporary URL in the catalog.
- [ ] Dry-run a new pack, legacy pack without inventory, mixed pack and delete-only entry. Confirm a failed upload or verification leaves the live manifest untouched. Update Pack Workshop instructions and asset-patch-rollout.md before switching publishers.

## 6. Roll out and close the old paths

1. **Stage** the private copies, Worker, publisher and v2 API. Run the checks below. Keep v1 frozen to previously released content during migration. Do not publish new protected graphics to v1.
2. **Canary** the new client with internal accounts, then a small mobile cohort. Compare startup completion, repair failures, 401/403/429 rates and transferred bytes with step 1. Pause expansion on unexplained regressions.
3. **Upgrade** supported clients. Verify the update prompt works before patching on old binaries. Require a store update if the native installer cannot recover from expired grants. A client that only understands public v1 cannot retain anonymous downloads after cutover.
4. **Cut over** once supported clients pass. Retire the old manifest with 410 and upgrade guidance. Deny old public patch routes, remove public copies after verifying private backups, purge cached ZIPs and inventories including aliases, and check alternate hosts. Keep OTA available. Version spoofing must never restore v1.
5. **Rollback** by reverting to the last working protected Worker/API and known-good private catalog. Preserve installed files and pause new releases. If the signer fails, show retry and allow safe cached use. Never automatically restore public links.

### Release acceptance checklist

- [ ] Extend tests/assetPatch.test.ts for authentication, eligibility, stale versions, deletes, dependency order and grant scope. Extend worker/patch-read.test.mjs plus Worker entry-point tests for absent, expired, altered and wrong-object grants, including a warmed cache.
- [ ] After cutover, anonymous reads of known old and new URLs return no bytes across all domains. A valid grant returns the expected hash. A one-byte request returns 206 and the correct total length. Invalid ranges return 416.
- [ ] Run node studio/patch-smoke.mjs from myth with BASELINE_ZIP pointing to a verified local archive. Adapt the fixture for v2 and add a forced expiry between range requests. Test iOS, Android, older OTA fallback and browser against staging.
- [ ] Confirm fresh login, returning login, guest startup, offline launch, interrupted baseline, low storage, repair and later overrides. Verify card art and audio after relaunch. Confirm OTA downloads still work.
- [ ] Verify publisher logs, Worker logs, client telemetry and error reports contain no usable grants. Record test results, deployed versions and rollback owner before enabling broad access.

## 7. Reduce the collection delivered to each player

Before a public browser launch, inventory the baseline and measure how much full-resolution art a fresh account receives. Split the catalog into starter UI, low-resolution collection previews and just-in-time gameplay packs. Include opponent cards, previews and spectator needs in server eligibility. Keep layered originals and unreleased sets out of all player archives.

The current installer replays later packs after an earlier change. Before enabling selective downloads, define independent pack groups with explicit dependencies and test overlapping file ownership. A skipped pack must never remove another pack's overrides. Verify that a new account can complete onboarding and a match without receiving every full-resolution archive.
