exports.up = pgm => pgm.sql(`
  ALTER TABLE iap_purchases ADD COLUMN granted_back_id uuid REFERENCES card_backs(back_id),
    ADD COLUMN revoked_back boolean NOT NULL DEFAULT false;
  UPDATE iap_purchases p SET granted_back_id=b.back_id FROM iap_products i
    JOIN card_backs b ON b.code_key=i.grant_card_back_code
    WHERE p.product_id=i.product_id AND p.credited AND p.product_kind='starter_pack';
  ALTER TABLE iap_blessing_mail_days ADD COLUMN claimed boolean NOT NULL DEFAULT false,
    ADD COLUMN revoked boolean NOT NULL DEFAULT false;
  UPDATE iap_blessing_mail_days d SET claimed=true FROM mail m WHERE m.id=d.mail_id AND m.is_claimed;
  CREATE INDEX iap_mail_lookup ON iap_blessing_mail_days(mail_id);
  CREATE INDEX iap_refund_review ON users(iap_refund_strikes) WHERE iap_refund_strikes >= 2;
`);
exports.down = pgm => pgm.sql(`
  ALTER TABLE iap_blessing_mail_days DROP COLUMN claimed, DROP COLUMN revoked;
  DROP INDEX iap_mail_lookup;
  DROP INDEX iap_refund_review;
  ALTER TABLE iap_purchases DROP COLUMN granted_back_id, DROP COLUMN revoked_back;
`);
