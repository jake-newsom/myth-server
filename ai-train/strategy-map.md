# Myth strategy map

[Start here for current AI findings, test limits and next steps](AI-STATUS.md)

A deck can have a primary plan, a fallback and several counters. Decide which plan is live by checking the cards actually held, the board, and how many of our placements remain. A card can serve several purposes. These are candidate tactics based on the engine and the local deck snapshot, not measured deck rankings.

## Ways to win

| Plan | Setup and payoff | What to check before committing |
| --- | --- | --- |
| Build a stronger hand | Open with Odin for an immediate group buff or Tsukuyomi for repeated swings. Put Moʻoinanea on water. Hachiman supports WAR, Lono supports NATURE. Māui grows in hand and supports TRICKSTER after placement. | Count remaining activations and eligible cards. A random buff is more reliable with a small eligible pool. |
| Store a finisher | Freyja grows from COMMON plays and some defeats. Benkei wants WAR defeats, Minamoto no Raikō wants SPIRIT or DEMON defeats, Momotarō wants BEAST plays or defeats, and Sigurd wants DRAGON plays. | Count triggers that can still happen, including opposing plays. Benkei, Raikō and Momotarō can keep growing on the board. Stop waiting if the best attack square is about to close. |
| Bank Tide Wards | Keep Kanaloa in hand to buff each placement. Play it late to reclaim its surviving Tide Wards and threaten several captures. | Count the wards still present from this copy. Reclaiming a ward from a captured card can weaken an enemy. Reclaiming one from an ally can expose that ally. |
| Trickster comeback | Wall off Kitsune, Bakeneko, Tanuki, Hitotsume-kozō, Jorōgumo or Nurarihyon. Māui and Kupua also count. Use Loki when enough controlled Tricksters and enemy targets remain. A second Loki can close. | Count controlled Tricksters, including the new Loki. Each gets a 65% roll. Targets are random and can include lost Tricksters. Loki bypasses defeat protection. |
| Guardian defense | Place Kaʻahupāhau where a follow-up card can retake her. Add Hachiman in her row, Tyr for the weakest ally or Hiʻiaka to cleanse. A second active guardian can protect the first. | Each defense costs three on every side. Count usable defenses by the weakest side. Protection is board-wide. Watch for a rival Kaʻahupāhau boosted by Kanaloa, Loki, silence or destruction. |
| Water control | Njord can flood a row including occupied tiles. Hauwahine adds water over time. Moʻoinanea buffs the hand on water, Ukupanipo punishes incoming non-SEA enemies, and Kupua scales with water count. | Water tiles and SEA tags are different resources. Jormungandr scales with SEA cards in play, Njord wants one nearby and Kamohoaliʻi can buff a SEA card in hand on defense. |
| Lava into water | Build Pele with Kamapuaʻa, Surtr or Ragnarok. Use Poliʻahu while lava is still present, then Kupua. | Check expiration before planning the conversion. Count who will be standing in water for Poliʻahu's immediate swing and how many water tiles remain for Kupua. |
| Punish captures | Expose Milu to weaken its attacker or Baldr to return to hand. Okuri-inu weakens attackers, Amaterasu buffs the hand and Kū charges an extra attack after allied defeats. Baldr can enable Frigg. Odin can enable Vidar. | Choose a square for Kū with future attack targets. A protected ally may never trigger the payoff. A Baldr bounce can change who gets the final move. |
| Destroy and reopen | Fenrir eats a weaker adjacent enemy at round end. Surtr destroys the strongest adjacent enemy and adds lava. Susanoo can remove a BEAST or DRAGON. | Destruction opens a square instead of taking it. Check who can reuse it. An adjacent enemy Tyr stops Fenrir's ability. |
| Capture and lock | Build UNDERWORLD presence with Milu, Nightmarchers or Gashadokuro. Use Hel to take several enemies and protect the captures. Kāne protects nearby allies for a shorter window. | The best Hel placement maximizes valuable captures that would otherwise be retaken. Destroying Hel releases locks and silencing her can suppress them. |
| Set up a sweep | Yuki-onna weakens a row, Skadi a column and Yamata no Orochi both axes. Gashadokuro and Futakuchi-onna weaken neighbors. Ryūjin attacks weaker diagonal enemies, while Tawara Tōda can target a weaker enemy away from normal combat. | Compare total power for special attacks and facing sides for combat. Leave a square open for the payoff and avoid choosing a target that combat already takes. |
| Deny space and reposition | Heimdall blocks approaches. Kapo and Jorōgumo tax empty tiles. Bragi improves future tiles. Ran pulls enemies and Laʻamaomao pushes them. Nightmarchers can relocate and attack HUMAN cards. | Count safe replies, open recapture routes and which side gets the next usable square. Ushi-oni benefits from edge access. Movement can also break a planned formation. |
| Break a setup | Urashima Tarō silences a key defender. Noppera-bō strips adjacent buffs. Nurarihyon steals one over time. Frigg attacks the hand. Thor weakens strong sides and can challenge Jormungandr. | Compare disabling a support with capturing its beneficiary. Yamabiko can copy a strong neighbor and Kintarō benefits from stronger neighbors or Raikō. Kānehekili supplies recurring random debuffs. |

## First combinations to evaluate

1. **Kitsune, Tanuki or Bakeneko with Freyja, Momotarō and Loki.** These three cards in the snapshot are COMMON, BEAST and TRICKSTER. A play can grow two finishers while building a third. Losing a Beast can grow Momotarō but costs Loki a roll.
2. **Njord with Moʻoinanea and Kupua.** Flood the occupied row to activate Moʻoinanea, then cash in the water count. Compare the immediate Kupua swing with waiting for another hand buff.
3. **Kū with Milu and Amaterasu.** Offer a costly capture while preserving attack lanes for Kū. Compare against a guardian line that prevents the defeat outright.

## Scope

The map covers the ability cards in the local simulation deck snapshot. Current engine-only examples outside that snapshot include Namazu, who can sever an attack edge, and Te Parata, who swaps any enemy with another card adjacent to Te Parata and weakens that enemy before combat. Confirm card availability before using those in a deck benchmark.

Implementation references are in `src/game-engine/abilities/`, `game.utils.ts` and `deck.effects.ts`. The optional combo search currently scores only selected guardian, Trickster, Tsukuyomi, Kanaloa and terrain situations. The remaining plans are suggestions for future evaluations.

## Targeted disruption and balance priorities

Treat deliberate access to a walled-in card as a scarce resource. A wall means no open orthogonal approach. It does not confer an ability shield. Tawara Tōda can choose an enemy with strictly less total power than his as-played power, but normal defeat prevention applies. Urashima Tarō can silence any enemy regardless of power. Against two guardians, silence the **other** guardian before attacking the one you want to flip. Check for a third protector. Loki can bypass protection but cannot reliably pick a specific target.

For the AI, compare the value of spending a targeted card now with keeping it for an enemy that ordinary attacks cannot reach. Rank by the consequences of removing an ability or changing ownership. A protected guardian with multiple activations left can matter more than the strongest enemy. Consider the opening created if the opponent loses protection and whether we have a follow-up before silence expires.

### What the local sample supports

The deck snapshot has 91 distinct card names. Among 66 player deck compositions deduplicated by sorted card names, 33 included Kaʻahupāhau, 24 included Tawara, 2 included Urashima and 40 included neither targeted card. Those are deck counts, not usage or win rates. In 28 saved games (one per pair from probe-valid, forecast-valid, combos-valid and combos2-valid), 36 of 78 turns holding either card had a surrounded enemy meeting the apparent power requirement. This counts opportunities, not guaranteed captures, and uses current power as a proxy. It does not measure missed wins.

### Design proposals to test separately

| Priority | Gap | Prototype | Balance check |
| --- | --- | --- | --- |
| 1 | Few ways to interrupt a protected corner | A low-power siege card suppresses one enemy passive for one turn only if the target has no open orthogonal neighbor. No automatic flip. | Allow an ordinary attack in the same turn. Check that positioning still protects against most attacks and that Urashima remains more flexible. |
| 2 | Lava has little reason to persist after Pele charges | A fire defender gains a temporary bonus when first placed beside two lava tiles. Alternatively, spend two lava tiles to weaken one nearby enemy. | Make keeping lava compete with converting to water. Test the maximum Ragnarok opening and prevent repeated triggers on the same tiles. |
| 3 | Trickster control depends heavily on drawing Loki | A mid-cost Trickster grants a temporary shield to one adjacent Trickster if two others are controlled. | No extra flips. Check whether the support makes a second Loki too reliable. |
| 4 | Loss-triggered decks lack a deliberate way to choose the exchange | A decoy invites capture by weakening its exposed side. On first defeat it weakens the attacker and grants a small hand buff. | Limit to once per instance. Test with Kū, Amaterasu and Baldr. Distinguish defeat from destruction. |
| 5 | ICE has three cards and no shared payoff in this snapshot | Let one card freeze a single empty approach for one round if an enemy in that row is debuffed. | No stacking or freezing the final legal square. Check whether the opponent has a meaningful alternate route. |

Start with existing-card experiments. Compare the same deck with and without Urashima against single and double guardians, then test against decks without guardians. If the answer works when drawn but is rarely included, investigate deck cost, availability and targeting clarity before adding a new card. Keep these matchup checks separate from overall AI validation.

## Hand and board buff design

Price a buff by the decisions it changes. A hand buff can improve several attacks on placement, lets the player choose a favorable square and can keep helping on defense. It can also go unused. A buff applied after placement usually protects only exposed sides. Ordinary flips retain power buffs, so a captured card can carry that investment to the opponent. Repeated attacks, total-power checks and protection costs create exceptions.

**Starting design hypothesis for one recipient**

| Effect | Prototype | Check |
| --- | --- | --- |
| Flexible hand buff | +1 to all sides | Did it change the attack or the choice of placement? |
| One-time board defense | +2 to all sides through the next enemy turn, on one exposed ally | Does it stop a capture or force a different reply? |
| Recurring or multi-target board effect | Start with +1 per recipient | Count activations before increasing the amount. |
| Board buff that restores a guardian, feeds destruction or triggers another attack | Tune individually | Count extra defenses, removals or flips. Avoid restoring a full guardian charge for free. |

These are prototype values, not live changes. Compare +1 and +2 on the same board target with the same duration before changing targeting or adding an activation. Test average allies separately from Kaʻahupāhau, Fenrir and Kū. An alternative if defense becomes too static is to let the player choose which exposed ally gets +1.

**Replay evidence.** One game per pair from probe-valid, forecast-valid, combos-valid and combos2-valid gave 28 saved matches. Count each played card's active buff effects immediately before placement, summing their mean power across four sides. This excludes buffs gained on placement, including Tide Ward. Of 470 placements, 114 carried a buff, 102 of those included a deck passive. The side that spent more buff power in the first eight placements went 10W 5L 1D, with 12 matches tied on buff totals. Over full matches it went 11W 10L 2D, with five equal totals. These are descriptive associations. The passive Norse bonus when behind, card draws and early board control can all affect them.

Of 272 favorable adjacent enemy comparisons using power immediately before placement, 68 led by exactly one and 139 by one or two. Equal power normally prevents an ordinary capture. These are potential combat thresholds, not observed flips prevented. Terrain, placement effects, existing defenses and changed decisions matter.
