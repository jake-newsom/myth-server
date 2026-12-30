import { GameLogic } from "../game.logic";
import test from "node:test";
import assert from "node:assert/strict";
import { InGameCard } from "../../types/card.types";
import {
  createTestCard,
  createTestGameState,
  placeCardOnBoard,
} from "./ai.test-utils";
import {
  sampleWorld,
  ratedMulligan,
  spreadDeal,
  expectedReply,
  AdaptiveSearchAgent,
} from "../sim/sim.adaptiveSearch";
import { simulationContext } from "../simulation.context";
import { winningFirstMoves } from "../riddle.solver";
import { StateEncoder, reflectEncoded } from "../sim/sim.encoder";
import { ValueNet } from "../sim/sim.valueNet";

function ending() {
  const hydrated: Record<string, InGameCard> = {};
  const state = createTestGameState({
    player1Hand: ["weak", "strong"],
    player2Hand: ["reply"],
    hydrated,
    turnNumber: 14,
  });
  function add(id: string, owner: string, n: number) {
    const card = createTestCard({
      id,
      owner,
      power: { top: n, bottom: n, left: n, right: n },
    });
    hydrated[id] = card;
    return card;
  }
  add("weak", "p1", 1);
  add("strong", "p1", 8);
  add("reply", "p2", 5);
  for (let i = 3; i < 16; i++) {
    const owner = i === 3 || i === 4 || i >= 12 ? "p1" : "p2";
    placeCardOnBoard(
      state.board,
      { x: i % 4, y: Math.floor(i / 4) },
      add("tile" + i, owner, 4)
    );
  }
  return state;
}

// Deliberately rank the only winning move last to test full-width search.
class MisledAgent extends AdaptiveSearchAgent {
  protected override value(state: ReturnType<typeof ending>, me: string) {
    if (state.winner || state.board.every((row) => row.every((c) => c.card))) {
      return super.value(state, me);
    }
    return state.board[0][0].card?.user_card_instance_id === "weak"
      ? -0.9
      : 0.5;
  }
}

function choose(budget: number, state = ending()) {
  const agent = new MisledAgent(
    "test",
    {} as ValueNet,
    {} as StateEncoder,
    budget
  );
  return simulationContext.withSimulation(
    () => agent.chooseMove(state, "p1"),
    3
  );
}

test("search finds the unique sacrifice outside the v8 shortlist", async () => {
  const state = ending();
  const before = structuredClone(state);
  const wins = await winningFirstMoves(state, 3);
  assert.deepEqual(wins, [{ cardId: "weak", position: { x: 0, y: 0 } }]);
  assert.deepEqual(await choose(5000, state), wins[0]);
  assert.deepEqual(state, before);
});

test("expired budget keeps a legal one-ply fallback", async () => {
  const move = await choose(0);
  assert.ok(move);
  assert.notDeepEqual(move, { cardId: "weak", position: { x: 0, y: 0 } });
});

test("a forced pass consumes no placement", async () => {
  const state = ending();
  state.player2.hand = [];
  const wins = await winningFirstMoves(state, 3);
  const move = await choose(5000, state);
  assert.ok(wins.some((w) => JSON.stringify(w) === JSON.stringify(move)));
});

test("hidden hand and deck order cannot affect a seeded sample for either seat", async () => {
  for (const me of ["p1", "p2"]) {
    const state = ending();
    const mine = me === "p1" ? state.player1 : state.player2;
    const opp = me === "p1" ? state.player2 : state.player1;
    mine.deck = ["a", "b", "c"];
    opp.deck = ["d", "e", "f"];
    const deal = () =>
      simulationContext.withSimulation(async () => sampleWorld(state, me), 99);
    const before = structuredClone(state);
    const first = await deal();
    assert.deepEqual(state, before);
    mine.deck.reverse();
    [opp.hand[0], opp.deck[0]] = [opp.deck[0], opp.hand[0]];
    assert.deepEqual(await deal(), first);
  }
});

test("last tile: a lucky Loki roll must not displace a reliable capture", async () => {
  const state = ending();
  const cache = state.hydrated_card_data_cache!;
  // Seven allies and eight enemies. Either capture wins, no capture draws.
  for (const [x, owner] of [
    [1, "p2"],
    [2, "p1"],
  ] as const) {
    const id = "added" + x;
    cache[id] = createTestCard({
      id,
      owner,
      power: { top: 6, right: 6, bottom: 6, left: 9 },
    });
    placeCardOnBoard(state.board, { x, y: 0 }, cache[id]);
  }
  // Loki and Oni stat lines from the player pool. Only Oni beats the
  // southern defender's top side. Neither beats the eastern defender.
  cache.tile4.owner = cache.tile4.original_owner = "p2";
  cache.tile5.owner = cache.tile5.original_owner = "p1";
  cache.tile4.current_power.top = 7;
  cache.tile4.base_card_data.base_power.top = 7;
  cache.strong = createTestCard({
    id: "strong",
    owner: "p1",
    power: { top: 9, right: 8, bottom: 8, left: 8 },
  });
  state.turn_number = 16;
  cache.weak = createTestCard({
    id: "weak",
    owner: "p1",
    abilityId: "loki_flip",
    tags: ["TRICKSTER"],
    power: { top: 10, left: 8, right: 9, bottom: 7 },
  });
  const agent = new AdaptiveSearchAgent(
    "stable",
    {} as ValueNet,
    {} as StateEncoder,
    1000,
    1,
    { stableFinal: true }
  );
  const base = new AdaptiveSearchAgent(
    "base",
    {} as ValueNet,
    {} as StateEncoder
  );
  let before = 0,
    after = 0;
  for (let seed = 1; seed <= 32; seed++) {
    const original = await simulationContext.withSimulation(
      () => base.chooseMove(state, "p1"),
      seed
    );
    const wins = async (m: NonNullable<typeof original>) => {
      const out = await simulationContext.withSimulation(
        () => GameLogic.placeCard(state, "p1", m.cardId, m.position),
        10000 + seed
      );
      return Number(out.state.winner === "p1");
    };
    before += await wins(original!);
    const chosen = await simulationContext.withSimulation(
      () => agent.chooseMove(state, "p1"),
      seed
    );
    after += await wins(chosen!);
    assert.equal(chosen?.cardId, "strong");
  }

  assert.equal(after, 32);
  assert.ok(after > before);
});

test("Tawara can win with only one card and tile by targeting outside combat", async () => {
  const state = ending();
  const cache = state.hydrated_card_data_cache!;
  state.player1.hand = ["shot"];
  state.turn_number = 16;
  const power = (n: number) => ({ left: n, right: n, top: n, bottom: n });
  cache.shot = createTestCard({
    id: "shot",
    owner: "p1",
    abilityId: "tawara_piercing_shot",
    power: power(8),
  });
  for (const x of [1, 2]) {
    const id = "enemy" + x;
    cache[id] = createTestCard({
      id,
      owner: "p2",
      power: power(x === 1 ? 7 : 5),
    });
    placeCardOnBoard(state.board, { x, y: 0 }, cache[id]);
  }
  await simulationContext.withSimulation(async () => {
    const pos = { x: 0, y: 0 };
    const automatic = await GameLogic.placeCard(state, "p1", "shot", pos);
    assert.equal(automatic.state.winner, null);
    const agent = new AdaptiveSearchAgent(
      "shot",
      {} as ValueNet,
      {} as StateEncoder,
      1000,
      1,
      { finalShot: true }
    );
    const move = await agent.chooseMove(state, "p1");
    assert.ok(move?.targetPosition);
    const aimed = await GameLogic.placeCard(
      state,
      "p1",
      "shot",
      pos,
      move.targetPosition
    );
    assert.equal(aimed.state.winner, "p1");
  }, 42);
});

test("with two tiles and empty decks, aim away from the ordinary capture", async () => {
  const s = ending(),
    cache = s.hydrated_card_data_cache!;
  const power = (n: number) => ({ top: n, bottom: n, left: n, right: n });
  for (const [i, owner, n] of [
    [2, "p1", 4],
    [4, "p2", 7],
    [5, "p1", 4],
    [12, "p2", 4],
  ] as const) {
    const id = "tile" + i;
    cache[id] = createTestCard({ id, owner, power: power(n) });
    placeCardOnBoard(s.board, { x: i % 4, y: Math.floor(i / 4) }, cache[id]);
  }
  s.turn_number = 15;
  cache.shot = createTestCard({
    id: "shot",
    owner: "p1",
    abilityId: "tawara_piercing_shot",
    power: power(8),
  });
  cache.reply = createTestCard({ id: "reply", owner: "p2", power: power(1) });
  s.player1.hand = ["shot"];
  const { createAgent } = await import("../sim/sim.agents");
  const score = async (name: string) =>
    simulationContext.withSimulation(async () => {
      const m = await createAgent(name).chooseMove(s, "p1");
      assert.ok(m);
      const placed = await GameLogic.placeCard(
        s,
        "p1",
        m.cardId,
        m.position,
        m.targetPosition
      );
      const end = await GameLogic.placeCard(placed.state, "p2", "reply", {
        x: 1 - m.position.x,
        y: 0,
      });
      return end.state.winner;
    }, 12);
  assert.equal(await score("v8.5"), null);
  assert.equal(await score("v8.6:shotPair"), "p1");
});

test("spread deals keep revealed cards and cover unseen cards before repeating", () => {
  for (const me of ["p1", "p2"]) {
    const first = ending();
    const key = me === "p1" ? "player2" : "player1";
    const opp = first[key];
    opp.hand = ["known", "a", "b"];
    opp.revealed_hand_ids = ["known"];
    opp.deck = ["c", "d", "e"];
    const before = structuredClone(first);
    const second = spreadDeal(first, me, 1)[key];
    const third = spreadDeal(first, me, 2)[key];
    assert.deepEqual(second.hand, ["known", "c", "d"]);
    assert.deepEqual(third.hand, ["known", "e", "a"]);
    assert.deepEqual(third.deck, ["b", "c", "d"]);
    assert.deepEqual(first, before);
  }
});

test("weighted replies match enumeration of two-card hands with a known counter", () => {
  const cards = [0.8, -0.5, 0.1, 0.9, -0.2];
  for (const known of [1, 0, -1]) {
    const scores = cards.flatMap((a, i) =>
      cards.slice(i + 1).map((b) => Math.min(a, b, known))
    );
    const mean = scores.reduce((sum, value) => sum + value, 0) / scores.length;
    assert.ok(Math.abs(expectedReply(cards, 2, known) - mean) < 1e-10);
  }
});

test("fast hidden layers preserve v8 scores across both perspectives", () => {
  const model = "content/ai/value-v8.json";
  const base = ValueNet.load(model);
  const fast = ValueNet.load(model, true);
  const encoder = new StateEncoder(
    JSON.parse(require("fs").readFileSync("content/ai/vocab.json", "utf8"))
  );
  const state = ending();
  for (const me of ["p1", "p2", "p1"]) {
    const encoded = encoder.encode(state, me);
    assert.equal(fast.evaluate(encoded), base.evaluate(encoded));
  }
});

test("successive elimination compares all remaining moves on each new deal", async () => {
  const state = ending();
  for (let i = 3; i < 6; i++) {
    state.board[Math.floor(i / 4)][i % 4].card = null;
  }
  state.player2.deck = ["tile3", "tile5"];
  state.turn_number = 11;
  const before = structuredClone(state);
  class CountingAgent extends MisledAgent {
    calls = 0;
    protected override async search() {
      this.calls++;
      return 0;
    }
  }
  const agent = new CountingAgent(
    "race",
    {} as ValueNet,
    {} as StateEncoder,
    5000,
    1,
    { race: true }
  );
  const move = await simulationContext.withSimulation(
    () => agent.chooseMove(state, "p1"),
    42
  );
  assert.ok(move);
  assert.equal(agent.calls, 8 + 4 + 3 + 2 + 2);
  assert.deepEqual(state, before);
});

const testRatings = {
  version: 1,
  values: { weak: 0.5, strong: -0.5, reply: 0.1 },
  fallback: { intercept: 0, perStat: 0, perMinSide: 0 },
};

test("rated mulligan keeps a valuable low-power card regardless of draw order", () => {
  const state = ending();
  state.player1.deck = ["a", "b"];
  assert.deepEqual(ratedMulligan(state, "p1", testRatings), ["strong"]);
  state.player1.deck.reverse();
  assert.deepEqual(ratedMulligan(state, "p1", testRatings), ["strong"]);
  state.player1.deck = [];
  assert.deepEqual(ratedMulligan(state, "p1", testRatings), []);
});

test("mulligan estimates preserve revealed cards and ignore the hidden deal", async () => {
  const state = ending();
  state.player2.revealed_hand_ids = ["reply"];
  state.player2.hand.push("a", "b");
  state.player2.deck = ["c", "d", "e", "f", "g", "h"];
  const deal = () =>
    simulationContext.withSimulation(
      async () => sampleWorld(state, "p1", true, testRatings),
      27
    );
  const before = structuredClone(state);
  const first = await deal();
  assert.deepEqual(state, before);
  assert.ok(first.player2.hand.includes("reply"));
  assert.deepEqual(
    [...first.player2.hand, ...first.player2.deck].sort(),
    [...state.player2.hand, ...state.player2.deck].sort()
  );
  state.player2.hand[1] = "c";
  state.player2.deck[0] = "a";
  state.player2.deck.reverse();
  assert.deepEqual(await deal(), first);
});

test("margin evaluation uses the auxiliary weights and leaves the default head intact", () => {
  const fs = require("fs");
  const file = JSON.parse(fs.readFileSync("content/ai/value-v8.json", "utf8"));
  const encoder = new StateEncoder(
    JSON.parse(fs.readFileSync("content/ai/vocab.json", "utf8"))
  );
  const input = encoder.encode(ending(), "p1");
  const baseline = new ValueNet(file).evaluate(input);
  file.weights["margin.weight"][0].fill(0);
  file.weights["margin.bias"][0] = 0.25;
  assert.equal(new ValueNet(file, true, true).evaluate(input), Math.tanh(1));
  assert.equal(new ValueNet(file, true).evaluate(input), baseline);
});

test("reflection swaps columns and both sets of directional powers without mutation", () => {
  const encoder = new StateEncoder(
    JSON.parse(require("fs").readFileSync("content/ai/vocab.json", "utf8"))
  );
  const e = encoder.encode(ending(), "p1");
  e.tiles.splice(3, 8, 1, 2, 3, 4, 5, 6, 7, 8);
  e.hand.splice(1, 8, 11, 12, 13, 14, 15, 16, 17, 18);
  e.tileCharacter[0] = 7;
  e.tileAbility[0] = 11;
  const copy = structuredClone(e);
  const mirrored = reflectEncoded(e);
  assert.deepEqual(mirrored.tiles.slice(69, 77), [1, 4, 3, 2, 5, 8, 7, 6]);
  assert.deepEqual(mirrored.hand.slice(1, 9), [11, 14, 13, 12, 15, 18, 17, 16]);
  assert.equal(mirrored.tileAbility[3], 11);
  assert.equal(mirrored.tileCharacter[3], 7);
  assert.deepEqual(reflectEncoded(mirrored), copy);
  assert.deepEqual(e, copy);
});
