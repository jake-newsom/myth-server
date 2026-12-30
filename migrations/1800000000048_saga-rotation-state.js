/* eslint-disable camelcase */

/**
 * Persisted weekly saga rotation pointer (single row, id = 1).
 *
 * When SAGA_ROTATION_ENABLED=true, the active saga is read from here and
 * advanced sequentially through saga_seasons (by rotation_order) once per
 * Monday 00:00 UTC instance period, so restarts never lose/reshuffle it.
 *
 * Additive only.
 */

exports.up = (pgm) => {
  pgm.createTable("saga_rotation_state", {
    id: { type: "smallint", primaryKey: true, default: 1, check: "id = 1" },
    season_id: {
      type: "varchar(64)",
      notNull: false,
      references: "saga_seasons(season_id)",
      onDelete: "SET NULL",
    },
    period_start: { type: "timestamptz", notNull: true },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });
};

exports.down = (pgm) => {
  pgm.dropTable("saga_rotation_state");
};
