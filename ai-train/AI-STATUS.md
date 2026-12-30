# Myth AI — start here

Updated 2026-12-30. Read this first when resuming. Keep this page short and replace stale status after each experiment. Put detailed runs in [the experiment log](adaptive-search.md) and card interactions or balance ideas in [the strategy guide](strategy-map.md).

## Current decision

**Keep the existing AI. The win-rate goal is open.** No strategy variant below qualified for promotion. Keep experimental flags simulator-only. Use existing v8 weights and current game rules. No training, card balance changes or deployment in this workstream.

Target at least **60% match score** against frozen `v8.5` on fresh, varied, seat-swapped pairs, with a paired 95% confidence lower bound **above 50%**. Score is (wins + 0.5 × draws) / games. One pair plays the same deal twice with agents swapping seats. Treat the pair as the independent observation.

## Next experiment — can the AI execute a two-move plan?

1. Read both seats of `.ai-sim/v86/setup-valid/96102885-a{1,2}.bin` first. Both trial seats lost with identical starting hands across runs. The first divergence was turn six, Yuki-onna at (1,2) versus Mokumokuren at (1,0). Check which follow-up vanished after the reply.
2. Compare `96102886` in the same folder. The trial kept Hachiman alongside Kaʻahupāhau, then opened Hachiman at (0,3). The baseline opened the guardian there. Both trial seats lost. Replay the guardian first **with the trial hand held fixed** to separate sequencing from mulligan effects. The loss alone cannot establish which opening was better.
3. Test one optional change. When setup and payoff are both held, compare the best legal follow-up after likely replies with the best immediate alternative. For guardians, check recapture lanes, remaining defenses and whether support can still reach her. Drop the plan if the opponent can close it. Use sampled unseen cards for decisions. Reserve actual hidden information for offline diagnosis.
4. Regression cases include the successful guardian recapture in `88702790-a2` (11–5) and a Tide Ward-boosted counter-guardian in `94102827-a1`. Check both. Avoid a blanket guardian-first rule.

## What the evidence supports

Each row covers six pairs against v8.5. Latency is mean milliseconds per decision, trial / baseline. All variants used `fast`. The two combo rows are successive revisions.

| Variant | Stage and seed | W/L/D | Score | ms |
| --- | --- | --- | --- | --- |
| Combo preferences | Natural 941 | 4/6/2 | 41.7% | 238.5 / 269.1 |
| Revised guardian risk | Natural 947 | 3/5/4 | 41.7% | 221.2 / 252.6 |
| Buff thresholds | Screen 887 | 5/4/3 | 54.2% | 225.5 / 260.3 |
| Buffs + mulligan | Screen 887 | 5/4/3 | 54.2% | 237.6 / 268.8 |
| Buffs + mulligan | Natural 961 | 2/7/3 | 29.2% | 244.8 / 270.1 |

- Both combo revisions scored 58.3% in screening, then fell below half on fresh deals. The two buff screens shared all starting hands. Only one natural pair changed an opening hand. The mulligan effect remains unresolved. The combined trial's approximate paired lower endpoint was 9.5%.
- In 28 saved games the side deploying more buff power in the first eight placements went 10/5/1, with 12 ties in buff totals. Over full games it went 11/10/2 with five ties. Deck passives contributed to 102 of 114 buffed placements. Early hand strength is a clue, with substantial confounding.
- The buff rule rewarded captures that needed the extra power, newly viable hand attacks and newly defended open edges. Two replay draws became wins, yet match performance fell short. A preference for early Tsukuyomi over Moʻoinanea also lost a winning replay line. Avoid unconditional card bonuses.
- Player hypotheses worth retaining include protected Tricksters before Loki, holding Kanaloa to reclaim wards, and lava into Poliʻahu then Kupua. See the guide for conditions, counters and separate balance proposals. None is a proven general AI advantage.

## Testing agreement and remaining data

- Start with saved branches. Screen promising changes in **six pairs**. Stop weak candidates early. **40 pairs total per candidate**, including screening, reruns and validation. Ignore historical large sweep commands in the log.
- From `myth-server`, use `src/game-engine/sim/cli/match.ts` with `--a v8.6:<flags> --b v8.5 --balanced screen --close-draws --games 12 --seed 887`. Save unique `--out` and `--replay-dir` paths. Screens are reused diagnostics. Never pool them with validation.
- Validate on natural draws with `--balanced validate`, fresh seeds and unused compositions. Omit `--close-draws`. Choose the validation sample and stopping rule before running. Report W/L/D, score, paired interval method and latency for both sides. Puzzles and branches cannot qualify a candidate.
- **Before the next validation**, address the CLI limit. Validation offsets 0–33 have been used by probe (0–9), forecast (10–15), combos (16–21), revised combos (22–27) and setup (28–33). The current check caps skip plus batch size at 34. It rejects the next offset, 34. Separate the offset from the batch cap and check available unique decks. The recorded pool of 66 compositions leaves 26 after six screens and 34 validation pairs. Verify the pool and ordering before reuse.

## Where to work

Paths below are relative to `myth-server/src/game-engine/`. Replay files are local and may be absent on another checkout.

- [Search](../src/game-engine/sim/sim.adaptiveSearch.ts) and [agent flags](../src/game-engine/sim/sim.agents.ts) — shortlist, sampled replies and optional variants.
- [Combo logic](../src/game-engine/sim/sim.combos.ts) and [buff and opening rules](../src/game-engine/sim/sim.buffPlan.ts) — previous hypotheses.
- [Branch diagnostics](../src/game-engine/sim/cli/branch.ts) and [paired match runner](../src/game-engine/sim/cli/match.ts) — replay and evaluation.

**After a run**, update the current decision, next replay, remaining offsets and date here. Append the candidate flags, hypothesis, seeds, offsets, replay paths, results, latency, uncertainty and reason to stop or advance to the experiment log.
