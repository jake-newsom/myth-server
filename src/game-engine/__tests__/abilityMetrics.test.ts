import test from "node:test";
import assert from "node:assert/strict";
import { TriggerMoment } from "../../types/card.types";
import { sanitizeGameStateForPlayer } from "../../utils/sanitize";
import { buildReplayRecord } from "../../services/gameReplay.service";
import { recordAbility } from "../abilityMetrics";
import { triggerAbilities } from "../game.utils";
import { simulationContext } from "../simulation.context";
import { createEmptyBoard, createTestCard, createTestGameState, placeCardOnBoard } from "./ai.test-utils";
import { abilityPrecision } from "../sim/abilityPrecision";

function scenario() {
  const board = createEmptyBoard(4);
  const source = createTestCard({ id:"caster", owner:"p1", abilityId:"thor_push" });
  const position = {x:1,y:1};
  placeCardOnBoard(board, position, source);
  placeCardOnBoard(board, {x:2,y:1}, createTestCard({ id:"enemy", owner:"p2" }));
  const state = createTestGameState({ board });
  state.ability_log = {};
  const cast = () => triggerAbilities(TriggerMoment.OnPlace, {
    state, triggerCard:source, position, triggerMoment:TriggerMoment.OnPlace,
  });
  return { state, cast, source };
}

test("only live casts contribute, and observations stay out of player payloads", async () => {
  const {state,cast} = scenario();
  await simulationContext.withSimulation(async () => cast());
  assert.deepEqual(state.ability_log, {});
  cast();
  const row = buildReplayRecord(state)!.abilities!.caster[0];
  assert.equal(row.ability, "thor_push");
  assert.equal(row.effects,1);
  assert.ok(row.loss > 0);
  assert.equal(sanitizeGameStateForPlayer(state,"p1").ability_log,undefined);
});

test("nested events count once, checks, saves and effects are distinct", () => {
  const {state,cast,source} = scenario();
  const events = cast();
  recordAbility(state,source,"Reaction",events);
  recordAbility(state,source,"Reaction",[],true);
  const row = state.ability_log!.caster.find(r => r.trigger==="Reaction")!;
  assert.equal(row.checks,2);
  assert.equal(row.effects,1);
  assert.equal(row.saves,1);
  assert.equal(row.loss,0);
});

test("duplicating mirrors does not create independent precision", () => {
  const w = Float64Array.of(.2,.1);
  const rows = [1,-1,2,-2].map((x,i)=>({f:new Map([[0,1],[1,x]]),y:i%2}));
  const one = abilityPrecision(rows,w,1,0);
  const two = abilityPrecision([...rows,...rows],w,1,0);
  assert.equal(two.groups,4);
  assert.ok(one.se(0)>0 && Math.abs(one.se(0)-two.se(0))<1e-8);
});
