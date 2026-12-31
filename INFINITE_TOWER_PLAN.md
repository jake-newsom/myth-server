# Ascendant’s Spire · Infinite Tower progression plan

**Status — proposed design and implementation specification.** All numerical targets below are starting values for simulation. The repository contains historical floor data, but no production cohort analysis was used to select these values.

Keep the first 100 floors of the main Spire intact. Starting at 101, give each 100-floor chapter four climbs, three mini-bosses and one boss. Let players build a temporary set of blessings, keep every floor they earn and start the next chapter with an easier fight. After several chapters, vary the tactical challenge while holding the enemy’s permanent strength and the economy within fixed limits.

Add optional Norse, Japanese and Polynesian Spires with independent progress. Both sides bring a single mythology. A player with a mixed collection can always continue up the main Spire.

## 1. What the server does today

- [Tower generation](src/services/towerGeneration.service.ts) targets an average level of `(10.5 + 0.045 × (floor − 200)) × 0.9` past 200, multiplied by 1.3 every hundredth floor. AI cards can spend three edge points per level above one. A human gets one, and the [XP cost](src/config/constants.ts) grows with an exponent of 1.7. The gap eventually overwhelms positioning.
- [Combat](src/game-engine/game.utils.ts) compares facing edges of adjacent enemies. A strictly higher attacking edge can flip the defender. Ties do nothing, faults can block combat and defeat protection can prevent a flip. [Game logic](src/game-engine/game.logic.ts) resolves placement abilities before ordinary combat. Abilities can flip cards themselves. Board ownership determines the score. A permanent +1 on all four sides costs the equivalent of four allocated points.
- [Tower service](src/services/tower.service.ts) loads a stored AI deck. Updating the generator leaves existing encounters unchanged. The local August 2026 export (`scripts/tower-out/tower-portable.json`) contains 525 floors. Floor 500 averages level 31.2 and **90.6 allocated points per card**, versus roughly 81 available under today's formula. Audit the live database separately.
- **Poison exists as an optional Tower encounter rule.** [Turn processing](src/game-engine/game.logic.ts) calls [applyTowerPoisonEffect](src/game-engine/deck.effects.ts) to weaken a random human hand card on turn start. The service gates modifier loading behind `tower-encounter-modifiers`. [Tests](src/game-engine/__tests__/tower.poison.test.ts) cover it. This does not establish that any live player sees it. Check the flag and count active floors by modifier before rollout. No proposed blessing requires poison.
- [Rewards](src/services/tower.service.ts) grow by 5% of base every ten floors forever. The service converts base value into packs before adding bonus gems. Full-art prizes, card backs and the ordinary game reward pipeline have separate rules.

## 2. One versioned difficulty function

Create a pure server module `src/tower/balance.ts` with a built JS entry for scripts. Inputs are track, positive integer floor and immutable balance version. Return chapter, position, tier, wave, point budget, encounter profile and reward quote. Use the same implementation in runtime generation, offline generation, patching, verification and previews. Never scale to the current challenger or the strongest recent player. Upgrading a card must still help on a retry.

### The curve

Keep main floors 1–100 on their current stored decks and v1 rewards. For floor F ≥ 101 use the following pseudocode. A point is one added pip on one edge. The target is a deck mean, before in-battle effects.

```text
k = floor((F - 101) / 100)                # 0 for 101–200
p = 1 + ((F - 101) mod 100)              # 1..100
q = floor((p - 1) / 25)                  # 0..3
r = 1 + ((p - 1) mod 25)                 # 1..25
rise = 4 if p == 100 else 3 if r == 25 else floor((r - 1) / 10)
wave = q + rise                           # 0..7
depth = 1 - 2^(-k)
base = 14 + 6 * depth
target = base + wave
deckPoints = roundHalfUp(20 * target)
```

The base closes half the remaining distance to 20 each chapter. Each quarter climbs at local floors 11 and 21, spikes on 25, then drops two points. The final boss gets an extra point. The first chapter transition drops four points, eventually approaching seven. Remove the old 30% spike and 0.9 easing on this path. Applying either again would distort the curve.

| Floor | Role | Wave | Target points/card before rounding | Approx. equivalent AI level¹ |
|---:|---|---:|---:|---:|
| 100 | Legacy boss in export | — | 22.5 | 8.5 |
| 101 | Fresh start | 0 | 14 | 5.67 |
| 125 | Mini-boss | 3 | 17 | 6.67 |
| 126 | Recovery | 1 | 15 | 6.00 |
| 150 | Mini-boss | 4 | 18 | 7.00 |
| 175 | Mini-boss | 5 | 19 | 7.33 |
| 199 | Approach | 5 | 19 | 7.33 |
| 200 | Boss | 7 | 21 | 8.00 |
| 201 | Fresh start | 0 | 17 | 6.67 |
| 300 | Boss | 7 | 24 | 9.00 |
| 500 | Boss | 7 | 26.25 | 9.75 |
| 501 | Fresh start | 0 | 19.625 | 7.54 |
| 1,000 | Boss | 7 | 26.977 | 9.99 |
| Long-run | Opening → boss | 0 → 7 | 20 → 27 | 7.67 → 10.00 |

¹ For comparison only, calculated as 1 + points/3. Persist actual integer card levels. Floor 200 deliberately has fewer raw points than the historical floor 100. Validate that its deck and mechanics still make it a meaningful boss. Reduce the starting base or ceiling if realistic plateaued collections cannot compete.

### Turn a target into a playable deck

1. Select the roster first. Keep 20 cards, at most two per base character and a proposed AI rarity budget of 40, matching the player ceiling. Validate using canonical character IDs, rarity costs and set membership. This changes the legacy deep-floor roster policy. Remove the generator instruction excluding commons/uncommons. Prefer preserving existing legal cards during repair. Replace excess copies or expensive cards with deterministic same-theme alternatives, cheapest legal replacement first, stable ID tie-break. Reject an unsatisfiable roster.
2. Assign weights of 1.15 to up to four designated anchors, 0.90 to four support cards and 1 elsewhere. Default all weights to 1 if no roles exist. Normalize to deckPoints. Floor each share, distribute remainders by descending fractional part, breaking ties by seeded slot order. Cap each card at 30 added points and redistribute excess over eligible slots. Fail validation if any point remains unassigned.
3. Split each allocation across four edges using normalized old edge proportions for a patch or authored archetype weights for new cards. Use equal weights for zero totals. Use the same remainder algorithm, with a per-edge limit of ceil(0.40 × card allocation). Redistribute overflow. Store level = 1 + ceil(points/3), power_up_count = sum of the four edges, and the actual four integers in power_up_data. A zero allocation has level 1. Recompute average_card_level from the 20 stored levels.
4. **Check effective strength.** Sum base edges plus allocations using the same hydration as a real match. For each track, freeze a reference cohort of legal decks from players with little recent growth in allocated points. Compare mean and 90th-percentile facing edges, frequency of unbeatable sides, deck effects and opening advantage. Flag a mean edge more than one above the reference on ordinary floors or two on bosses. Swap anchors or reduce the version’s base and rerun simulation. No publication on failed checks.
5. Seed generation by version, track and floor. Persist roster, edge vectors and encounter configuration. The content generator may suggest names and synergies. Server code owns budgets, legality and rewards. Eliminate the old reference-deck scaling prompts and any unbounded fallback. Prebuild at least 50 verified floors ahead per track. A missing deck should trigger repair before charging an ember.

### Keep tactics changing after the ceiling

Use local positions 1–5 in each quarter for recovery, with no adverse modifiers. Rotate archetypes on ordinary floors. At local 10 and 20 preview the boss theme with a simpler encounter. At 25 test it with a coherent deck and at most one additional rule. Avoid stacking a deck restriction, damaging status and boss spike. No new poison or compulsory single-set rolls in the main v2 pool. Replace old restrictions during patching where they violate these rules.

For example, teach terrain through a water-focused opponent, follow with Te Parata’s positional swaps, then face a boss built around displacement. In another quarter, introduce Underworld cards before a Hel deck on two Haunted tiles. [Haunted and World’s End](src/game-engine/BATTLE_MECHANICS.md) already have engine implementations. Integrating them into Tower requires explicit initialization and client support. Start with Haunted only after simulation. Exclude combinations with conflicting event mechanics. Do not increase tile counts forever. Rotate curated packages without repeating the last two chapters, and show their rules before entry.

## 3. Tower blessings

Offer one of three before local chapter positions **1, 11, 21, …, 91**. This gives ten picks including the opener. The boss uses all ten. On victory at 100, retire the build and offer the next opener. Loss, draw, surrender, disconnect and deck edits preserve choices and floor. A retry resets battle counters. Main floor 101 is the first offer.

Use three equipped slots. Picks 1–3 fill them. Later picks may replace one or be skipped. This bounds stacking and lets a player adapt. Allow one free rebuild per chapter at any time outside battle from previously offered blessings, up to the number of unlocked slots. Persist the offer history and rebuild use. No paid rerolls. Show upcoming mechanics, active slots and the reset floor before confirming a swap.

### Initial pool

All effects are human-only and once per battle per blessing. A hand boost means +1 to each edge of one card using the existing temporary buff and power-refresh path. Break equal totals by hand order. For board effects, use the actual placed instance. No changes to owned cards, XP, deck cost, printed tags or permanent levels.

| Blessing | Exact trigger and effect | Interaction to test |
|---|---|---|
| First Light | After both mulligans resolve, boost the weakest card in hand by total current power. | Same result on manual keep, auto-keep and legacy start. |
| Last Stand | At the first human turn start trailing by at least two board cards, boost the weakest hand card. | Run after the Norse passive. Re-evaluate target after its buff. |
| Common Cause | First common or uncommon played gets +1 on each edge before its placement ability. | Strip variant suffixes. A returned instance cannot retrigger it. |
| Cornerstone | First human play in a board corner gets +2 on its two inward-facing edges before combat. | Use board coordinates, even if a neighboring tile is blocked. No extra combat. |
| Rally | After the first human placement that flips at least two enemy cards, boost the weakest card left in hand before the normal draw. | Count distinct successful flips from abilities and combat together. Exclude defended attempts. |
| Safe Passage | After the first human placement that creates water or lava, boost the weakest remaining hand card before drawing. | Consume the existing terrain events once, even if several tiles change. |
| Reversal | After the first human placement that debuffs an enemy board card, boost the weakest remaining hand card before drawing. | Check actual debuff events and target ownership. Ignore hand poison and unrelated power changes. |
| Reinforcements | After the first ordinary end-of-play draw while behind on board score, boost that drawn card. | Ignore ability draws, mulligans and empty-deck draws. |

Offer at least one broadly usable choice from First Light, Last Stand, Cornerstone, Rally and Reinforcements. Filter conditional picks using deck rarity and known ability triggers. Preview the eligible deck before drafting. Changing decks never rerolls a stored offer. Sample without replacement within each offer, exclude equipped effects and allow previously declined choices. A missed target leaves the trigger available. At most one blessing hand boost per turn, resolved in the table’s order within a timing window. If suppressed, keep the charge. Native passives remain independent.

### Engine contract and character interactions

- [Norse](src/game-engine/abilities/norse.abilities.ts) Hel counts Underworld cards on both sides. Jörmungandr’s Titan Shell has a Thor exception. A blessing must never manufacture a flip or bypass that resolver. Test Thor and a non-Thor attacker.
- [Japanese](src/game-engine/abilities/japanese.abilities.ts) Tsukuyomi’s Moon’s Balance targets a strong enemy and a weak friendly hand card. A round trigger alone does not qualify for Reversal. Test ties, a hand reordered by earlier buffs and a placement debuff that also triggers the Japanese passive.
- [Polynesian](src/game-engine/abilities/polynesian.abilities.ts) Te Parata’s Undertow swaps positions. Movement alone is neither a fresh placement nor terrain creation. Test ability flips such as Ryūjin’s Tidal Sweep alongside standard combat and verify Rally fires once.
- Extend [TowerBattleContext](src/types/towerModifier.types.ts) independently of the modifier flag. Snapshot track, floor, balance and blessing versions, equipped IDs, consumed triggers, turn counters and opening-resolved marker. Save immutable reward data server-side. Never reuse Saga run state or account-wide shop blessings.
- Hook shared battle resolution in [game.logic.ts](src/game-engine/game.logic.ts) and [mulligan](src/game-engine/game.mulligan.ts). Apply placement bonuses after legal placement and tile resolution, before OnPlace. Process post-combat triggers after scoring, before draw or an interactive pause. Persist each applied effect before yielding control. Use existing power-change events, refresh current power and hydrated caches, and keep modifiers in normal effect records so cleanse, return and recalculation use standard behavior. Reuse the hooks in AI simulation. No client-only effects.
- Store offers and choices per user, track, chapter and pick index. Within a transaction lock progress, check revision and pending offer ID, validate the selected ID or skip, then persist slots and advance revision. Duplicate requests return the recorded result. Block a new battle while a choice is pending. Allow a replacement decision after seeing the next floor. On migration to position 47, offer five earned selections in order, with a quick option to fill three and skip the rest. Never charge for catch-up.

## 4. Rewards that follow challenge

Preserve the main tower’s first 100 rewards exactly. From 101 use the same depth and wave as difficulty. The milestone tier pays for the harder encounter and the bounded multiplier tracks the climb. Do not pay more for deliberately weakening a deck, rerolling, losing or having a flag enabled.

| Highest matching tier | Base gem value | Base fragments | Bonus on rounded gem value | Extra fragments | Full-art prize |
|---|---:|---:|---:|---:|---|
| S · 100 | 375 | 75 | 75% | 100 | Legendary |
| A · 50 | 188 | 35 | 40% | 100 | 60% epic, 40% legendary |
| B · 25 | 75 | 15 | 25% | 50 | 50% rare, 35% epic, 15% legendary |
| C · 10 | 38 | 5 | 10% | 25 | — |
| D · 5 | 15 | 3 | 0 | 0 | — |
| E · other | 8 | 1 | 0 | 0 | — |

Choose the first divisor that matches. Use integer basis points and round positive halves upward. Preserve the current +/++/+++ weights of 70/20/10 for B and A, 50/30/20 for S. Preserve main card backs at 100, 200, 300 and 400. Keep legacy response fields and add explicit prize odds so clients do not infer rarity from historic flag names.

```text
bps = roundHalfUp(14500 + 3500 * depth + 500 * wave)  # 14500..21500
baseValue = roundHalfUp(baseGems * bps / 10000)
totalValue = baseValue + floor(baseValue * bonusPercent / 100)
fragments = roundHalfUp(baseFragments * bps / 10000) + extraFragments
packs = floor(totalValue / 100)
gems = totalValue mod 100
```

Convert **after** bonuses. This changes the mix of spendable gems and packs. Compare both separately before launch. Here 100 gems per pack is the service’s accounting convention. It does not measure players’ preference for liquid gems.

| Floor | Packs | Gems | Fragments | Additional prize |
|---:|---:|---:|---:|---|
| 101 | 0 | 12 | 1 | — |
| 125 | 1 | 50 | 74 | B |
| 150 | 4 | 34 | 158 | A |
| 200 | 11 | 81 | 235 | S and existing back |
| 201 | 0 | 13 | 2 | — |
| 500 | 13 | 82 | 258 | S |
| 1,000 | 14 | 10 | 261 | S |

### Economy impact before transition grants

Totals below sum all 100 first clears. Value = packs × 100 + gems. Excludes full-art items, card backs, ordinary XP and random drops. Preserve existing first-clear eligibility. GameRewardsService currently skips ordinary Tower currency and gates normal drops/XP by ember funding. TowerService separately advances and awards the floor on a valid win without its own funding check. Preserve this split, explicitly test both cases and show first-clear rewards separately from funded extras.

| Main floors | Old value | Proposed value | Old fragments | Proposed fragments |
|---|---:|---:|---:|---:|
| 101–200 | 3,927 | 3,627 | 1,029 | 997 |
| 201–300 | 5,028 | 4,010 | 1,130 | 1,036 |
| 401–500 | 7,228 | 4,295 | 1,414 | 1,065 |
| 901–1,000 | 12,732 | 4,396 | 2,165 | 1,073 |
| Plateau | grows forever | 4,398 | grows forever | 1,075 |

**The reduction is material.** For 401–500, equal value per attempt requires about 1.68× the old clear rate at equal match length. At a 40% baseline that means about 67%. Measure total rewards divided by all attempts and active minutes, including failed runs. Track spendable gems, packs, fragments, variants and ember use separately. Compare matched cohorts by starting floor and deck strength. If median value per hour falls more than 10% in a populated band, hold rollout and retune the bounded bases or bonus mix. Check inflation in the other direction too. Faster clears also accelerate full-art awards.

At cutover, honor already started games at their original quote. For existing climbers past 100, protect their next uncleared main milestone divisible by 25, including the current floor if eligible. Record a one-use entitlement at migration. Pay the greater total value and fragments of v1 or v2 there, preserving the old pack/gem split if v1 wins. Grant one card roll only. Show the protected quote in previews. No retroactive clawbacks, repeat grants or leaderboard resets.

## 5. Patch existing floors safely

**Use copy-on-write decks and a version switch.** Do not run reset, wipe or bootstrap scripts. The [level report](scripts/recalculate-tower-levels.js) alone cannot repair combat power. The existing generator skips occupied floor numbers.

1. **Inventory and backup.** Snapshot tower_floors, decks, deck_cards, AI user_owned_cards, user_card_power_ups and modifiers, plus progress counts, timestamps and in-flight game IDs. Include inactive and shared references. Verify restore in staging. Record a manifest of old deck IDs, floor metadata, ordered instances and checksums. Keep player data out of reports.
2. **Add versioned storage.** Introduce tower_floor_versions keyed by (track, floor_number, version) with deck ID, name, actual mean level, rules, seed, reward version, checksum and active status. Register existing main rows as v1 references. Use a per-track release pointer with a floor-100 boundary for main. Route list, get, max, generate, start and verify through one repository. Preserve inactive floors. Keep the legacy table and decks available for rollback.
3. **Dry-run a new rebalance command.** Read the full source manifest. For every main floor above 100 create a deterministic plan with old/new roster, rarity cost, per-edge changes, modifier changes, reward diff and expected win-rate range. Report missing cards, duplicate slots, mismatched counts, holes, illegal decks and non-AI ownership. Stop on unresolved errors. Use the same planner for new floors and backfills.
4. **Stage in batches of 25.** Lock by track/version and verify the source checksum. In one transaction per floor insert a new AI-owned deck, 20 fresh instance IDs mapped explicitly to slots, power rows and links, then the inactive version row. Never update shared instances. Keep authored names unless the theme changed. Retry by unique key and checksum, skipping identical results and failing on conflicting writes. Capture new live floors generated during the backfill with a final delta pass under a generation lock.
5. **Verify through real hydration.** Compare every effective edge to the plan, check level, count, budget, card ownership, modifiers and award previews. Confirm no changes to main 1–100, user collections, current floors or timestamps. Simulate the transition including loss of blessings. Build ahead before switching. Provide an operator report with failures and old/new chapter totals.
6. **Cut over.** Deploy version-aware readers and completion first. Pin old games to main v1, including games without context. Lock progress while creating catch-up and protection records. Flip the release pointer atomically, invalidate floor and preview caches and stop v1 generation. Keep existing game state and AI IDs. A v1 victory after cutover advances once, consumes any applicable protection and computes catch-up from the new next floor.
7. **Rollback.** Restore the previous pointer and generation policy, invalidate caches and retain v2 snapshots for started battles and pending rewards. Keep progress, paid items and dormant blessing records. Maintain legacy coverage through the highest reachable floor before switching back. If coverage is missing, publish compatible fallback floors first. Delete unreferenced staged decks only after retention and reference checks.

Proposed operator interface, to be implemented in the server repository

```sh
node scripts/rebalance-tower.js plan --track main --from 101 --version v2 --out manifest.json
node scripts/rebalance-tower.js stage --manifest manifest.json --batch-size 25
node scripts/rebalance-tower.js verify --manifest manifest.json --simulate
node scripts/rebalance-tower.js publish --manifest manifest.json
node scripts/rebalance-tower.js rollback --track main --to v1
```

## 6. Optional mythology Spires

Unlock the track selector after clearing main floor 100. All three variants are permanent, independent climbs beginning at floor 1. Show collection readiness before entry. Main progress never depends on entering one.

| Track | Deck identity | Example encounter | Main risk |
|---|---|---|---|
| Norse | A random hand card gains power at turn start when behind. | Hel counts Underworld cards across both boards. Preview the opponent’s tags. | Both players can feed the same payoff. Check Titan Shell counters. |
| Japanese | A debuff can boost a random hand card once per round. | Moon’s Balance pressures the strongest board card while supporting a weak hand card. | A debuff may help both decks. Avoid extra forced debuffs. |
| Polynesian | Terrain creation can boost a random hand card once per round. | Water and lava placement followed by Undertow swaps. | Both decks can profit from terrain. Test movement and board congestion. |

[DeckService](src/services/deck.service.ts) normally requires 12 matching cards for a passive. A pure deck always qualifies. Retain both passives and their existing [trigger rules](src/game-engine/deck.effects.ts). Never add a second copy of the passive as a track bonus.

- Reuse the [single_set validator](src/types/towerModifier.types.ts) for all 20 cards on **both sides**, independently of the optional encounter flag. Validate authoritative set membership through variant → character → set. Reject unknown or mixed sets, including on fallback generation. Keep 40 rarity points and two copies per base character. No conflicting set rolls, reduced budgets or tag bans at launch.
- Compute readiness from owned, playable instances. Group by character, retain at most two cheapest eligible copies each, then sum the cheapest 20. Show shortfall or budget excess, offer a filtered deck builder and remember a separate deck per track. Revalidate before spending an ember. No loaners in the initial release.
- Use the same wave with k = floor((F − 1)/100) and p = 1 + ((F − 1) mod 100) from floor 1. Start two points below the main formula to account for narrower collections, giving a 12-point opening and 25-point boss ceiling. Calibrate each track against its own legal decks. Offer blessings at 1, 11, …, 91. No cross-track slots, rebuilds or counters.
- **Proposed side economy** — use the chapter formula from section 4 with the side track’s k and wave. Multiply totalValue and fragments by 0.40, round half up separately, then split packs and gems. For example, floor 100 grants 4 packs, 72 gems and 94 fragments. Replace B/A full-art rolls with 10/20 extra fragments after scaling. At S award one matching-set full-art card using A odds, with a guaranteed matching legendary every fifth boss. Verify available variants before publishing. Give a unique track frame at 100 and cosmetic titles every 500. No main card backs or duplicate main achievements.
- At the plateau, three extra chapters together add roughly 1.2 main chapters of pack/gem value for 300 extra wins. Test actual rounding and aggregate issuance per account per week. Pilot one track first. Hold additional launches if new-track farming materially displaces main progression or exceeds the economy budget.

## 7. Persistence, API and UX

| Record | Key and contract |
|---|---|
| Track release | track → published balance/content version, generation frontier and feature state |
| Floor version | (track, floor, version) → immutable deck and encounter data |
| Progress | (user, track) → next floor, reached-at timestamp, selected deck, revision |
| Chapter build | (user, track, chapter) → offer history, slots, rebuild use and blessing version |
| Game snapshot | game ID → immutable track, floor, version, boost IDs, quote, protection and funding state |
| Clear ledger | unique (user, track, floor) and unique game ID → committed award receipt and actual rolled variant |
| Transition grant | (user, main, release) → protected milestone and redemption game |

1. Initially keep users.tower_floor and tower_floor_updated_at authoritative for main. They store the **next** floor and last advance time. Use the new progress table for side tracks. Expose one progress adapter, with separate leaderboard queries ordered by highest cleared then earliest reach time and stable user ID. Backfill main only in a later verified migration. Never create claims for earlier floors just because a new ledger is empty.
2. Extend [Tower routes](src/api/routes/tower.routes.ts) for progress, floors, floor detail, rewards, start and both leaderboard endpoints with an allowlisted track defaulting to main. Add offer, choose and rebuild endpoints. Return the version, next boss, current build, eligibility, exact reward quote and release revision. Derive track and floor from the game on completion. Reject stale start previews before charging. Version-gate v2 starts for clients unable to render choices, retain completion for existing games and provide a clear update prompt.
3. Under a progress lock, validate game ownership, completed state, winner, track and current floor. Resolve a duplicate by returning its receipt. In one transaction insert the clear, roll and grant prizes, advance progress, update chapter state and mark the game rewarded. Pass the same database client to grants or use an idempotent outbox for external grants. Trigger generation after commit. Route both controller completion paths and the internal completion endpoint through this service. Exclude Saga games even when they carry a floor number.
4. Update the client’s TowerView.vue, towerService.ts, deck selector, battle HUD and results. Show four chapter segments, boss rules, blessing charges, next pick, exact prize and reset countdown. Display a mid-chapter catch-up screen for returning climbers. Include a compact explanation for every stat change. Label track leaderboards clearly. Refresh on reconnect using the server snapshot.

## 8. Calibration, tests and release gates

**Success means players can continue with a stable collection.** Measure whether they can clear the boss and then win the next fight after all blessings expire.

1. Establish a 28-day baseline grouped by track, floor band, deck power, account age and who went first. A provisional plateau cohort has at least 20 attempts and less than 5% growth in median allocated deck points between the first and final week. Include players who stopped climbing. Compare fixed deck lists as well as changing collections to distinguish upgrades from roster swaps.
2. Replay representative legal low-, median- and high-strength decks through the shared engine with a frozen player policy. Pair the same shuffle seeds and alternate first player. Run at least 200 matches per floor for screening and 1,000 on bosses, chapter boundaries and outliers per cohort. Test no blessings, typical choices and strong synergies. Simulated win rates rank encounters. Validate absolute rates against real first attempts.
3. Initial median-cohort first-attempt targets are 75–85% on opening/recovery floors, 60–75% on ordinary climbs, 45–60% on mini-bosses and 35–50% on bosses. Require the first five floors after a boss to average at least 15 percentage points easier than the boss, with the build reset. Investigate any boss below 25%, an opening-player gap above 10 points or a dominant blessing chosen in over 70% of eligible offers. Track abandonment after three losses and seven-day return as well.
4. Adjust roster synergy or encounter severity first for isolated outliers. If whole bands fail, tune base, ceiling or wave in one-point increments and rerun the full suite. If the opening collapses after reset, lower the new chapter’s opening or buff the first pick. Never silently rescale a retry. Publish a new version with a visible change log.
5. Unit-test 1, 99–101, 110–111, 120–121, 125–126, 150–151, 175–176, 199–201, 500–501, 1,000 and 1,000,000. Assert the wave, integer allocation, caps, exact reward examples and chapter sums. Property-test nonnegative edges, cap redistribution, legal rosters, deterministic output, family of tier overlaps and bounded payouts.
6. Integration-test retries, simultaneous wins, offer replay, disconnect during an ability, empty hands, mulligan variants, disabled modifiers, protected milestone redemption, side-track isolation, out-of-embers wins, stale previews, generation races and rollback with live games. Compare event traces across normal play, simulation and reconnect. Regression-test PvP, Solo and Saga unchanged.
7. Ship in order — baseline and shared calculator, shadow decks and reward reports, blessing engine and client, staging migration rehearsal, opt-in test cohort with separate rankings, then one synchronized main release. Monitor daily for two weeks. Roll back immediately on lost progress, duplicate grants, incorrect decks or unresolved battles. Pilot Norse next, then Japanese and Polynesian after each passes the same checks.

**Launch decision.** Approve the actual ceiling, side-track offset and reward conversion only after reviewing plateau-cohort results, projected grants per hour and the cost of protected milestones. The formulas give engineering a reproducible first build. The player data determines the final tuning.
