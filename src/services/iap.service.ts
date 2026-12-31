import MailModel from '../models/mail.model';
import db from '../config/db.config';
import { IapModel } from '../models/iap.model';
import { captureServerExceptionOnce } from "../utils/telemetry";
import { iapConfig } from '../config/iap.config';
import { isUuid } from '../types/iap.types';
import FeatureFlagService from './featureFlag.service';
import { SHOP_CONFIG } from '../config/constants';
import { cacheInvalidation } from './cache.invalidation.service';

const PURCHASE = 'NON_RENEWING_PURCHASE';
const REFUND = 'CANCELLATION';
const REVERSED = 'REFUND_REVERSED';

export const IapService = {
  async catalog(userId: string) {
    if (!iapConfig().enabled || !await FeatureFlagService.isEnabled(userId, SHOP_CONFIG.IAP_FLAG)) return [];
    return IapModel.catalog(userId);
  },
  // Receipt persistence commits before processing, so errors can be retried by RC or an operator.
  async process(eventId: string): Promise<string> {
    const c = await db.getClient();
    let changedUser: string | undefined;
    try {
      await c.query('BEGIN');
      const { rows: [initial] } = await c.query('SELECT * FROM iap_events WHERE event_id=$1', [eventId]);
      if (!initial) throw new Error('Event not found');
      const key = [initial.app_id, initial.environment, initial.store, initial.transaction_id || eventId].join(':');
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
      const { rows: [e] } = await c.query('SELECT * FROM iap_events WHERE event_id=$1', [eventId]);
      const finish = async (state: string, issue: string | null = null) => {
        await c.query('UPDATE iap_events SET state=$2,issue=$3,processed_at=now() WHERE event_id=$1', [eventId,state,issue]);
        await c.query('COMMIT');
        return state;
      };
      if (e.state === 'processed' || e.state === 'ignored') return await finish(e.state);
      if (e.type === 'TEST' || e.type === 'TRANSFER') return await finish('ignored'); // Currency belongs to original grant recipient.
      if (![PURCHASE, REFUND, REVERSED].includes(e.type)) return await finish('review', 'unsupported_event');
      const cfg = iapConfig();
      if (!cfg.appIds.includes(e.app_id) || e.environment !== cfg.environment || !['APP_STORE','PLAY_STORE'].includes(e.store)) {
        return await finish('review', 'unexpected_app_store_or_environment');
      }
      if (!e.transaction_id || !e.product_id || !Number.isSafeInteger(Number(e.event_timestamp_ms)) || Number(e.event_timestamp_ms) <= 0) {
        return await finish('review', 'invalid_money_event');
      }
      const args = [e.app_id,e.environment,e.store,e.transaction_id];
      let { rows: [p] } = await c.query(`SELECT * FROM iap_purchases WHERE app_id=$1 AND environment=$2 AND store=$3 AND store_transaction_id=$4`, args);
      if (!p) {
        // Use original purchase event for identity and product. A refund can arrive first.
        const { rows: [purchase] } = await c.query(`SELECT * FROM iap_events WHERE app_id=$1 AND environment=$2 AND store=$3 AND transaction_id=$4
          AND type='NON_RENEWING_PURCHASE' ORDER BY received_at LIMIT 1`, args);
        if (!purchase) return await finish('review', 'awaiting_purchase');
        if (!isUuid(purchase.app_user_id)) return await finish('review', 'unknown_identity');
        const { rows: [user] } = await c.query('SELECT user_id FROM users WHERE user_id=$1 FOR NO KEY UPDATE', [purchase.app_user_id]);
        if (!user) return await finish('review', 'unknown_user');
        // Inactive products still fulfill purchases already paid for.
        const { rows: [product] } = await c.query('SELECT * FROM iap_products WHERE product_id=$1', [purchase.product_id]);
        if (!product) return await finish('review', 'unknown_product');
        const price = purchase.raw_event?.price;
        const result = await c.query(`INSERT INTO iap_purchases(user_id,product_id,app_id,environment,store,store_transaction_id,
          granted_gems,granted_card_fragments,granted_packs,granted_embers,product_kind,price_usd) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
          [user.user_id,product.product_id,...args,product.grant_gems,product.grant_card_fragments,
            product.grant_packs,product.grant_embers,product.product_kind,
            typeof price === 'number' && Number.isFinite(price) && price >= 0 && price < 100000000 ? price : null]);
        p = result.rows[0];
      }
      if (p.product_id !== e.product_id) return await finish('review', 'transaction_product_mismatch');
      if (!p.user_id) {
        await c.query("UPDATE iap_events SET app_user_id=NULL,raw_event=jsonb_build_object('redacted',true) WHERE event_id=$1", [eventId]);
        return await finish('review', 'deleted_account');
      }
      const { rows: [user] } = await c.query('SELECT * FROM users WHERE user_id=$1 FOR NO KEY UPDATE', [p.user_id]);
      if (!user) return await finish('review', 'deleted_account');
      // Ordering uses provider timestamps, never delivery order. Cancellation wins ties conservatively.
      const { rows: [refund] } = await c.query(`SELECT * FROM iap_events WHERE app_id=$1 AND environment=$2 AND store=$3 AND transaction_id=$4
        AND product_id=$5 AND type IN ('CANCELLATION','REFUND_REVERSED') AND event_timestamp_ms > 0
        ORDER BY event_timestamp_ms DESC, (type='CANCELLATION') DESC LIMIT 1`, [...args,p.product_id]);
      const refunded = refund?.type === REFUND;
      let gems = 0, fragments = 0, packs = 0, embers = 0, kind = '';
      if (refunded && p.status !== 'refunded') {
        if (p.credited) {
          let dueGems = p.granted_gems, dueEmbers = p.granted_embers;
          if (p.product_kind === 'blessing_30_day') {
            const { rows: [blessing] } = await c.query(`UPDATE iap_blessings SET status='refunded'
              WHERE purchase_id=$1 RETURNING *`, [p.id]);
            // Claim history survives deletion of read mail. Earned gameplay XP stays.
            const { rows: [days] } = await c.query(`SELECT count(*)::int AS claimed
              FROM iap_blessing_mail_days WHERE blessing_id=$1 AND claimed`, [blessing.id]);
            dueGems += days.claimed * blessing.daily_gems;
            dueEmbers += days.claimed * blessing.daily_embers;
            await c.query(`WITH revoked AS (
              UPDATE iap_blessing_mail_days SET revoked=true
              WHERE blessing_id=$1 AND NOT claimed AND mail_id IS NOT NULL RETURNING mail_id
            ) DELETE FROM mail USING revoked WHERE mail.id=revoked.mail_id AND NOT mail.is_claimed`, [blessing.id]);
          }
          let revokedBack = false;
          if (p.granted_back_id) {
            const ids = [p.user_id, p.granted_back_id];
            revokedBack = !!(await c.query('DELETE FROM user_owned_card_backs WHERE user_id=$1 AND back_id=$2', ids)).rowCount;
            await c.query('UPDATE decks SET equipped_card_back_id=NULL,last_updated=now() WHERE user_id=$1 AND equipped_card_back_id=$2', ids);
          }
          gems = -Math.min(user.gems, dueGems);
          fragments = -Math.min(user.card_fragments, p.granted_card_fragments);
          packs = -Math.min(user.pack_count, p.granted_packs);
          embers = -Math.min(user.embers, dueEmbers);
          const spent = -gems < dueGems || -fragments < p.granted_card_fragments || -packs < p.granted_packs || -embers < dueEmbers;
          if (spent) {
            await c.query(`UPDATE users SET iap_refund_strikes=iap_refund_strikes+1,
              iap_blocked_at=COALESCE(iap_blocked_at,now()) WHERE user_id=$1`, [p.user_id]);
          }
          await c.query(`UPDATE iap_purchases SET deducted_gems=$2,deducted_fragments=$3,
            refund_strike=$4,revoked_back=$5 WHERE id=$1`, [p.id,-gems,-fragments,spent,revokedBack]);
          kind = 'refund';
        }
        await c.query("UPDATE iap_purchases SET status='refunded',refunded_at=now() WHERE id=$1", [p.id]);
      } else if (!refunded && p.status === 'refunded' && p.credited) {
        // Restore only what was actually deducted, and undo only this purchase's strike.
        if (p.product_kind === 'blessing_30_day') {
          await c.query("UPDATE iap_blessings SET status='expired' WHERE user_id=$1 AND status='active' AND expires_at<=now()", [p.user_id]);
          const conflict = await c.query(`SELECT 1 FROM iap_blessings old JOIN iap_blessings current_b ON old.user_id=current_b.user_id
            WHERE old.purchase_id=$1 AND old.expires_at>$2 AND current_b.status='active'`, [p.id,p.refunded_at]);
          if (conflict.rowCount) return await finish('review','overlapping_blessing_reversal');
          const { rows: [blessing] } = await c.query(`UPDATE iap_blessings SET
            status=CASE WHEN expires_at>$2 THEN 'active' ELSE 'expired' END,
            expires_at=expires_at+(now()-$2::timestamptz)
            WHERE purchase_id=$1 RETURNING *`, [p.id,p.refunded_at]);
          const days = await c.query('SELECT reward_date::text FROM iap_blessing_mail_days WHERE blessing_id=$1 AND revoked', [blessing.id]);
          for (const day of days.rows) {
            const mail = await MailModel.create({ user_id:p.user_id, mail_type:'reward', subject:'Your daily blessing',
              content:'Your blessing rewards have been restored.', has_rewards:true,
              reward_gems:blessing.daily_gems, reward_embers:blessing.daily_embers }, c);
            await c.query(`UPDATE iap_blessing_mail_days SET revoked=false,mail_id=$3
              WHERE blessing_id=$1 AND reward_date=$2`, [blessing.id,day.reward_date,mail.id]);
          }
        }
        const { rows: [last] } = await c.query(`SELECT packs,embers FROM iap_movements
          WHERE purchase_id=$1 AND kind='refund' ORDER BY id DESC LIMIT 1`, [p.id]);
        packs = -last.packs;
        embers = -last.embers;
        gems = p.deducted_gems; fragments = p.deducted_fragments; kind = 'refund_reversed';
        if (p.revoked_back && p.granted_back_id) {
          await c.query('INSERT INTO user_owned_card_backs(user_id,back_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [p.user_id,p.granted_back_id]);
        }
        if (p.refund_strike) {
          await c.query(`UPDATE users SET iap_refund_strikes=GREATEST(iap_refund_strikes-1,0),
            iap_blocked_at=CASE WHEN iap_refund_strikes <= 1 THEN NULL ELSE iap_blocked_at END,
            banned_at=CASE WHEN iap_refund_strikes <= 2 AND banned_at=iap_auto_banned_at AND banned_reason='IAP_REFUND_ABUSE' THEN NULL ELSE banned_at END,
            banned_reason=CASE WHEN iap_refund_strikes <= 2 AND banned_at=iap_auto_banned_at AND banned_reason='IAP_REFUND_ABUSE' THEN NULL ELSE banned_reason END,
            iap_auto_banned_at=CASE WHEN iap_refund_strikes <= 2 THEN NULL ELSE iap_auto_banned_at END WHERE user_id=$1`, [p.user_id]);
        }
        await c.query("UPDATE iap_purchases SET status='granted',refunded_at=NULL,deducted_gems=0,deducted_fragments=0,revoked_back=false,refund_strike=false WHERE id=$1", [p.id]);
      } else if (!refunded && !p.credited) {
        if (user.banned_at) {
          await c.query("UPDATE iap_purchases SET status='pending_banned_review' WHERE id=$1", [p.id]);
          return await finish('review', 'banned_account');
        }
        if (p.product_kind === 'starter_pack') {
          const owned = await c.query('SELECT 1 FROM iap_product_ownership WHERE user_id=$1 AND product_id=$2', [p.user_id,p.product_id]);
          if (owned.rowCount) return await finish('review', 'already_owned');
          await c.query('INSERT INTO iap_product_ownership(user_id,product_id,purchase_id) VALUES($1,$2,$3)', [p.user_id,p.product_id,p.id]);
          const back = await c.query(`INSERT INTO user_owned_card_backs(user_id,back_id)
            SELECT $1, back_id FROM card_backs WHERE code_key=(SELECT grant_card_back_code FROM iap_products WHERE product_id=$2)
            ON CONFLICT DO NOTHING RETURNING back_id`, [p.user_id,p.product_id]);
          if (back.rowCount) await c.query('UPDATE iap_purchases SET granted_back_id=$2 WHERE id=$1',[p.id,back.rows[0].back_id]);
        }
        if (p.product_kind === 'blessing_30_day') {
          await c.query("UPDATE iap_blessings SET status='expired' WHERE user_id=$1 AND status='active' AND expires_at<=now()", [p.user_id]);
          const active = await c.query("SELECT 1 FROM iap_blessings WHERE user_id=$1 AND status='active' AND expires_at > now()", [p.user_id]);
          if (active.rowCount) return await finish('review', 'already_active');
          const product = (await c.query('SELECT * FROM iap_products WHERE product_id=$1', [p.product_id])).rows[0];
          await c.query(`INSERT INTO iap_blessings(user_id,purchase_id,starts_at,expires_at,daily_gems,daily_embers,gameplay_xp_multiplier)
            VALUES($1,$2,now(),now()+make_interval(days => $3),$4,$5,$6)`, [p.user_id,p.id,product.blessing_duration_days || 30,product.blessing_daily_gems,product.blessing_daily_embers,product.blessing_gameplay_xp_multiplier || 1.2]);
        }
        gems = p.granted_gems; fragments = p.granted_card_fragments; packs = p.granted_packs || 0; embers = p.granted_embers || 0; kind = 'grant';
        await c.query("UPDATE iap_purchases SET status='granted',credited=true,refunded_at=NULL WHERE id=$1", [p.id]);
      }
      if (kind) {
        await c.query('UPDATE users SET gems=gems+$2,card_fragments=card_fragments+$3,pack_count=pack_count+$4,embers=embers+$5 WHERE user_id=$1', [p.user_id,gems,fragments,packs,embers]);
        await c.query('INSERT INTO iap_movements(purchase_id,event_id,kind,gems,card_fragments,packs,embers) VALUES($1,$2,$3,$4,$5,$6,$7)', [p.id,eventId,kind,gems,fragments,packs,embers]);
        changedUser = p.user_id;
      }
      if (refund) await c.query('UPDATE iap_purchases SET last_refund_ms=$2,last_refund_type=$3 WHERE id=$1', [p.id,refund.event_timestamp_ms,refund.type]);
      // Previously out-of-order events are now accounted for by the projection.
      await c.query(`UPDATE iap_events SET state='processed',issue=NULL,processed_at=now()
        WHERE app_id=$1 AND environment=$2 AND store=$3 AND transaction_id=$4 AND product_id=$5
        AND issue IN ('awaiting_purchase','banned_account','unknown_user','unknown_product')`, [...args,p.product_id]);
      return await finish('processed');
    } catch (error) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      c.release();
      if (changedUser) await cacheInvalidation.invalidateUserProfile(changedUser).catch(() => undefined);
    }
  },
};

let retryTimer: NodeJS.Timeout | undefined;
let retryRunning = false;
export function startIapRetries() {
  if (retryTimer || !iapConfig().enabled) return;
  retryTimer = setInterval(async () => {
    if (retryRunning) return;
    retryRunning = true;
    try {
      const { rows } = await db.query(`SELECT event_id FROM iap_events WHERE
        (state='received' OR state='review' AND issue IN ('unknown_user','unknown_product','awaiting_purchase'))
        AND received_at > now() - interval '7 days' ORDER BY processed_at NULLS FIRST,received_at LIMIT 50`);
      for (const e of rows) {
        try { await IapService.process(e.event_id); }
        catch (error) {
          console.error('IAP retry failed', {eventId:e.event_id});
          // A purchase we can't verify: report once per event, not per retry.
          captureServerExceptionOnce(`iap_retry:${e.event_id}`, error, { handler_type: 'job', job: 'iap_retry', iap_event_id: e.event_id });
        }
      }
    } catch (error) {
      console.error('IAP retry queue unavailable');
      captureServerExceptionOnce('iap_retry_queue', error, { handler_type: 'job', job: 'iap_retry' });
    }
    finally { retryRunning=false; }
  }, 60000);
  retryTimer.unref();
}
export function stopIapRetries() { if (retryTimer) clearInterval(retryTimer); retryTimer=undefined; }
