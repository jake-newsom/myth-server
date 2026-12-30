import assert from "node:assert/strict";
import { describe, it } from "node:test";
import SagaSeasonModel, { getRotationWeekIndex } from "../sagaSeason.model";

describe("saga season rotation week index", () => {
  it("is constant within a Mon–Sun UTC week", () => {
    const monday = getRotationWeekIndex(new Date("2026-07-06T00:00:00.000Z"));
    const sunday = getRotationWeekIndex(new Date("2026-07-12T23:59:59.999Z"));
    assert.equal(monday, sunday);
  });

  it("increments exactly at Monday 00:00 UTC (the progress reset)", () => {
    const before = getRotationWeekIndex(new Date("2026-07-12T23:59:59.999Z"));
    const after = getRotationWeekIndex(new Date("2026-07-13T00:00:00.000Z"));
    assert.equal(after, before + 1);
  });

  it("alternates parity week to week", () => {
    const a = getRotationWeekIndex(new Date("2026-11-17T12:00:00.000Z"));
    const b = getRotationWeekIndex(new Date("2026-11-24T12:00:00.000Z"));
    assert.notEqual(a % 2, b % 2);
  });
});

import { getForcedSagaSeasonId, pickNextInRotation } from "../sagaSeason.model";
import type { SagaSeason } from "../../types/saga.types";

describe("saga availability outside rotation", () => {
  it("uses the date window even when an expired Ragnarök exists", async (t) => {
    const rotation = process.env.SAGA_ROTATION_ENABLED;
    const forced = process.env.SAGA_FORCE_SEASON_ID;
    t.after(() => {
      if (rotation === undefined) delete process.env.SAGA_ROTATION_ENABLED;
      else process.env.SAGA_ROTATION_ENABLED = rotation;
      if (forced === undefined) delete process.env.SAGA_FORCE_SEASON_ID;
      else process.env.SAGA_FORCE_SEASON_ID = forced;
    });
    process.env.SAGA_ROTATION_ENABLED = "false";
    delete process.env.SAGA_FORCE_SEASON_ID;
    const now = new Date("2026-12-01T00:00:00Z");
    const expired = { season_id: "ragnarok_s1", end_date: new Date("2026-11-01") } as SagaSeason;
    const current = { season_id: "other" } as SagaSeason;
    t.mock.method(SagaSeasonModel, "findById", async () => expired);
    const lookup = t.mock.method(SagaSeasonModel, "findLatestInRange", async () => null);
    assert.equal(await SagaSeasonModel.findActive(now), null);
    assert.equal(lookup.mock.calls[0].arguments[0], now);
    lookup.mock.mockImplementation(async () => current);
    assert.equal(await SagaSeasonModel.findActive(now), current);
    process.env.SAGA_FORCE_SEASON_ID = expired.season_id;
    assert.equal(await SagaSeasonModel.findActive(now), expired);
  });
});

describe("saga rotation sequencing", () => {
  const seasons = ["a", "b", "c"].map((id) => ({ season_id: id }) as SagaSeason);
  it("moves sequentially and wraps", () => {
    assert.equal(pickNextInRotation(seasons, "a", 1).season_id, "b");
    assert.equal(pickNextInRotation(seasons, "c", 1).season_id, "a");
    assert.equal(pickNextInRotation(seasons, "a", 2).season_id, "c");
  });
  it("starts at the first season when current is unknown", () => {
    assert.equal(pickNextInRotation(seasons, null, 1).season_id, "a");
    assert.equal(pickNextInRotation(seasons, "gone", 3).season_id, "a");
  });
});

describe("SAGA_FORCE_SEASON_ID override", () => {
  it("returns null when unset or blank and trimmed id when set", () => {
    const prev = process.env.SAGA_FORCE_SEASON_ID;
    try {
      delete process.env.SAGA_FORCE_SEASON_ID;
      assert.equal(getForcedSagaSeasonId(), null);

      process.env.SAGA_FORCE_SEASON_ID = "   ";
      assert.equal(getForcedSagaSeasonId(), null);

      process.env.SAGA_FORCE_SEASON_ID = "  ragnarok_s1  ";
      assert.equal(getForcedSagaSeasonId(), "ragnarok_s1");
    } finally {
      if (prev === undefined) delete process.env.SAGA_FORCE_SEASON_ID;
      else process.env.SAGA_FORCE_SEASON_ID = prev;
    }
  });
});
