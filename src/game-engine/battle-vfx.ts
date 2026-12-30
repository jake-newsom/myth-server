import type {
  AbilityMethod,
  BaseGameEvent,
  CardMovedEvent,
  BoardFaultsChangedEvent,
  TriggerContext,
} from "../types/game-engine.types";
import { EVENT_TYPES } from "../types/game-engine.types";
import type { BoardPosition, GameState } from "../types/game.types";
import type { InGameCard } from "../types/card.types";
import { pacePowerEvents } from "./game-events";
import { simulationContext } from "./simulation.context";

type BoardRef = { zone: "board"; instanceId: string; cell: BoardPosition };
type Source = BoardRef | { zone: "hand"; instanceId: string };
type Contact = {
  eventId: string;
  hitIndex: number;
  // Fault geometry already lives on the referenced BOARD_FAULTS_CHANGED event.
  target: BoardRef | { zone: "faults" };
  originalTarget?: BoardRef;
  from?: BoardPosition;
  to?: BoardPosition;
};
type Cast = {
  abilityId: string;
  source: Source;
  triggerOrigin?: BoardRef;
  requestedCell?: BoardPosition;
};
export type BattleVfxV1 = {
  casts: Array<Cast & { castId: string; contacts: Contact[] }>;
};

// No serializable metadata on rules events, saved choices or replay records.
// Object identity isolates concurrent matches, including overlapping event IDs.
const attribution = new WeakMap<BaseGameEvent, Cast>();
const batches = new WeakMap<
  BaseGameEvent[],
  Array<{ cast: Cast; contact: Contact }>
>();
const enabled = () => process.env.BATTLE_VFX_V1 === "true";
// Only register reviewed outcome kinds. A push can consume a curse, but
// the resulting power tick belongs to the tile, not the pushing card.
const pilot = new Map<string, string>([
  ["kanaloa_tide_ward", EVENT_TYPES.CARD_POWER_CHANGED],
  ["thor_push", EVENT_TYPES.CARD_POWER_CHANGED],
  ["gashadokuro_bone_chill", EVENT_TYPES.CARD_POWER_CHANGED],
  ["laamaomao_gale_aura", EVENT_TYPES.CARD_MOVED],
  ["namazu_earthshaker", EVENT_TYPES.BOARD_FAULTS_CHANGED],
]);

function boardRef(state: GameState, card?: InGameCard): BoardRef | undefined {
  const id = card?.user_card_instance_id;
  if (!id) return;
  for (const [y, row] of state.board.entries()) {
    const x = row.findIndex((cell) => cell.card?.user_card_instance_id === id);
    if (x >= 0) return { zone: "board", instanceId: id, cell: { x, y } };
  }
}

export function invokeAbility(
  handler: AbilityMethod,
  context: TriggerContext,
  abilityId: string | null
) {
  if (
    !enabled() ||
    !abilityId ||
    !pilot.has(abilityId) ||
    simulationContext.isInSimulation()
  )
    return handler(context);

  const { state, triggerCard, originalTriggerCard } = context;
  const instanceId = triggerCard.user_card_instance_id;
  const source: Source | undefined =
    boardRef(state, triggerCard) ??
    (state.player1.hand.includes(instanceId) ||
    state.player2.hand.includes(instanceId)
      ? { zone: "hand", instanceId }
      : undefined);
  const triggerOrigin = boardRef(state, originalTriggerCard);
  const requestedCell =
    abilityId === "namazu_earthshaker"
      ? cell(context.targetPosition)
      : undefined;
  const events = handler(context);
  if (!source) return events;
  const cast = { abilityId, source, triggerOrigin, requestedCell };
  for (const event of events) {
    if (event.type === pilot.get(abilityId) && !attribution.has(event))
      attribution.set(event, cast);
  }
  return events;
}

// Only adjacency combat. Special flips may represent an unrelated ability.
export function recordClash(
  event: BaseGameEvent,
  state: GameState,
  attacker: InGameCard,
  protector?: InGameCard
) {
  if (!enabled() || simulationContext.isInSimulation()) return;
  const origin = boardRef(state, attacker);
  const source = protector ? boardRef(state, protector) : origin;
  if (!source || !origin) return;
  attribution.set(event, {
    abilityId: protector ? "combat.protect" : "combat.clash",
    source,
    triggerOrigin: origin,
  });
}

function cell(p?: BoardPosition) {
  if (
    p &&
    Number.isInteger(p.x) &&
    Number.isInteger(p.y) &&
    p.x >= 0 &&
    p.y >= 0
  )
    return { x: p.x, y: p.y };
}

export function prepareBattleResponse(events: BaseGameEvent[]) {
  if (!enabled() || !events?.length) return pacePowerEvents(events);
  const merged = new Map<BaseGameEvent, BaseGameEvent>();
  const paced = pacePowerEvents(events, (removed, kept) =>
    merged.set(removed, kept)
  );
  const contacts: Array<{ cast: Cast; contact: Contact }> = [];
  const indexes = new Map<Cast, number>();
  const invalid = new Set<Cast>();
  for (const event of events) {
    const cast = attribution.get(event);
    if (!cast) continue;
    if (event.type === EVENT_TYPES.BOARD_FAULTS_CHANGED) {
      if ((event as BoardFaultsChangedEvent).opened?.length)
        contacts.push({
          cast,
          contact: {
            eventId: event.eventId,
            hitIndex: 0,
            target: { zone: "faults" },
          },
        });
      continue;
    }
    const { cardId, fromPosition, toPosition } = event as CardMovedEvent;
    const moving = event.type === EVENT_TYPES.CARD_MOVED;
    const position = cell(moving ? toPosition : event.position);
    const from = moving ? cell(fromPosition) : undefined;
    if (!position || !cardId || (moving && !from)) {
      invalid.add(cast);
      continue;
    }
    // These reviewed paths select the actual recipient directly. Do not
    // infer an original selection for arbitrary power and reaction events.
    const originalTarget: BoardRef | undefined =
      moving ||
      event.type === EVENT_TYPES.CARD_FLIPPED ||
      event.type === EVENT_TYPES.CARD_DEFENDED
        ? { zone: "board", instanceId: cardId, cell: from ?? position }
        : undefined;
    const hitIndex = indexes.get(cast) ?? 0;
    indexes.set(cast, hitIndex + 1);
    contacts.push({
      cast,
      contact: {
        eventId: (merged.get(event) ?? event).eventId,
        hitIndex,
        originalTarget,
        target: { zone: "board", instanceId: cardId, cell: position },
        ...(from ? { from, to: position } : {}),
      },
    });
  }
  if (contacts.length)
    batches.set(
      paced,
      contacts.filter((row) => !invalid.has(row.cast))
    );
  return paced;
}

export function battleExtras(
  events: BaseGameEvent[] | undefined,
  state: GameState,
  viewerId: string,
  optedIn: boolean
): { vfxV1?: BattleVfxV1 } {
  if (!enabled() || !optedIn || !viewerId || !events) return {};
  const rows = batches.get(events);
  if (!rows) return {};
  const viewer = [state.player1, state.player2].find(
    (p) => p?.user_id === viewerId
  );
  if (!viewer) return {};
  const allowed = process.env.BATTLE_VFX_VIEWERS?.split(",").map((id) =>
    id.trim()
  );
  if (!allowed?.includes(viewerId) && !allowed?.includes("*")) return {};

  const visible = (ref: BoardRef) =>
    state.board?.[ref.cell.y]?.[ref.cell.x]?.card?.user_card_instance_id ===
    ref.instanceId;
  const grouped = new Map<Cast, Contact[]>();
  for (const { cast, contact } of rows) {
    if (!grouped.has(cast)) grouped.set(cast, []);
    grouped.get(cast)!.push(contact);
  }
  const casts: BattleVfxV1["casts"] = [];
  for (const [cast, contacts] of grouped) {
    const source = cast.source;
    if (
      source.zone === "hand"
        ? !viewer.hand?.includes(source.instanceId)
        : !visible(source)
    )
      continue;
    if (cast.triggerOrigin && !visible(cast.triggerOrigin)) continue;
    if (!contacts.every((c) => c.target.zone === "faults" || visible(c.target)))
      continue;
    casts.push({ ...cast, castId: String(casts.length + 1), contacts });
  }
  return casts.length ? { vfxV1: { casts } } : {};
}
