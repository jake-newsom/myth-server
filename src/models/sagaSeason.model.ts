import db from "../config/db.config";
import { getInstancePeriodStart } from "../services/sagaInstancePeriod.service";
import {
  CreateSagaSeasonInput,
  SagaSeason,
  UpdateSagaSeasonInput,
} from "../types/saga.types";

const SEASON_COLUMNS = `
  season_id, season_name, start_date, end_date,
  seasonal_mechanic, legendary_anchors, enemy_decks, boss_configs, shop_items,
  rotation_order, theme, published, min_app_version, revision, created_at, updated_at
`;

function rowToSeason(row: Record<string, unknown>): SagaSeason {
  return row as unknown as SagaSeason;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** Monday 1970-01-05 00:00 UTC — anchor for counting instance periods. */
const ROTATION_EPOCH_MS = Date.UTC(1970, 0, 5);

/** Whole instance periods (Mon 00:00 UTC weeks) since the rotation epoch. */
export function getRotationWeekIndex(now: Date = new Date()): number {
  return Math.floor(
    (getInstancePeriodStart(now).getTime() - ROTATION_EPOCH_MS) / WEEK_MS
  );
}

/** Without weekly rotation, use the latest published season in its date window. */
export function isSagaRotationEnabled(): boolean {
  return process.env.SAGA_ROTATION_ENABLED === "true";
}

/** Optional env override to force a specific saga season_id regardless of rotation. */
export function getForcedSagaSeasonId(): string | null {
  const id = process.env.SAGA_FORCE_SEASON_ID?.trim();
  return id || null;
}

/**
 * Step `steps` positions forward from `currentId` through `rotating` (already
 * sorted by rotation_order). Unknown/missing current starts at the first entry.
 */
export function pickNextInRotation(
  rotating: SagaSeason[],
  currentId: string | null,
  steps: number
): SagaSeason {
  const idx = rotating.findIndex((s) => s.season_id === currentId);
  if (idx < 0) return rotating[0];
  return rotating[(idx + steps) % rotating.length];
}

/**
 * Read the persisted rotation pointer and advance it one season per elapsed
 * week. Row-locked so concurrent requests/instances advance it only once.
 */
async function advanceRotation(
  rotating: SagaSeason[],
  now: Date
): Promise<SagaSeason> {
  const periodStart = getInstancePeriodStart(now);
  const client = await db.getClient();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT season_id, period_start FROM saga_rotation_state WHERE id = 1 FOR UPDATE`
    );
    const state = rows[0] as
      | { season_id: string | null; period_start: Date }
      | undefined;

    let chosen: SagaSeason;
    if (!state) {
      chosen = rotating[0];
    } else {
      const weeks = Math.round(
        (periodStart.getTime() - new Date(state.period_start).getTime()) / WEEK_MS
      );
      const stillValid = rotating.some((s) => s.season_id === state.season_id);
      if (weeks <= 0 && stillValid) {
        await client.query("COMMIT");
        return rotating.find((s) => s.season_id === state.season_id)!;
      }
      chosen = pickNextInRotation(rotating, state.season_id, Math.max(weeks, 1));
    }

    await client.query(
      `INSERT INTO saga_rotation_state (id, season_id, period_start, updated_at)
       VALUES (1, $1, $2, now())
       ON CONFLICT (id) DO UPDATE
         SET season_id = EXCLUDED.season_id,
             period_start = GREATEST(saga_rotation_state.period_start, EXCLUDED.period_start),
             updated_at = now()`,
      [chosen.season_id, periodStart]
    );
    await client.query("COMMIT");
    return chosen;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

const SagaSeasonModel = {
  async findById(seasonId: string): Promise<SagaSeason | null> {
    const { rows } = await db.query(
      `SELECT ${SEASON_COLUMNS} FROM saga_seasons WHERE season_id = $1 AND published`,
      [seasonId]
    );
    return rows[0] ? rowToSeason(rows[0]) : null;
  },

  async findAll(limit = 50): Promise<SagaSeason[]> {
    const { rows } = await db.query(
      `SELECT ${SEASON_COLUMNS}
       FROM saga_seasons WHERE published
       ORDER BY start_date DESC
       LIMIT $1`,
      [limit]
    );
    return rows.map(rowToSeason);
  },

  /**
   * Seasons in their date range that take part in the weekly rotation,
   * in rotation order.
   */
  async findRotating(now: Date = new Date()): Promise<SagaSeason[]> {
    const { rows } = await db.query(
      `SELECT ${SEASON_COLUMNS}
       FROM saga_seasons
       WHERE published AND start_date <= $1 AND end_date > $1 AND rotation_order IS NOT NULL
       ORDER BY rotation_order ASC, season_id ASC`,
      [now]
    );
    return rows.map(rowToSeason);
  },

  /** Latest-start season in its date range (pre-rotation behavior). */
  async findLatestInRange(now: Date = new Date()): Promise<SagaSeason | null> {
    const { rows } = await db.query(
      `SELECT ${SEASON_COLUMNS}
       FROM saga_seasons
       WHERE published AND start_date <= $1 AND end_date > $1
       ORDER BY start_date DESC
       LIMIT 1`,
      [now]
    );
    return rows[0] ? rowToSeason(rows[0]) : null;
  },

  async findActive(now: Date = new Date()): Promise<SagaSeason | null> {
    const forcedId = getForcedSagaSeasonId();
    if (forcedId) {
      return this.findById(forcedId);
    }
    if (!isSagaRotationEnabled()) {
      return this.findLatestInRange(now);
    }
    const rotating = await this.findRotating(now);
    if (rotating.length === 0) return this.findLatestInRange(now);
    return advanceRotation(rotating, now);
  },

  /** The season that will be active once the current instance period ends. */
  async findNextActive(now: Date = new Date()): Promise<SagaSeason | null> {
    const forcedId = getForcedSagaSeasonId();
    if (forcedId) {
      return this.findById(forcedId);
    }
    const nextPeriod = new Date(
      getInstancePeriodStart(now).getTime() + WEEK_MS
    );
    if (!isSagaRotationEnabled()) return this.findActive(nextPeriod);
    const rotating = await this.findRotating(nextPeriod);
    if (rotating.length === 0) return this.findLatestInRange(nextPeriod);
    const current = await this.findActive(now);
    return pickNextInRotation(rotating, current?.season_id ?? null, 1);
  },

  async create(input: CreateSagaSeasonInput): Promise<SagaSeason> {
    const { rows } = await db.query(
      `INSERT INTO saga_seasons (
        season_id, season_name, start_date, end_date,
        seasonal_mechanic, legendary_anchors, enemy_decks, boss_configs, shop_items,
        rotation_order, theme
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING ${SEASON_COLUMNS}`,
      [
        input.season_id,
        input.season_name,
        input.start_date,
        input.end_date,
        JSON.stringify(input.seasonal_mechanic ?? {}),
        JSON.stringify(input.legendary_anchors ?? []),
        JSON.stringify(input.enemy_decks ?? {}),
        JSON.stringify(input.boss_configs ?? {}),
        JSON.stringify(input.shop_items ?? []),
        input.rotation_order ?? null,
        JSON.stringify(input.theme ?? {}),
      ]
    );
    return rowToSeason(rows[0]);
  },

  async update(
    seasonId: string,
    input: UpdateSagaSeasonInput
  ): Promise<SagaSeason | null> {
    const fields: string[] = [];
    const values: unknown[] = [];
    let paramIndex = 1;

    const assign = (column: string, value: unknown) => {
      fields.push(`${column} = $${paramIndex++}`);
      values.push(value);
    };

    if (input.season_name !== undefined) assign("season_name", input.season_name);
    if (input.start_date !== undefined) assign("start_date", input.start_date);
    if (input.end_date !== undefined) assign("end_date", input.end_date);
    if (input.seasonal_mechanic !== undefined) {
      assign("seasonal_mechanic", JSON.stringify(input.seasonal_mechanic));
    }
    if (input.legendary_anchors !== undefined) {
      assign("legendary_anchors", JSON.stringify(input.legendary_anchors));
    }
    if (input.enemy_decks !== undefined) {
      assign("enemy_decks", JSON.stringify(input.enemy_decks));
    }
    if (input.boss_configs !== undefined) {
      assign("boss_configs", JSON.stringify(input.boss_configs));
    }
    if (input.shop_items !== undefined) {
      assign("shop_items", JSON.stringify(input.shop_items));
    }

    if (input.rotation_order !== undefined) {
      assign("rotation_order", input.rotation_order);
    }
    if (input.theme !== undefined) assign("theme", JSON.stringify(input.theme));

    if (fields.length === 0) {
      return this.findById(seasonId);
    }

    fields.push("updated_at = NOW()");
    values.push(seasonId);

    const { rows } = await db.query(
      `UPDATE saga_seasons SET ${fields.join(", ")}
       WHERE season_id = $${paramIndex} AND revision IS NULL
       RETURNING ${SEASON_COLUMNS}`,
      values
    );
    return rows[0] ? rowToSeason(rows[0]) : null;
  },

  async delete(seasonId: string): Promise<boolean> {
    const { rowCount } = await db.query(
      `DELETE FROM saga_seasons WHERE season_id = $1 AND published`,
      [seasonId]
    );
    return (rowCount ?? 0) > 0;
  },
};

export default SagaSeasonModel;
