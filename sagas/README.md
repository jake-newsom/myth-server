# Saga Composer and release runbook

Use the same checkout layout as the other admin tools. The sibling folders are myth, myth-server and myth-tools. Use Node with the local dev dependencies, including ts-node. Release commands run from myth-server.

## Authoring and assets

Run `npm run admin` under myth-tools/admin and open **Saga Composer**. The selected DB profile has no effect on authoring. Load either file, edit, check the revision, and save locally. The source definitions are in myth-server/sagas. Reopen a saved definition before editing it in another window. Save rejects stale content. A duplicate draft needs its own character, ability, exclusive art, cosmetic keys and IDs. The advanced JSON tab can edit all fields. Never reuse an existing ability ID for a different boss.

Teams use ten distinct names, two copies per name, at most four legendary characters. Generation draws from the local catalog. The importer resolves the target's characters and anchors and verifies actual base art paths. A sample seed replays a random layout. Pin a floor to edit rewards, edges, difficulty and battle team. Unpinned floors randomize in new runs. Existing saved runs keep their maps. Mechanics use the server registry, separately per battle and boss. Preview map wins and shop purchases are local simulations. The mobile sandbox plays engine turns with a selected team.

Keep canonical files in **myth/public/assets**, including masks, base art, card backs, borders, tables, audio, maps, effects and any profile sheet. The client build checks the source and built copies against myth/saga-assets. Incomplete locks preserve the currently available files only. They do not authorize a release. Provide any missing art or SFX there, map the actual avatar cell in profileSprites.ts, and recheck. When using a new base card, copy its approved public art to the path shown. Confirm the source against the live baseline before replacing existing art.

Use **Artwork** to preview the shop border on saga cards and replace individual images. Save the definition before uploading. Each upload writes immediately to its existing client path, keeping matching shop URLs intact. Use the Sounds tab for audio. Local originals are backed up under myth-tools/content/saga-art-backups. A mapped avatar frame takes a single 256 × 256 transparent cell with a 144 px opening. Changing locked graphics can block client builds until you build the new patch. Earlier snapshots stay on disk. Check the revision after external edits.

1. In Release, enter the real minimum compatible client version. Use a new build number if existing builds cannot render the mechanics. **Build patch** snapshots the definition, all source bytes, checksums, ZIP and manifest under myth-tools/content/saga-releases/ID/VERSION/REVISION. It also writes the corresponding client lock. A local copy of the verified ZIP and inventory goes to myth-tools/content/assets/patches. Building leaves the Patch Builder queue alone and makes no uploads.
2. Commit the client lock, client code and all referenced asset files together. Commit the matching server definitions, scripts, services and migrations in the server repo. Keep the local-only tools repo private. Archive the entire frozen directory in durable release storage outside this workstation. Keep the recorded SHAs with both Git revisions. A checksum identifies bytes but cannot restore them.
3. Build the client with `npm run build:prod`. Check a fresh install and an upgraded device. The ZIP carries cards, masks, backs, border, table and SFX. Maps, mechanic effects, base fallback art and profile sprites ship with the app. Do not put unsupported folders in the ZIP.
4. Inspect the local ZIP. Use **Publish assets to R2** in Release and confirm the filename. Composer verifies public copies of the inventory and ZIP. Reopening Release checks the current client lock, frozen snapshot, public files and local server manifest. **Next patch** only fills the version field using the US iOS listing or the labeled local fallback.
5. Click **Register patch** to add the verified entry to PATCHES in the local src/api/routes/assetPatch.routes.ts. Matching entries are recognized automatically. Review the diff, deploy the manifest, and verify the returned URL, size, minimum version and checksum. Never replace an existing URL with different bytes. Client code and the manifest must actually reach devices before public activation.

### Sounds

Set them in the Composer's Sounds tab. Files live in **myth/public/assets/audio/sfx** and every one that is chosen ships in the saga patch.

- `BOSS_ABILITY.sound_effect`: the boss's ability. A fault sound plays as the floor breaks.
- `BOSS_CARD.sound_effect` and `SAGA_VARIANTS[].sound_effect`: the card lands. Leave the key out to keep what the database has; null clears it.
- `SEASONAL_MECHANIC.sfx.fault_lines.warning` and `.rupture`: cracks form, and burst open at the end of a round. These reach the client on each battle's mechanic config, so they need an import to change and only new battles have them.

## Private import and personal playtest

In Composer → Release, choose **Staging** or **Production** under **Import private preview**. This explicit target uses DATABASE_URL_STAGING or DATABASE_URL_PROD in the admin environment, independently of the sidebar. For a private CA, save the authenticated public root certificate as ~/.postgresql/myth-prod.crt or ~/.postgresql/myth-staging.crt. Both the CLI and Composer use these files for verified TLS. Keep private keys out of the project.

**Check database** reads the saved season revision. **Dry run** executes the preview seed, including the catalog, and rolls back. Verify the summary and type the displayed database identity within ten minutes. **Import private preview** applies the selected saga only. It leaves rotation and player flags alone. The CLI below is an alternative.

First verify the deployed SHA and active endpoint. Inspect the current window, slot, pointer and active runs. Production had only an expired Ragnarök in the December 29 read-only review. Decide explicitly whether to reopen it. Do not move the pointer to test content. Back up the target and rehearse on staging.

Use the catalog phase before the gameplay deployment only if the deployed server has proven admin-only unreleased reads. Otherwise ship the protective API first. Run the normal migration workflow for 0047 through 0049 before the new API serves traffic. Deploy to every instance with SAGA_ROTATION_ENABLED=false and SAGA_FORCE_SEASON_ID unset. The ordinary AI selector must understand saga_only before private decks exist. Apply the additive migrations before the catalog phase, which reads saga_seasons.published.

Choose the matching script for each saga. Replace the placeholders in your shell. Local uses DATABASE_URL on loopback only. Staging uses DATABASE_URL_STAGING. Prod uses DATABASE_URL_PROD and requires --confirm-prod with the exact host, optional port and /database displayed during preflight. Remote connections require trusted TLS. Every command rolls back unless --apply is supplied. Dry runs can consume sequence values.

```sh
script=scripts/seed-te-parata-saga.js
# For the second saga use scripts/seed-namazu-saga.js
node "$script" --db staging --phase catalog --min-app-version "$VERSION" --dry-run
node "$script" --db staging --phase catalog --min-app-version "$VERSION" --apply
node "$script" --db staging --phase preview --min-app-version "$VERSION" --release "$RELEASE" --dry-run
node "$script" --db staging --phase preview --min-app-version "$VERSION" --release "$RELEASE" --apply
```

* Catalog writes only the ability, boss and exclusive variants. The new cards use a year 9999 release timestamp. Check admin discovery, ordinary catalog, draft, packs, shop and direct IDs. Do not bulk release them using another admin panel. Clear relevant caches after release.
* Preview creates only private seasons, inactive cosmetics, saga-only decks and the shop. Remote apply requires the exact frozen artifact. Local preview permits unfinished graphics. It never enables rotation. A published row or existing player runs block restaging. Legacy local Te Parata and Namazu rows get read-only preview access through migration 0049 without rewriting the old runs. Use a clean disposable copy to import a new revision if your developer DB already has older live definitions.
* Grant **saga-preview** to one user through Feature Flags. Keep global off. An explicit positive assignment is required on each request. Reload flags, open **Saga preview** on Home and choose a saga. Preview sessions expire Monday 00:00 UTC. Restart selects a new team and rerolls. Reset choice exits the sandbox. Neither changes live rotation or real purchases. Removing access denies further requests. The sandbox uses actual placement rules with randomized opponent moves, automatic hand choices, synthetic Echoes, simulated card-reward nodes and no live inventory. Verify full draft progression, real rewards, battle presentation, resume and network interruption separately on staging.
* Verify non-testers cannot access the private IDs or shop. Test a revoked user, old builds, a second device, the final boss, boss rewards, the five-pack cap, and an upgrade with older cached assets. Then repeat catalog and preview on production with the **same** approved release.

## Public switch

Only use publish after game and art sign-off. It checks the revision, source, frozen bytes, built client files and public R2 ZIP. It also checks staged content and the rotation slot. It does not deploy code, edit server environment variables, or set the rotation pointer. First use --dry-run and review its result. Use --apply only for an approved activation. Do this at the planned switch because publication makes cosmetics and the season listing visible immediately. Dates determine rotation eligibility. The catalog date is set to START.

```sh
node "$script" --db staging --phase publish --release "$RELEASE" \
  --client-assets ../myth/dist/assets --min-app-version "$VERSION" \
  --confirm-revision "$REVISION" --order "$ORDER" --start "$START" --end "$END" --dry-run
```

Use explicit UTC ISO dates ending in Z. Confirm the compatible client is enforced for both sides of normal battles before exposing playable bosses. Run the current and next endpoints before and after enabling weekly rotation. With a Ragnarök lead-in, keep it in range at slot 1, seed its current Monday pointer and use slot 2 for Te Parata. Add Namazu at 3 only after approval. With an empty pointer the first in-range rotating row starts. A stale pointer can skip weeks. Review it in a transaction before enabling rotation. Do not use a global override for an individual test.

On any authorization leak, failed grant, broken asset or invalid run, stop new starts and purchases. Restore previous publication and pointer state from the recorded snapshot. Keep the compatible server, owned cards and saved runs. Correct installed art with a new verified patch. Never roll back to the latest-date selector while future or private rows could be exposed.

## Checks

Run `npm test -- saga`, `npm test -- maelstrom.rules`, `npm test -- faults.rules` and `npm run build`. The optional `node -r dotenv/config sagas/rehearse.js` fixture mutates test accounts and requires an explicitly disposable loopback myth_sandbox_NUMBER database with both private imports at minimum 1.0.32. Never point it at a persistent DB. In myth-tools/admin run `node_modules/.bin/tsx --test admin-sagas.test.ts` and `npm run admin:ui:build`.
