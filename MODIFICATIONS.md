# Modifications

This distribution is derived from Blockout by Sam Wasserman and retains the
original `LICENSE`, `NOTICE`, credits, and citation metadata.

Frozen upstream base: `6a85105101a0504e38c330b0caae010c957b2321`.

Portable desktop work added in 2026, contributed by
**Gumbii Digital** ([github.com/GumbiiDigital](https://github.com/GumbiiDigital)):

- Windows 11 x64 packaging with a per-user NSIS installer and native window chrome.
- Portable project-relative paths, Windows-safe filenames, and cross-platform UI labels.
- Shared platform configuration and FFmpeg discovery with deterministic asset checks.
- Versioned local-control discovery compatible with existing unversioned descriptors.
- Process-tree-aware export cancellation and cross-platform FFmpeg concat files.
- Windows/macOS/Linux CI, packaging provenance, third-party notices, and SBOM generation.

Downstream distributors should append their own branding and behavioral changes
to this file rather than replacing the original attribution.

Every upstream file changed by this port and capable of carrying comments has
a prominent first-lines notice pointing back to this manifest. The following
changed structured/generated files cannot accept comments without invalidating
their format, so this manifest is their file-level change notice:

- `package.json`
- `package-lock.json`
- `tsconfig.json`
- `tsconfig.node.json`

New binary and structured release artifacts are likewise identified here:
`build/icon.ico` and `ASSET_MANIFEST.json`. Patch inputs retain their exact
patch syntax and are documented by path under `third_party/ffmpeg/`.

A stable or commercial distribution remains gated on upstream/trademark
permission, platform code signing/notarization, a final FFmpeg/H.264
distribution review, and the ordinary complete third-party compliance review.

## ShotCrew local browser edition

ShotCrew added a browser entry point, local filesystem/FFmpeg bridge and build commands in November 2026.
The WebGL renderer, editing engine and original credit surface are shared with upstream.
The web build includes these notices. It can run in a browser without launching the upstream desktop app.

ShotCrew also changed the viewport and export pipelines to wait for imported GLBs to
be parsed and attached to the active scene. Native Blender handoff preserves those
meshes, and the browser automation hook exposes per-scene loading and failure status.

The November 2026 fidelity update adds explicit XYZ orientation and step visibility
to blocking marks, deterministic playback of named mesh-part motion, and an
advisory when a nearby wall dominates the final frame. The editor and pinned
ShotCrew render worker use the same playback source. Existing marks without
absolute rotation keep native heading behavior.

The 2026-11-30 interior light update (ShotCrew issue #89) adds an automatic
fill light for enclosed day views: when the camera actually being drawn sits
under real roof geometry, walled in on at least three sides, with the direct
sun occluded by the building, a single shadowless neutral point light hangs
below the detected ceiling, offset toward the sun side by a quarter of the
room's short side. Detection is a pure function of the scene's own geometry
and the drawn camera (fixed probe rays, thresholds and fade bands in
`src/renderer/viewport/interiorLighting.ts`) — no scene tags, no new fields
or parameters, no frame-to-frame hysteresis; identical inputs render
identical pixels in any draw order across the viewport, picture-in-picture
and every clean export frame. Only the `day` preset is affected; goldenHour,
night, interiorWarm/Cool, club and the *Sky presets, the depth/normal passes
and the top-down blocking diagram keep their previous output. Outdoor views,
awnings, tree shade, single walls and cameras outside the building classify
to exactly zero. Constants were calibrated on the frozen ShotCrew issue #89
scene (shots 02/05) plus synthetic open-air negatives and are frozen in code.

## 2026-12-02 — ShotCrew slim-down and pose-aware subject height

The desktop-only packaging surface was removed from this fork: the Electron
main/preload processes, the FFmpeg bundling and installer scripts, the
Windows/macOS packaging configuration, the Claude reference-analysis
staging, the ComfyUI workflow export, the glTF export, and the nine-thousand-line
keyframed motion library (`src/engine/motions.ts`) with its crowd-sequence
and choreography generators. The web build keeps the full editor surface it
actually uses: stage/shoot/deliver modes, blocking marks, camera moves,
action presets, stage presets, stills/video export packages, and the
ShotCrew bridge types now live renderer-side in
`src/renderer/bridge-types.ts`. The `window.__blockout` automation contract
(`store`, `waitForModels`, `getModelStatus`, `exportStillAtPlayhead`,
`exportShot`) is unchanged.

`ShotEvaluator.subjectHeight(entityId, time)` is now pose-aware: it resolves
the entity's gait at `time` (the blocking mark's gait while travelling or
holding, otherwise the authored `params.pose`, otherwise `'stand'`) and
scales the standing height by the pose ratio matching the renderer rig
(crouch 0.70, sit 0.74, lie 0.26, fall 0.38; upright gaits 1.0). Built-in
people honor `heightMeters` ahead of the height multiplier, matching
`personParams.ts`. Auto-framing on seated/crouched/prone subjects no longer
aims above their heads.

## 2026-12-02 — Universal humanoid rig driver for imported GLB humanoids

Imported skinned GLB humanoids are now fully animated, matching the built-in
procedural person. `src/renderer/viewport/humanoidRigDriver.ts` auto-maps
six rig ecosystems (Mixamo, Mesh2Motion/Quaternius, Blender Rigify,
MakeHuman, VRM/Unity Humanoid, plain Blender names) onto 14 standard logical
bones (`hips…footR`); non-humanoid props get `null` and are untouched. The
driver captures the bind pose, replaces materials with a matte clay-grey
(softer tint via `params.color`, `keepMaterial` preserved), applies 7-step
body types (`slim…obese`) / numeric `build` as X/Z bone scaling (Y length
untouched — soles stay planted), normalizes `heightMeters` (0.75–2.30), and
attaches sculptural hair via `src/renderer/viewport/hairAttachments.ts`
(12 styles incl. bun, ponytail, bob, bald horseshow; charcoal/silver clay).
Every frame `animate({gait, phase, …, overrides})` restores the bind pose,
applies builders.ts-semantics poses (sit/crouch/lie drop the body, walk/jog/
run swing limbs, 18 manual joint channels on top), then clamps the model so
its lowest point rests exactly on y=0. `SceneManager.loadCustomModel`
attaches the driver (driven per-frame in `applyTime`, identical to built-in
people); static GLBs still get the soft clay tint. 18 new unit tests pin
mapping across three ecosystems, gait/override rotations, grounding,
build scaling, hair attachment and prop rejection.
