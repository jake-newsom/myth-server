# Battle VFX v1 server pilot

Off by default. To exercise locally set BATTLE_VFX_V1=true and BATTLE_VFX_VIEWERS to a comma-separated list of test user IDs. Restart the server with that environment. An empty list allows nobody. A wildcard allows all opted-in participants.

For HTTP action and AI turn requests add the query parameter `vfxVersion=1`. For the game socket include the boolean `vfxV1: true` in handshake auth on each connection. Each response still contains the existing events array. An eligible response may also include the optional sibling field below.

```json
{
  "vfxV1": {
    "casts": [{
      "castId": "1",
      "abilityId": "thor_push",
      "source": {"zone":"board","instanceId":"thor","cell":{"x":1,"y":1}},
      "contacts": [{
        "eventId":"surviving-power-event",
        "hitIndex":0,
        "target":{"zone":"board","instanceId":"victim","cell":{"x":2,"y":1}}
      }]
    }]
  }
}
```

Cast IDs are scoped to one packet. Use array order and zero-based hitIndex. Several contacts can reference one merged outcome. Apply gameplay and sound exactly once from events. Keep legacy playback whenever the extension, a mapping or an anchor is unavailable. The server adds no new wait time.

The pilot covers Thor, Bone Chill, Tide Ward, Gale Aura movement, Earthshaker and adjacency clashes. Combat uses combat.clash or combat.protect as presentation keys. For protection the source is the protector and triggerOrigin is the attacker. For pushes originalTarget is the mover at from and target is the same instance at to. Earthshaker requestedCell is optional and the faults target uses the referenced event's opened edges. A hand source is visible only to the seat holding that instance. Missing or stale card anchors suppress the group. Object-local attribution intentionally expires across serialization, including saved choices and old replay records.

Run `npm run test:abilities` and `npx tsc --noEmit` before staging. Test mixed clients, reconnect, private choices, timeouts and HTTP turns in staging before expanding the allowlist. To roll back set BATTLE_VFX_V1=false and restart all instances using the normal rolling deployment procedure. Existing clients need no update. This is an environment switch, not a live remote toggle.
