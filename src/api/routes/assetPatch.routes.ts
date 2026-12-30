import { Router, Request, Response } from "express";
import { getClientVersionFromHeader } from "../../utils/clientVersion";
import { meetsMinAppVersion } from "../../utils/catalogVersion";
import { compareSemver } from "../../utils/clientVersion";

const router = Router();

const R2_ASSET_ORIGIN =
  process.env.R2_ASSET_ORIGIN?.trim() || "https://assets.cardsofmyth.com";

interface PatchMetadata {
  required?: boolean;
  dependencies?: string[];
  fileCount?: number;
  uncompressedSize?: number;
}

export interface AssetPatch extends PatchMetadata {
  inventoryKey?: string;
  id: string;
  version: number;
  type: "audio" | "graphics" | "mixed";
  /**
   * R2 object key under the bucket (e.g. "patches/patch-1.zip"). Omit for a
   * delete-only patch that ships no ZIP.
   */
  r2Key?: string;
  checksum: string;
  size: number;
  /**
   * Canonical asset paths the client should remove when applying this patch.
   * A trailing slash marks a folder ("effects/video/"); a single * matches one
   * filename segment ("effects/video/*.mp4"); otherwise a single file. Entries
   * outside the allowed asset prefixes are ignored client-side.
   */
  delete?: string[];
  description: string;
  /** Minimum client app version required to receive this patch (null = all clients). */
  minAppVersion?: string | null;
  /** Maximum client app version that should receive this patch (null = all clients). */
  maxAppVersion?: string | null;
}

export interface AssetPatchManifestEntry extends PatchMetadata {
  inventoryUrl?: string;
  id: string;
  version: number;
  type: "audio" | "graphics" | "mixed";
  /** Absent for a delete-only patch. */
  url?: string;
  checksum: string;
  size: number;
  delete?: string[];
  description: string;
}

export interface AssetPatchManifest {
  version: number;
  patches: AssetPatchManifestEntry[];
}

// Update this array to add/update patch entries.
// Rules:
//   - Never change an existing patch's `id` once deployed.
//   - Increment `version` and update `r2Key`, `checksum`, and `size` when replacing a ZIP.
//   - `r2Key` is the object path in R2 (e.g. "patches/patch-1.zip").
//   - Generate `checksum` with:  sha256sum <file>.zip   (prefix with "sha256:")
//   - Generate `size` with:      wc -c < <file>.zip
//   - To retire assets, set `delete` to canonical paths (trailing slash = folder,
//     e.g. "effects/video/"; glob = one segment, e.g. "effects/video/*.mp4").
//     A delete-only patch may omit `r2Key`/`checksum`/`size`.
//     Bump `version` on an existing patch to make already-updated clients re-apply.
//   - Set `minAppVersion` (e.g. "1.0.12") to withhold a patch from older clients.
//     Omit or null = unrestricted. Clients below the minimum (or with no version)
//     do not receive the patch.
const PATCHES: AssetPatch[] = [
  // ── Baseline (patch-1) ────────────────────────────────────────────────────
  // Consolidated zip for new installs on 1.0.12+. Existing clients already
  // have id="patch-1" v1 applied and will skip it. Update r2Key/checksum/size
  // when consolidating; bump version only if existing clients need to re-sync.
  {
    id: "patch-1",
    version: 1,
    type: "mixed",
    r2Key: "patches/baseline-1.1.zip",
    checksum: "sha256:b971b08964c4b8b3feed578bf3ed48adf8ef5546dcac507a9a6b99af99c069c7",
    size: 101547232,
    fileCount: 1124,
    uncompressedSize: 102434498,
    description: "main game assets",
  },

  // ── Incremental patches (legacy clients < 1.0.12) ─────────────────────────
  {
    id: "gc-patch-1",
    version: 1,
    type: "graphics",
    r2Key: "patches/gold-cards-2.zip",
    checksum:
      "sha256:4bb8736ca3c652f766afa63c2b2a6e2b5ec2126a429073b49a688d6f2c82a935",
    size: 0,
    description: "initial gold cards patch",
    maxAppVersion: "1.0.11",
  },
  {
    id: "gc-patch-2",
    version: 1,
    type: "graphics",
    r2Key: "patches/gold-patch-3.zip",
    checksum:
      "sha256:c26ac8c3b2c1713fb6f88fc24c348156a714354723292746da9bfda337efb688",
    size: 0,
    description: "second gold cards patch",
    maxAppVersion: "1.0.11",
  },
  {
    id: "bp1.5.2",
    version: 6,
    type: "graphics",
    r2Key: "patches/bp1.5.2.zip",
    checksum:
      "sha256:298fd06cb6c1ec40fd1ad30129c40c19a7b7333d31ae9d8cdc7cdb2d9d4be051",
    size: 0,
    description: "border pack",
    maxAppVersion: "1.0.11",
  },
  {
    id: "audio-pack-2.2",
    version: 3,
    type: "audio",
    r2Key: "patches/audio-patch-3.zip",
    checksum:
      "sha256:69f1c322aaacbbeef59575b607ef1e8c47161e1ae26de1fa8bfc223be25e97e8",
    size: 0,
    description: "audio pack",
    maxAppVersion: "1.0.11",
  },
  {
    id: "cards-may-2026",
    version: 3,
    type: "graphics",
    r2Key: "patches/card-patch-may-2026.zip",
    checksum:
      "sha256:dd787aed2f6fe5b4cba4c0377896bcb3738d3b46b2d70972d416ac7ad04e0508",
    size: 1622205,
    fileCount: 19,
    uncompressedSize: 1618804,
    description: "cards update",
    maxAppVersion: "1.0.11",
  },
  {
    id: "ragnarok-saga-june-2026",
    version: 2,
    type: "graphics",
    r2Key: "patches/ragnarok-saga-1.1.zip",
    checksum:
      "sha256:cc4ed5b36cee8c46984752e5090b80af7e213e5eff45ed05cc2f3144d4ceb4e9",
    size: 882579,
    fileCount: 12,
    uncompressedSize: 880956,
    description: "graphics for ragnarok saga",
    maxAppVersion: "1.0.11",
  },
  {
    // Delete-only: remove legacy video VFX files; flipbook PNGs stay put.
    id: "vfx-video-cleanup",
    version: 2,
    type: "graphics",
    checksum: "",
    size: 0,
    delete: ["effects/video/*.mp4"],
    description: "remove legacy video VFX (.mp4 only)",
    minAppVersion: "1.0.12",
  },
  {
    id: "s1-complete-june-2026",
    version: 4,
    type: "graphics",
    r2Key: "patches/s1-wrapup-2.zip",
    checksum:
      "sha256:343f666f132de9e76aa280618a54eba6f51a6b614d078fedc5b3f2cf5586e55d",
    size: 15514914,
    description: "S1 rewards, vfx & sfx updates",
    maxAppVersion: "1.0.11",
  },
  {
    id: "holo-masks",
    version: 1,
    type: "graphics",
    r2Key: "patches/holo-masks.zip",
    checksum:
      "sha256:c979efb6a5b71a8738a4418f83395a8ed15834ad8cc9d78ba2b64c7de1dc13b6",
    size: 1_619_696,
    description: "holo masks",
    maxAppVersion: "1.0.15",
  },
  {
    id: "holo-masks-alpha",
    version: 3,
    type: "graphics",
    r2Key: "patches/holo-masks-alpha-1.2.zip",
    checksum:
      "sha256:e95a376b32a3dcd74bbe5dd7e7152c28be1c7a1446815f470e2abaf0b0787cf8",
    size: 2469674,
    fileCount: 263,
    uncompressedSize: 2511344,
    description: "holo masks alpha",
  },
  {
    id: "small-vfx-update",
    version: 1,
    type: "graphics",
    r2Key: "patches/small-vfx-update.zip",
    checksum:
      "sha256:12256f2144b395e22d440bb0882784a9e070f94f42c9082de9cd36a5210d8b52",
    size: 5191310,
    fileCount: 12,
    uncompressedSize: 5205440,
    description: "vfx updates",
  },
  {
    id: "vfx-patch-2",
    version: 1,
    type: "graphics",
    r2Key: "patches/vfx-patch-2.zip",
    checksum:
      "sha256:620184100a7e1cbb9c40df8dbf9b43972d0a0e72be792aee7a78192508cd7b00",
    size: 3714846,
    fileCount: 8,
    uncompressedSize: 3745975,
    description: "vfx updates",
  },
  {
    id: "vfx-patch-3",
    version: 1,
    type: "graphics",
    r2Key: "patches/vfx-small-bundle.zip",
    checksum:
      "sha256:98f9f56cbb6147d5516535c5589126ed0cc047939ea4a83c9adc022b1b89e624",
    size: 2999117,
    fileCount: 9,
    uncompressedSize: 3008578,
    description: "vfx updates",
  },
  {
    id: "s2-part1",
    version: 3,
    type: "graphics",
    r2Key: "patches/s2-part1.3.zip",
    checksum:
      "sha256:d6970463ecd1112a8e201005b3e6548b1814cee07fa5fffaee1019fc1627dd2d",
    size: 1181805,
    description: "s2 rewards part 1",
  },
  {
    id: "quotes-1",
    version: 1,
    type: "graphics",
    r2Key: "patches/quotes-1.zip",
    checksum:
      "sha256:172e0329cc42502bbb60da1d85227c957008e63aedbe873cff56d584bec9536a",
    size: 582128,
    description: "sfx updates",
  },
  {
    id: "sep-2026-update",
    version: 2,
    type: "mixed",
    r2Key: "patches/sep-2026-p1.1.zip",
    checksum:
      "sha256:4803f8a706be82aa91cff127001bca9156fbfe0d6ce90e5e56712658fbf90b62",
    size: 11543399,
    description: "september 2026 patch",
  },
  {
    "id": "season3-711ab82ac871",
    "version": 1,
    "type": "graphics",
    "r2Key": "patches/season3-711ab82ac871.zip",
    "checksum": "sha256:711ab82ac87175e0ec33fdf95ac1cfd4202f660bddade8213e02df214b010f6c",
    size: 1169689,
    fileCount: 8,
    uncompressedSize: 1172000,
    "description": "season3"
  },
  {
    "id": "saga-namazu_s1-0ba0e1553799b39b",
    "version": 1,
    "type": "mixed",
    "r2Key": "patches/namazu_s1-1.0.32-0ba0e1553799b39b.zip",
    "checksum": "sha256:95eabcba8ecfb447bc9bd7a12d11197bdb698acdb934b7ca5bc74157c44d6b75",
    "size": 1623428,
    "uncompressedSize": 1633886,
    "fileCount": 21,
    "inventoryKey": "patches/inventory/1d21a8250add7a117717ba79898e2490c309d84f5ca0794022b3388e17774b7d.json",
    "minAppVersion": "1.0.32",
    "description": "Namazu"
  },
  {
    "id": "saga-te_parata_s1-d8b55380c722afa8",
    "version": 1,
    "type": "graphics",
    "r2Key": "patches/te_parata_s1-1.0.32-d8b55380c722afa8.zip",
    "checksum": "sha256:5105d3e4d148a6f770b2e937f330fd2ed4fbbd35d9932a0a7a18fd5d9eab0fff",
    "size": 2271357,
    "uncompressedSize": 2273612,
    "fileCount": 25,
    "inventoryKey": "patches/inventory/54726ea1786796afc7f2c3ea1e37b39e3bbbbb712c5d214ffd0fc9309c185be7.json",
    "minAppVersion": "1.0.32",
    "description": "Te Parata"
  },
];

function assetUrl(r2Key: string): string {
  const normalized = r2Key.replace(/^\/+/, "");
  return `${R2_ASSET_ORIGIN}/${normalized}`;
}

function clientVersionFromRequest(req: Request): string | undefined {
  const fromHeader = getClientVersionFromHeader(req.headers);
  if (fromHeader?.trim()) return fromHeader.trim();
  const q = req.query.appVersion;
  if (typeof q === "string") return q.trim() || undefined;
  if (Array.isArray(q)) {
    const first = q[0];
    return typeof first === "string" ? first.trim() || undefined : undefined;
  }
  return undefined;
}

router.get("/manifest", (req: Request, res: Response) => {
  const clientVersion = clientVersionFromRequest(req);
  const visiblePatches = PATCHES.filter((p) => {
    if (!meetsMinAppVersion(p.minAppVersion, { clientVersion })) return false;
    if (p.maxAppVersion?.trim() && clientVersion?.trim()) {
      if (compareSemver(clientVersion.trim(), p.maxAppVersion.trim()) > 0)
        return false;
    }
    return true;
  });

  const patches: AssetPatchManifestEntry[] = visiblePatches.map((p) => ({
    id: p.id,
    version: p.version,
    type: p.type,
    ...(p.r2Key ? { url: assetUrl(p.r2Key) } : {}),
    required: p.required ?? true,
    dependencies: p.dependencies ?? [],
    fileCount: p.fileCount,
    uncompressedSize: p.uncompressedSize,
    ...(p.inventoryKey ? { inventoryUrl: assetUrl(p.inventoryKey) } : {}),
    checksum: p.checksum,
    size: p.size,
    ...(p.delete && p.delete.length > 0 ? { delete: p.delete } : {}),
    description: p.description,
  }));

  const manifest: AssetPatchManifest = {
    version: 1,
    patches,
  };

  res.setHeader("Cache-Control", "no-store");
  res.status(200).json(manifest);
});

export default router;
