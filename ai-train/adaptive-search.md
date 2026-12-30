# Adaptive search (v8.5)

[Start here for current AI findings, test limits and next steps](AI-STATUS.md)

The live server uses the existing v8 weights and rule-based mulligan. To
restore v8 move selection, set `AI_ADAPTIVE_SEARCH=false` and restart the
server and its AI workers. Both versions retain the legacy fallback.

| Playable spaces | Starting moves searched | Placement depths | Deals with draws |
| --- | --- | --- | --- |
| 9 or more | Best 6 | 2 | 3 |
| 6–8 | Best 8 | 2 | 3 |
| 4–5 | Best 8 | 2, then 3, then all remaining spaces | 5 |
| 1–3 | All | Remaining spaces | 5 |

The search shuffles the bot's deck and deals the opposing hand from the
combined unseen pool before scoring placements. It reuses each deal across
candidates. With both decks empty, it searches one deal. The first ranking
always completes. Once the one-second soft budget expires, the bot keeps the
last fully compared set of moves or falls back to that ranking.

Alpha-beta search handles forced passes without spending a placement. Its
result is conditional on the sampled deal, random effects and the existing
neural reveal-target heuristic. It does not enumerate chance events or track
opponent cards revealed on previous turns.

## Local evaluation

Run from myth-server with the local deck pool and puzzle snapshots available.
The simulation names pin both sides to the shipped v8 weights and vocabulary.

```sh
node -r ts-node/register/transpile-only src/game-engine/sim/cli/benchmark-win2.ts .ai-sim/puzzles-win2-all.json
for seed in 1 2 3 4 5 6 7 8; do
  node -r ts-node/register/transpile-only src/game-engine/sim/cli/match.ts \
    --a v8.5 --b v8 --games 250 --seed "$seed" --out ".ai-sim/match-v85-$seed.json"
done
```

The December 29 run used eight concurrent processes, 660 decks and 1,000
seat-swapped pairs. Results depend on machine load because search uses a
wall-clock deadline. v8.5 won 968, lost 902 and drew 130 with zero simulation
errors. Giving draws half credit yields 51.65% with an approximate 95%
interval of 50.74–52.56% computed over pair means. Parallel mean times
were 618 ms for v8.5 and 384 ms for v8 including mulligans and hand choices.
In ten separate single-process games, mean placement times were 367 ms and
158 ms respectively, with 95th percentiles of 1,000 ms and 297 ms.

| Saved card and tile matches | v8 | v8.5 |
| --- | ---: | ---: |
| Original snapshots with hidden draws | 302/505 | 412/505 |
| Hard subset | 39/136 | 88/136 |
| Empty decks (riddle files 101, 202, 303, 404) | 431/713 | 675/713 |
| Hard subset | 64/205 | 189/205 |

Hard positions are those where the greedy play gained more immediately
than the saved answer. With hidden draws, a different deal may favor a
different move. The benchmark compares character name and tile only.

## Small decision reviews

The default feature list is now `stableFinal,finalShot,shotPair,disruption`.
The disruption option compares explicit Urashima and Tawara targets on every
root placement. With more than three spaces open, it adjusts preferences for
access, guardian protection, follow-up attacks and Frigg timing. Frigg's
revealed choice searches the opponent's next reply. To restore the previous
defaults, use `AI_SEARCH_FEATURES=stableFinal,finalShot,shotPair`.

Set `AI_SEARCH_FEATURES=`
to use the unmodified v8.5 strategy. In a full-strength last-tile decision
involving Loki, the bot compares up to 16 complete rounds of simulated
outcomes. It retains the earlier choice on timeout. The controlled Loki/Oni
fixture yielded 32 wins versus 29 in 32 paired seeds on one board. This
measures the specific failure mode, not overall match strength.

From myth-server, capture two mirror games and inspect a trusted local replay.
The binary files contain both hands and deck orders. Keep them private.

```sh
node -r ts-node/register/transpile-only src/game-engine/sim/cli/match.ts --a live --b v8.5 --seed 381 --mirror --player-share 1 --games 2 --replay-dir .ai-sim/review
node -r ts-node/register/transpile-only src/game-engine/sim/cli/mistakes.ts .ai-sim/review/38101143-a1.bin --mid
node -r ts-node/register/transpile-only src/game-engine/sim/cli/mistakes.ts .ai-sim/review/38101143-a1.bin
```

The reviewer uses hindsight and one seeded realization. Midgame values are
two-ply neural estimates. The default mode searches up to six remaining
placements within 15 seconds. Alternative rank is a fresh sample and can
differ from the original search. The reviewer uses automatic ability targets
for alternative placements. Verify promising alternatives by playing both
lines before acting on a score difference.

The optional `replies` experiment estimates the worst available final card
using sampling without replacement. Run `reply-check.ts` with a win-in-two
JSON file, offset and count to check up to 40 greedy continuations. A draw
became a win in one of 40 examples, with no changes in 20 holdouts. It is
disabled by default.

To check how often the last-tile change affects natural hands, run the
following from myth-server. This takes the saved first move and a greedy
response, then compares v8.5 and the live agent on the same final position.
It skips positions where Loki is no longer in hand and caps at 40 boards.

```sh
node -r ts-node/register/transpile-only src/game-engine/sim/cli/check-final.ts .ai-sim/riddle-*.json .ai-sim/puzzles-win2-all.json
```

On 20 qualifying boards the chosen card changed once, with the same outcome
on all 20. These fixtures are biased toward positions with a winning final
move because the first move comes from a solved puzzle.

The finalShot option compares explicit Tawara Tōda targets with automatic
play on the last playable tile. An equal terminal score retains the original
move. This also covers a one-card hand, where the target is still a decision.

For a more difficult test, use the greedy first move in positions where
that move gains more immediately than the recorded solution. Both versions
then face the same greedy reply. The script excludes nonterminal lines.

```sh
TRAPS=1 FOCUS='Tawara Tōda' node -r ts-node/register/transpile-only src/game-engine/sim/cli/check-final.ts .ai-sim/riddle-prod*.json .ai-sim/puzzles-win2-all.json .ai-sim/riddle-[1-4]*.json
```

One of nine eligible positions improved from a draw to a win (seed 80815028,
target x=0, y=1). The other eight outcomes were unchanged. This small,
selected set establishes a tactical improvement only.

With two tiles open and both decks empty, shotPair searches explicit
Piercing Shot targets for both players. To evaluate it, set SHOTS=1 and run
reply-check.ts with the puzzle file, offset 0, count 20 and candidate live.
On two sets of 20 qualifying puzzles, 25 ended cleanly in the two-placement
comparison. One draw became a win (50517443), 24 outcomes stayed the same
and 15 cases were skipped. Earlier checks assumed identical decisions always
ended in two moves. The checker now verifies completion for those too.

### Midgame screens against v8.5

Same six seat-swapped deck pairs, seed 501. Each row is a separate
screen. Do not pool these games or use them as held-out validation.

| Trial | W/L/D | Score | Mean ms per decision (trial / baseline) |
| --- | --- | --- | --- |
| Strong edges facing open tiles | 4/5/3 | 45.8% | 480.2 / 489.3 |
| Rotate unseen cards between samples | 6/5/1 | 54.2% | 321.2 / 323.3 |
| Probability-weighted replies | 6/6/0 | 50.0% | 395.7 / 347.6 |

Stopped all three after screening. The simulator-only v8.6:weighted
option estimates each possible reply card's best placement with 6–12
spaces open. Hand probabilities assume uniform sampling without replacement.
Card effects and draws still depend on one simulated context per card.
The weighted trial split every pair. Inspect changed moves in the saved
replays before spending more games on opponent modeling.

### Three-placement planning

The capture-based planner tried five different reply tiles and four
follow-ups. It scored 4W 7L 1D (37.5%, 399.5 vs 490.6 ms/decision).
Removed after screening. In the 42 opposing turns at placements 6–12,
ranking with the actual hand for diagnosis included the played tile 38
times but the card and tile together only 9 times. Ranking by the opponent's
one-ply network score instead included the card and tile 28 times in the
top three. These are hindsight diagnostics only.

Simulator option v8.6:forecast uses sampled hands, keeps three candidate
moves with 6–12 spaces left, ranks replies from the responding player's
perspective and searches our follow-up against each of the top three.
Screen seed 501 produced 6W 4L 2D (58.3%, 760.8 vs 710.4 ms/decision).
Some paired games diverged before the feature activated. Wall-clock
timeouts can affect search depth. Exclude screening from validation.

Forecast validation stopped at six fresh pairs (seed 723, skip 10).
5W 5L 2D, 50.0%, approximate paired lower endpoint 37.3%,
743.1 vs 728.3 ms/decision. No promotion. On five saved losses the
15-second per-game hindsight review completed 12 midgame decisions by
the candidate. Six had a higher two-ply estimate available, five outside
the top three on a separate sampled deal. The largest gap was Baldr at
(2,1) on turn 10 of 72302169-a1. It ranked 18th from the mover's
perspective and third when minimizing the sampled opponent's evaluation.
This motivated testing a mixed shortlist without changing leaf values.

The cross shortlist screen (501) stopped at 6W 5L 1D, 54.2%,
703.7 vs 688.4 ms/decision. Saved move records now include decisionSeed
and decisionMs. Across both seats, 30/48 placements on turns 1–4, 15/84
on turns 5–11 and 31/64 on later turns took at least 1000 ms. Elapsed
time includes state cloning and does not establish how many iterations
completed. Both experimental planners remain disabled in live play.

### Search throughput

The optional fast evaluator shares input loads across four independent
hidden-layer dot products while preserving accumulation order. It matched
the default exactly on 392 evaluations from both seats of the cross replays.
On two passes through those inputs, median user CPU time over three runs
was 140 ms vs 354 ms. This measures inference alone.

The fast+race candidate keeps four, three, two, two and one moves after
successive deals with more than five tiles open. Seed 501 screening stopped
at 4W 4L 4D, 50.0%, 678.5 vs 741.7 ms/decision. System load varied.
No demonstrated score improvement. Keep fast separately available for
subsequent strategies. Frozen v8.5 retains the original dot products.

### Ratings and mulligans

In the first four turns of 22 saved deals (one replay per pair from race,
forecast-valid and probe-valid), the acting hand averaged 0.020 in existing
draft ratings vs -0.054 in the deck. The gap narrowed by turns 9–12
(-0.025 vs -0.061). These are draft ratings, not match probabilities.

The optional fast+ratings screen swapped cards below the deck mean and
modeled two weak discards from hypothetical shuffled hands during search.
This is an approximation, especially when fewer cards were replaced.
Screen 501 stopped at 5W 4L 3D (54.2%, paired lower endpoint 34.5%).
Mean latency was 470.8 vs 561.4 ms/decision. Five of twelve starting hands
changed relative to rule mulligans on the same deals, with 1W 1L 3D in
that subset. Do not attribute these outcomes to the swaps alone.

### Spending high-rated cards earlier

Removed after the seed 501 six-pair screen. With more than three spaces
and fewer expected plays than cards in hand, the candidate added 0.35
times the difference from the hand's mean draft rating in atanh space
to root rankings and non-extreme search scores. With the fast evaluator
it scored 4W 7L 1D (37.5%, 618.0 vs 702.5 ms/decision). Counting empty
cells in replays, the top-rated card was played 23/33 times in this
window vs 10/30 for v8.5. The screen does not support this preference.

### Late midgame continuation

In ten close losses with four spaces left and the losing side to act,
a hindsight four-placement search found seven positions scoring -1 for
every move. Two improved to nonterminal estimates, one already scored
a draw. These are sampled lines, not proofs. A different seed or move
ordering can change ability outcomes.

Removed the fast+rollout screen after 5W 7L 0D on seed 501 (41.7%,
697.3 vs 744.4 ms/decision). It considered four root moves with five
to eight spaces open, then followed each player's one-ply favorite until
searching the last two placements. Three pairs diverged before turn five.

Use mistakes.ts replay.bin --spaces=4 to isolate that stage. The reviewer
reports estimatedLeaves for nonterminal value calls during scoring.
A positive count means effects or remaining moves required estimates.
Replay probe-valid/60701830-a1.bin yielded a possible draw with Milu
at (2,1) but included 267 nonterminal evaluations. Do not treat that
as a guaranteed save.

### Existing auxiliary margin prediction

Use sim/cli/compare-heads.ts with match JSON paths and adjacent replay
folders. The tool compares both perspectives on placements 5–12.
The existing score margin output, scaled as tanh(4 × margin), reduced
mean squared error against final outcomes from 0.5492 to 0.5196 over
1,088 correlated evaluations from forecast-valid, probe-valid, ratings,
race and rollout. The gain shrank to 0.7070 vs 0.7016 on the margin
screen. Predicting played positions is different from ranking alternatives.

Stopped fast+margin at six screen pairs, seed 501. 4W 6L 2D (41.7%),
511.9 vs 585.3 ms/decision. No promotion. Future diagnostics should
compare candidate actions on matched continuation deals.

### Matched continuations

Run `node -r ts-node/register/transpile-only src/game-engine/sim/cli/branch.ts cases.json`
with a JSON array of cases. Each case specifies a binary replay file
(`file`), `turn`, integer `seed` and `alternative` move with cardId and
position. Supply `original` to override the recorded move. The two lines
use cloned starting deals and identical per-step seeds. A fixed two-ply
policy samples a world for each decision and searches the three highest
ranked placements (all placements for the last two tiles). Random effects
can consume different numbers of draws within a step. This is an offline
diagnostic, not a reproduction of the original match or live search.

Six two-ply alternatives selected in hindsight from forecast-valid losses
improved one continuation, worsened two and left three results unchanged.
Weighting the best deal when behind and worst when ahead changed only two
of the checked late-midgame choices in race, ratings, margin and cross.
One win turned into a loss and one stayed a win. Skipped match screening.

Considering the opponent's top three replies instead of all legal replies
improved one of six selected continuations from a loss to a draw, with
five unchanged results. A second run reproduced all six pairs of lines.
Removed fast+likely after screening at 5W 7L 0D (41.7%, seed 501,
224.5 vs 260.5 ms/decision). Continuations can reject weak ideas cheaply
but do not establish overall improvement.

### Chance and orientation diagnostics

Across 176 saved moves from placements 5–12 (one replay per pair from
race, forecast-valid and probe-valid), five different effect seeds produced
a one-ply value range above 0.1 just twice. Both had Nightmarchers in play.
Sharing effect seeds across sibling actions turned two of six selected
wins/draws/losses into worse results and improved none. Removed before
match screening.

The simulator-only fast+reflect averages the v8 model on the encoded
position and a left-right reflection with directional power swapped.
This is an approximation because some abilities are directional. One of
six selected continuation pairs improved and five were unchanged.
Opening moves differed in every screen pair but outcomes stayed identical
by seat. Stopped at 4W 4L 4D (50.0%, 268.2 vs 268.4 ms/decision, seed 501).

### Screening deals and comeback regression

Across 16 screens using the same six seed-501 deals, seat one won all
32 games on the sixth deal. Seat two won 29 and drew three on the third.
Use `--balanced screen --close-draws --games 12 --seed 887` for further
screens. Per deck, compare 24 shuffled deals without playing matches,
alternating the desired starting seat. Use the smallest maximum gap
between the seats' cumulative draft ratings after the rule mulligan
and after three and seven further draws. Mean maximum gap fell from
0.792 to 0.240. This is a proxy for draw strength only. Validation rejects
the flag and continues to use natural draws on disjoint decks.

Keep race/50101506-a1.bin turn 11 as a diagnostic. Seat two trails 1–9.
With branch seed 5060252261, sim-p2:8 (Baldr) at (2,1) wins by two.
At (1,1) the same card draws. Playing sim-p2:15 at (2,1) targeting (0,2)
loses by two. Use the original override to fix the reference action.
The continuation policy is fixed and this is not a forced win.

Replay-only rejections included increasing midgame search to 12 moves
and five deals (one win became a draw), rewarding expected last placement
(three worse outcomes), and searching one extra move on a one-tile cutoff
(one better and one worse). No full matches were spent on these trials.

### Player-provided combo plans

Simulator flag `v8.6:fast+combos` uses existing v8 weights with the
faster evaluator. The following hand-authored preferences influence
the shortlist and searched move scores with more than three spaces.
All magnitudes are provisional. The engine still resolves actual moves.

- Look for Kaʻahupāhau corners with an available recapture, Hachiman in
  her row, Tyr, Hiʻiaka, and mutual protection. A guardian needs at least
  three power on every side and must be unsilenced. Ally protection is
  board-wide. Adjacent guardians close an attack lane. Tawara respects
  protection, Loki bypasses it.
- Wall off controlled Tricksters while holding Loki. Favor a midgame Loki
  when enough enemies and controlled Tricksters are present, particularly
  with another copy in reserve. The engine rolls once per controlled
  Trickster including Loki. It chooses targets randomly.
- Prefer early Tsukuyomi and defer Kanaloa until late. Count only Tide
  Wards with the matching source ID when easing the penalty.
- Prefer Kamapuaʻa or Ragnarok with Pele available. Favor Poliʻahu with
  lava to convert and Kupua held, then Kupua when water is present.

Two of six changed replay continuations turned draws into wins, both
from the same deal. First screen (887, close draws) 6W 4L 2D, 206.4
vs 246.2 ms/decision. Natural validation (941, skip 16) 4W 6L 2D,
238.5 vs 269.1 ms/decision. No promotion.

In 88702790-a2, the AI placed Kaʻahupāhau on (3,0), lost her to Baldr,
recaptured with Gashadokuro and played Tyr twice, winning 11–5.
In 94102827-a1 the opponent instead used a Tide Ward-boosted second
guardian to take the corner. The revised preference counts independent
recapture lanes and approximates counter risk from the aggregate unseen
pool. It values two ready guardians on either side in nonterminal leaf
evaluations. The revision avoided the exposed play on that replay and
kept the successful corner in the other game. This is a regression
check only. Revision screen 887 produced 6W 4L 2D, 204.4 vs 246.1 ms.

Revised combo validation on seed 947, skip 22, stopped at six fresh pairs.
3W 5L 4D (41.7%, paired lower endpoint 25.3%), 221.2 vs 252.6
ms/decision. Keep optional. See strategy-map.md for candidate plans.

### Strategy map experiment — buff thresholds and opening hands

Optional v8.6 flags. `buffs` scores an actual capture when the temporary
buff covered the winning margin, a newly available hand attack, or an
open edge defended against more of the unseen pool. It runs with more
than five spaces remaining. Six saved continuations produced two
draw-to-win changes and four unchanged outcomes. Adding combo preferences
lost a win to a draw in another six continuations. An opening-only trial
also changed a winning Moʻoinanea line to a losing Tsukuyomi line in
94102827-a1. Dropped that preference. These are diagnostics only.

`setup` vetoes selected mulligan discards, including a guardian with
support and its support card, without consulting draw order. On the
same six close-draw pairs (887) fast+buffs and fast+setup+buffs both
scored 5W 4L 3D (54.2%, approximate paired lower endpoint 46.0%).
Mean ms per decision versus v8.5 were 225.5 vs 260.3 and 237.6 vs
268.8 respectively. All twelve trial opening hands matched across
the two runs. Treat this as one screen with no mulligan exposure.

Fresh natural draws (961, skip 28) stopped after six pairs. fast+setup+buffs
scored 2W 7L 3D (29.2%, approximate paired lower endpoint 9.5%),
244.8 vs 270.1 ms/decision. Only 96102886 changed an opening hand.
The trial kept Hachiman alongside Kaʻahupāhau but led with Hachiman
at (0,3) where the baseline led with the guardian. Both trial seats
lost. Also inspect 96102885, a double loss with identical openings and
first divergence on turn six. Keep both flags off by default.
