// Legacy seasons keep their existing availability. Future inserts fail closed.
exports.up = (pgm) => {
  pgm.sql(`
    ALTER TABLE decks ADD COLUMN saga_only boolean NOT NULL DEFAULT false;
    ALTER TABLE saga_seasons
      ADD COLUMN published boolean NOT NULL DEFAULT false,
      ADD COLUMN min_app_version text,
      ADD COLUMN revision text;
    UPDATE saga_seasons SET published = true
      WHERE season_id NOT IN ('te_parata_s1','namazu_s1');
    -- Previously seeded developer databases can preview their old rows without
    -- reseeding or deleting active test runs. Never publish these legacy rows.
    UPDATE saga_seasons SET revision='legacy-' || season_id, rotation_order=NULL,
      min_app_version='1.0.32' WHERE season_id IN ('te_parata_s1','namazu_s1');
    UPDATE decks SET saga_only=true WHERE user_id='00000000-0000-0000-0000-000000000000'
      AND (name LIKE 'Saga S2:%' OR name LIKE 'Saga S3:%');
    CREATE TABLE saga_previews (
      user_id uuid PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
      season_id varchar(64) NOT NULL REFERENCES saga_seasons(season_id) ON DELETE CASCADE,
      period_start timestamptz NOT NULL,
      revision text NOT NULL,
      session_id uuid NOT NULL,
      state jsonb NOT NULL
    );
    INSERT INTO feature_flags(key,description,enabled_globally)
    VALUES ('saga-preview','Private weekly saga sandbox. Requires individual assignment.',false)
    ON CONFLICT(key) DO NOTHING;
  `);
};
exports.down = (pgm) => {
  pgm.dropColumn("decks", "saga_only");
  pgm.dropTable("saga_previews");
  pgm.dropColumns("saga_seasons", ["published", "min_app_version", "revision"]);
};
