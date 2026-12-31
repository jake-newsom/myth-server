# Suggested balance patch

**First priority — make the best 3-point cards earn their slots.** A deck should have a reason to choose Hachiman over Gashadokuro, or Urashima over Tawara, before it sees the opponent. Give each strategy a useful common or rare so the deck still works when its legendary stays in the draw pile.

I reviewed the 90 characters and three bosses against the [strategy map](strategy-map.md), local character data and [ability handlers](../src/game-engine/abilities/). These are playtest proposals. Leave unlisted characters, rarities, deck costs and unspecified effects unchanged. Power values run **top / right / bottom / left** before upgrades. An ability’s ±1 applies to every side unless specified. “Adjacent” means orthogonal.

## First patch

The [strategy map](strategy-map.md#what-the-local-sample-supports) found Kaʻahupāhau in 33 of 66 distinct player decks, Tawara in 24 and Urashima in two. In the same snapshot I counted Gashadokuro in 26, and seven of 13 Momotarō decks had zero BEAST cards. These are deck choices, not win rates. The changes below give players a reason to trade generic strength for synergy.

| Character | Proposed change | Deck decision |
| --- | --- | --- |
| Kaʻahupāhau | Keep **7/7/7/9** and the −3 cost. She cannot protect another Kaʻahupāhau. | A single guardian still buys two saves at base power. Two guardians leave each other open to attack. |
| Urashima Tarō | **7/6/7/8 → 9/6/7/8**. Keep unrestricted targeted silence and its current duration. | Point the 9 at a defender while silencing the guardian behind it. Still vulnerable on the right. |
| Tawara Tōda | **10/8/10/7 → 9/8/9/7**. Keep the strict lower-total requirement and normal protection. | At 33 total he can still shoot a base guardian at 30. A single +1 hand buff takes him to 37 and opens up targets at 33–36. |
| Hachiman | Keep the random WAR hand buff. The recurring +1 row buff now affects only other allied WAR cards. | Build a WAR formation with Benkei and Tyr. Parking him beside a guardian no longer refills her. |
| Gashadokuro | **13/12/7/8 → 11/10/7/8**. Adjacent enemies get −1 before combat, increased to −2 if you already control another UNDERWORLD card. | Milu and Nightmarchers earn the stronger opening for Hel. Test the ability change before cutting base power. |
| Momotarō | Gain +1 when **you** play a BEAST and +1 when a BEAST on either side is defeated. Keep hand and board triggers. | Bring your own Beasts. A captured Kitsune still pays out, even though Loki loses a roll. |
| Loki | Roll once for each **other** controlled TRICKSTER, up to four rolls. Keep 65%, random targets and the protection bypass. | Playing Loki alone gives no free capture. Three allies yield 1.95 expected special captures with enough targets. A second Loki still counts the first. |
| Jorōgumo | Keep the web. After combat, if you control two other TRICKSTERs, protect the weakest adjacent allied TRICKSTER from its first defeat through the opponent’s next turn. Break total-power ties clockwise from top. | A cheap way to hold a formation even without Loki. The opponent can still attack Jorōgumo. |
| Kanaloa | While held, ward each SEA play and each play on WATER for +1. A card qualifying twice gets one ward per Kanaloa. Keep the existing reclaim, including wards on captured cards. | A SEA roster works immediately. Njord lets a mixed deck earn the same payoff by choosing where to play. |
| Kupua | Replace one random −2 hit per WATER tile with one per tile **up to four**, striking different enemies. | A full row earns the maximum sweep. Flooding the board can no longer dump every hit onto one enemy. |
| Pele | Keep +1 per new LAVA tile, capped at **+3 per turn** from Lava Field, shared across hand and board. Refreshing existing LAVA gives nothing. | Surtr still supplies a burst. Kamapuaʻa can keep growing Pele on later turns. |
| Lava Scout | Add “Before combat, if at least two adjacent tiles contain LAVA, gain +2 through the opponent’s next turn.” Check once on placement. | A zero-cost reason to leave lava in place before converting it with Poliʻahu. |

## Second patch candidates

Test each group separately after the first changes settle.

| Character | Proposed change | Deck decision |
| --- | --- | --- |
| Hel | Keep her UNDERWORLD power gain. If you control another UNDERWORLD card before combat, keep the existing lasting locks. Otherwise her captures are protected only through the opponent’s next turn. | Surviving support matters. Try this only if Gashadokuro’s change leaves standalone Hel too attractive. |
| Milu | **8/8/7/7 → 8/8/5/7**. Replace repeated −5 retaliation with “On first defeat, give the attacker −3 and your weakest hand card +1.” Use the controller just before defeat. Destruction does nothing. | Offer the bottom edge to charge Kū or Amaterasu. Hide it to keep an UNDERWORLD ally for Hel. |
| Jormungandr | Keep SEA scaling. Titan Shell prevents non-Thor defeats only while you control another SEA card. Thor always ignores the shell. | Take the supporting SEA card first to open an ordinary attack. |
| Moʻoinanea | On WATER, grant a random hand card +1 instead of +2. Grant +2 if that recipient is SEA. | Njord still enables the engine. More SEA cards make the stronger buff reliable. |
| Yuki-onna | Row penalty **−3 → −2**. Before applying it, if an enemy in the row already has a debuff and you control another ICE card, choose one empty tile in that row to block for the opponent’s next turn. Skip if a freeze is active or fewer than two other legal replies would remain. | Skadi sets up the intersection. Poliʻahu offers a second route through WATER. |
| Ice Fisher | Add ICE alongside HUMAN and SEA. Keep **3/3/6/5** and no ability. | Gives ICE an inexpensive setup card that also fits Njord decks. |
| Lono | Keep +1 to NATURE in hand and existing protection. If you already control two other NATURE cards, give those hand cards +2 instead. | A committed NATURE deck gets a reason to spend nine points on Lono over Odin. |
| Tsuchinoko | **4/4/3/3 → 6/4/3/3**. | Give BEAST/NATURE a directional attacker that can compete with the BEAST/TRICKSTER commons. |
| Māui | In hand, gain +1 at round end up to +3. In play, replace the random TRICKSTER hand buff with +1 to the weakest TRICKSTER in hand each round. | Playing Māui early helps the next Trickster survive. Waiting still gives a useful finisher. |
| Susanoo | **14/15/7/8 → 13/13/7/8**. Keep destroying the strongest enemy BEAST or DRAGON and retain the Orochi bonus. | A strong answer to BEAST and DRAGON should cost some attacking power in other matchups. |

## Three bosses

| Boss | Recommendation | Why |
| --- | --- | --- |
| Ragnarok | Keep **9/9/9/9** and the full one-round lava field. Apply −1 to enemy GOD cards in hand **once on placement** instead of every turn end. | Preserve the dramatic terrain turn. Pele’s cap handles the opening burst, and later GOD draws remain usable. |
| Te Parata | Keep **9/9/9/9** and the unrestricted enemy swap. Change −2 to **−1**, retaining −2 if the enemy lands on WATER. Check terrain on arrival. | Reaching a sealed corner is already powerful. Njord or Hauwahine can prepare a stronger landing square. |
| Namazu | **Hold at 11/12/4/9.** Keep the chosen fault line after combat through the end of your next turn. | The weak bottom edge and delayed protection give opponents a route around the fault. Check consecutive faults alongside Heimdall before cutting duration. |

## What I’d playtest first

Use the same deals with seats swapped. Change one rule at a time, then test the package. Keep boss games separate from ordinary deck comparisons.

1. **Guardian versus breach.** Compare Urashima, Tawara and neither against zero, one and two guardians. Count saves, successful attacks after silence and turns with no useful target. Start with the guardian rule alone.
2. **Tricksters versus Beasts.** Start both decks with Kitsune, Tanuki and Bakeneko. Branch into Jorōgumo, Māui and Loki for board control, or Tsuchinoko, Okuri-inu and Momotarō for trades. Check games without Loki and games with two copies.
3. **Fire versus conversion.** Replay the same Surtr opening into Lava Scout or Poliʻahu followed by Kupua. Record captures and usable replies across the next two turns. Repeat with Ragnarok and Pele in the opening hand.
4. **WAR versus UNDERWORLD.** Compare Hachiman plus Benkei with Milu plus Gashadokuro at equal deck cost. Swap the supports for unrelated cards. If both packages perform just as well without support, the patch missed its main goal.

Keep Odin, Freyja, Tsukuyomi and the deck passives steady as comparisons. The map found deck passives on 102 of 114 buffed placements. That makes a blanket hand-buff nerf hard to justify from these replays.
