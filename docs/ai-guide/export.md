# Export: getting an effect out of VFX Oven

| Format | For | Status |
|---|---|---|
| `.vfx.json` | The effect recipe (graph, knobs, anchors). Re-open in VFX Oven. | available |
| `.vfxpack` | Portable: recipe + imported textures/models + checksums. Share with another person or machine. | available |
| Roblox `.rbxmx` | A Roblox model with native emitters, beams, trails, lights and a player script. | available |
| Sprite sheet / PNG sequence / GIF / MP4 / WebM | Rendered frames for any engine (flipbook textures) or for showing the effect. | available |
| Unreal (Niagara) | A folder package (IR + textures + docs) imported by the VfxStudioImporter plugin into a NiagaraSystem. | available |
| Unity 6 | A folder package (effect.unity.json + textures + docs) imported by integrations/unity/VfxStudio into a prefab. | available (checked headless in Unity 6000.6, built-in pipeline) |
| Godot 4 (`.tscn`) | GPUParticles3D scene with exact life curves, timing animation, lights. | available |

## The same in every engine export

- **Draw order** is kept: `renderOrderOffset`, then the order layers are wired into the output. Godot uses
  `render_priority` (give your own glass or water a higher one if the effect must appear behind it), Unity a Sorting
  Group, Unreal the renderers' sort hint, Roblox a small `ZOffset`.
- **Colour over window** exports one colour plus the layer's brightness over the effect, so a gradient that ends in
  black fades the layer out. A hue that changes over the window exports as the hue it ends on. Native Unreal trails keep full
  brightness until they end.
- **Inherited velocity** (children born from another particle) becomes one launch direction, spread and speed range
  for the emitter.
- **Imported textures** ship with the package as `imported-<id>.png` (Unreal, Unity, Godot); Roblox needs them uploaded.

## Recipe and pack

- `vfx_save_document { docId, path }` / editor **Save .json**: the document only. Imported asset bytes are not in it
  (the included sprite library is, by name).
- `vfx_export_pack { docId, path?, draft? }` / **Export pack**: a `.vfxpack` with the imported files and a checksum
  manifest. `draft: true` allows missing asset bytes (incomplete pack, for work in progress).
- `vfx_inspect_pack { path }`: look inside without opening: name, contents, included sprites that changed since
  packing, required capabilities, warnings and licences.
- `vfx_open_pack { path, docId? }` / **Open…**: verifies paths and checksums (`CHECKSUM_MISMATCH` if the bytes were
  changed), restores the files and opens the effect.

## Media: sprite sheets, PNG sequences, GIF, video

`vfx_export_media { docId, format, ... }` or the editor's **Export media…** renders the effect frame by frame
(deterministic, not a screen recording; floor, grid and markers left out). Files go to `work/mcp/media/<docId>.<ext>`.

| format | output | typical use |
|---|---|---|
| `spritesheet` | one PNG grid + `.json` sidecar {columns, rows, frameCount, fps, frameWidth, frameHeight, durationTicks, loop, ...} | a flipbook texture for Unity / Unreal / Godot / any engine |
| `png-sequence` | a .zip of numbered PNGs | laying over footage in After Effects, Premiere Pro, DaVinci Resolve (straight alpha); engines that import sequences |
| `gif` | looping animated GIF (dark background by default: GIF alpha is on/off only) | chat, docs, previews |
| `mp4` / `webm` | H.264 video (WebM/VP9 if H.264 isn't available), solid background, no audio | showing the effect |

- `background`: `transparent` (default for sheets and sequences) | `dark` | `light`. Transparency is exact for
  glow and smoke as they look on a dark scene; screen flashes and camera shake only appear on solid backgrounds.
- `fps` samples a tick every 60/fps (30 default, 20 for GIF). A 2 s effect at 30 fps = 60 frames. Keep sheets
  small for games: 128–256 px frames, 15–30 fps, only the ticks you need (`startTick` / `endTick`).
- Camera: by default fits the **whole** effect over all exported ticks; `orbit` looks from another side; `camera`
  sets an exact pose. A long horizontal jet in a square frame leaves empty space: use `width`/`height` to match it.
- Limits: frames ≤ 4096 px, sheets ≤ 16384 px per side, ≤ 1200 frames per export.
- Look at the returned preview image before handing the file over.

## Roblox

`vfx_export_roblox { docId, path? }` (default `work/roblox/<docId>.rbxmx`) or the editor's **Export Roblox** writes:

- `<name>.rbxmx`: a Model with an attachment per emitter, native **ParticleEmitters**, **Beams** (for paths:
  lightning, streams, rings), **Trails** (a single particle trail on a moving head, e.g. a projectile), **PointLights**,
  Parts for mesh particles, an **EffectPlayer** ModuleScript that replays the timeline, and a disabled **Demo** script.
- `<name>.report.md`: what was converted, approximated or left out, plus textures and a how-to.

### Units and placement

1 m = 3.571 studs (a 1.8 m character ≈ 6.4 studs, about a Roblox avatar). The model's pivot is the floor point under
the Source anchor; the effect starts at the Source height above it.

### Playing it

```lua
local EffectPlayer = require(model.EffectPlayer)

-- as authored, at the model's pivot:
local p = EffectPlayer.play(model)

-- aimed from a caster to a hit point (stretches the Source->Target line, rotates to face the target):
local p = EffectPlayer.play(model, nil, {
    source = caster.HumanoidRootPart.Position,  -- Vector3 or CFrame
    target = mouseHit,                           -- Vector3
    speed = 60,          -- projectile studs/s   (or travelTime = 0.5 seconds; neither = authored speed)
    scale = 0.5,         -- resize for your game: sizes, speeds, widths, light range (reach still follows target)
    color = Color3.fromRGB(80, 200, 255),  -- recolour: every coloured part takes this hue (whites stay white, unless the whole effect is white)
    -- hueShift = 120,  -- or turn every hue by degrees (multicoloured effects keep their variety)
    loop = false,
})
p.setTarget(enemy.Position)   -- follow a moving target mid-flight
p.hit(hitPosition)            -- the projectile really hit something: jump to the impact now, there
p.stop()
```

Everything after the arrival (impact, sparks, lights) moves with the retimed flight. Sizes, widths and heights are
not stretched by aiming; only positions along the aim line are. `EffectPlayer.create(...)` returns the same handle
plus `update(dt)` / `isDone()` for hosts that drive time themselves.

Without `origin` and `target` the effect belongs to its model: move the model while it plays (an aura on a walking
character) and the effect goes along, resize it with Studio's Scale tool or `Model:ScaleTo` and the effect is that much
bigger. With `loop = true` the next round starts the moment one ends, while the last particles still fade. One model
plays one effect at a time (a second `play` ends the first); clone the model for several at once.

`color` / `hueShift` recolour emitters, beams, lights and mesh pieces from their authored colours each play (a later
play without them restores the original), so one model serves every colourway.

### Textures

Sprites need Roblox asset ids. `node tools/roblox-upload-textures.mjs --creator-user <userId> --yes <png files>`
uploads them with Open Cloud (needs `ROBLOX_OPEN_CLOUD_API_KEY`; without `--yes` it only shows what it would do) and
records the ids in `work/roblox/asset-ids.json` (sheet file → `rbxassetid://…`). Exports read that file. A sprite
with no id falls back to Roblox's built-in fire / smoke / sparkles texture (flipbook off) instead of showing squares.
Roblox flipbooks must be 2×2, 4×4 or 8×8; other grids play as a single image.

### What changes in Roblox (the report lists it per effect)

| VFX Oven | In Roblox |
|---|---|
| Velocity stretch | Squash on velocity-parallel particles |
| Trails behind many particles | each particle becomes a comet, as long as its trail; a big particle keeps its picture and the trails are particles of their own |
| Picture on a trail | stretched along the Trail (one cell of its sheet); it does not flow. Not uploaded: a band in the picture's average colour |
| Our own pictures that are not on Roblox yet (simulated flames and explosions) | the uploaded picture that looks most like it; your own `assetIds` win |
| Swarm on a path (PathFlow) | small groups of particles, each on an emitter that rides the path |
| Over-life curves | NumberSequence / ColorSequence, max 20 keys |
| Keyframed knobs | the first key's value (not animated) |
| Forces that change over time | full strength |
| Disc emission | a flat Sphere shape, a quarter wider: outward in its plane, but Roblox crowds particles toward its middle |
| Particles without a picture | Roblox's own white round picture |
| Colour, opacity and glow of sprites, ribbons and trails | recalculated: Roblox mixes colours as they are shown, the editor mixes light, so the same numbers show darker or whiter there |
| A glow drawn over dark smoke (two materials on one particle system) | one emitter whose colour already holds the glow |
| One picture of a set, picked at random | a lone particle keeps the picture the editor shows; crowds pick at random |
| Bloom around bright cores and big spark bursts | one soft glow sprite, which flies with the sparks |
| A trail that lives under 0.13 seconds (a fast slash) | Beams that follow its head: a Roblox Trail has no room to thin out in that few frames |
| Bloom around a bright trail | a wide faint second Trail |
| Many glowing sprites over one another (additive) | each a little fainter, or their sum would be flat white |
| Emission along a path | up to 12 small emitters spaced along it |
| Flat ground-facing sprites (rings) | camera-facing |
| Light flicker | kept (sampled 30 times a second); range capped at 60 studs |
| Liquid material on a ribbon | plain translucent Beam |
| Turbulence, vortex, attraction | the emitter's direction, spread, speed, acceleration and drag are fitted so particles travel about as far and as wide as in the editor, along straighter lines |
| Ground bounce and slide | left out (particles pass through floors); particles the floor removes end after about the same time |
| Dissolve | a plain fade that ends at the same moment; a 3D object with a burning edge glows in its colour half way through |
| 3D objects without lighting, or adding light | Neon, in the darker colour that shows as the editor's |
| Glow, reflections and rim light on 3D objects | a lighter colour plus a see-through Neon copy, and a soft Beam around objects bright enough to bloom (effects with up to 120 pieces) |
| Ribbons and rings | Beams with joined corners: rings on the floor lie flat, other ribbons are turned to the camera by the player (played from a server Script, Roblox turns each piece itself). Smooth curves use few bent Beams, hairlines are at least 2.5 pixels wide and fainter |
| Repeated puffs along a ribbon (`uvMode: tile`) | dashes that travel along it |
| Sprites with ground fade | drawn as the part above the floor, smaller and higher |
| Soft sprites that blend into the floor | moved up to 8 studs (glows 20) toward the camera, so the floor does not cut them; they also draw over anything that close in front |
| Ribbon distortion, surface grain on 3D objects | left out |
| Screen flash | a full-screen frame on the client |
| Camera shake | kept, on the client; fades out from 20 to 60 m; `options.cameraShake = 0` turns it off |

Heavy path effects get a warning when they need many Beam segments at once (mobile cost).

### Checking an export without opening Studio

`node tools/roblox-check.mjs <file.rbxmx>` loads the model into real Roblox Studio headlessly (rojo + run-in-roblox)
and runs the player: plain play, an aimed run (90°, 2× distance, custom speed, scale 0.5), an early `hit()`, and
checks trails and mesh parts. It needs Studio installed.

### Studio steps (for a person)

1. Workspace → right-click → **Insert from File** → the `.rbxmx`.
2. Move the model to where the effect happens.
3. Preview: enable the model's **Demo** script and press Play. In your game: `require(model.EffectPlayer).play(model, …)`.

## Unreal Engine (Niagara)

`vfx_export_unreal { docId, path? }` (default `work/unreal/<docId>/`) or the editor's **Export Unreal** writes a
**folder package** (the editor button zips it):

- `effect.json`: the engine-neutral IR — emitters (rate/bursts/shape/forces/curves), ribbons (path layers), lights.
- `Textures/*.png`: the sprite sheets the effect uses.
- `README.md`: import steps (below).
- `report.md`: every approximation or drop versus the VFX Oven preview.

### Units and axes

VFX Oven authors in **metres**, right-handed, **+Y up**. Unreal uses **centimetres**, left-handed, **+Z up**. The
exporter applies the same axis swap Unreal's own FBX/glTF importers use for a right-handed Y-up source:

```
ue.X = src.X * 100
ue.Y = src.Z * 100
ue.Z = src.Y * 100      (our up -> Unreal's up)
```

Keep X, swap Y and Z, scale metres to centimetres. This also flips handedness correctly (a right-handed source
becomes Unreal's left-handed frame), so shapes and windings come through unmirrored, and the importer turns a vortex
the same way round as the editor. The NiagaraSystem's origin is the **Source** anchor (the caster / nozzle): place or attach the actor
there.

### Importing it: the VfxStudioImporter plugin

The plugin lives in the VFX-Tool repo at `integrations/unreal/VfxStudioImporter/` (source only: `.uplugin` +
`Build.cs` + C++, no binaries checked in).

1. Copy `integrations/unreal/VfxStudioImporter/` into `<YourProject>/Plugins/VfxStudioImporter/`.
2. Open the project (or regenerate project files and build first if your workflow needs that) so the editor compiles
   and loads the plugin module.
3. Import a package:
   - **Commandlet** (headless, scriptable): `UnrealEditor-Cmd.exe <Project>.uproject -run=VfxStudioImport -Package="<path to the export folder>" -Dest=/Game/VFXStudio/<name>`
   - **Python console / editor utility script**: `unreal.VfxNiagaraImporter.import_package(package_dir, dest_path)`
   - Over an earlier import: add `-Replace` (Python: a third argument `True`). It replaces the NiagaraSystem, including
     edits made to it in Unreal; without it a headless import refuses and changes nothing.
4. The importer reads `effect.json`, imports the textures, creates one Material Instance per blend-mode/texture
   combination from a material the plugin builds once (TextureSampleParameter2D, a flipbook/SubUV node when the IR
   has one, ParticleColor, additive vs translucent variants), chooses a stock Niagara emitter template per IR emitter
   (`effect.json` emitter field `suggestedTemplate`: Fountain, SimpleSpriteBurst, Minimal, Ribbon or Light) and sets
   its module inputs (rate, lifetime, speed, size/colour/opacity-over-life curves, drag, Curl Noise Force, spawn
   shape), then compiles and saves one `NiagaraSystem` (`NS_<name>`) with one emitter per IR emitter.
5. Drag the system into a level, or spawn it at runtime with `UNiagaraFunctionLibrary::SpawnSystemAtLocation`. The
   system plays once by default (no loop); a future pass can expose a loop toggle per the system's own loop settings.

### What changes in Unreal (the report lists it per effect)

What the importer actually builds today (seen in UE 5.8 on the flamethrower, lightning strike and charge-up):

| VFX Oven | In Unreal (Niagara) today |
|---|---|
| Spawn rate over time | **exact**: a rate that changes or pauses is a stepped curve on Spawn Rate, inside the emitting window (Emitter State: once, delayed to the start, lasting the window) |
| Bursts (up to 32, at the emitter's position) | one Spawn Burst Instantaneous each, timed exactly |
| Bursts at their own positions (smoke/embers born at flame deaths), up to 16 | one emitter per burst, there |
| Even more bursts | a stream with the same total that visits the burst places in order |
| A rate and bursts on one emitter | two emitters |
| Lifetime, speed range, direction and cone spread, gravity/acceleration, drag | kept (burst emitters get the Shape Location / Add Velocity / Gravity / Drag modules their template lacks) |
| Opacity over life | **exact**: written into the templates' Scale Alpha curve |
| Size over life | **exact**: a Scale Sprite Size module with a size curve over life (particles are born at the curve's first size) |
| Colour over life | **exact**: Scale Color in its RGBA colour-curve mode (colour and opacity per life) |
| Flipbook sheets | **animated**: Particle SubUV material + SubUV Animation at the sheet's frames per second (loops or holds the last frame; random start frame kept) |
| Velocity-stretched sprites | velocity-aligned sprites, length = width x stretch |
| Untextured (procedural) sprites | the built-in soft-glow sheet's tight cell |
| Emitters that start away from Source (smoke at the target...) | kept: Shape Location offset (the importer turns on its Offset Mode switch, which the stock template ships off) |
| Attraction and vortex | **exact**: the editor's own formula as a custom expression on the particle velocity, before the force solver; centres and axes that move are curves, particles reaching the core die |
| Curl noise, ground collision | stock Curl Noise and Collision modules (Unreal's own noise pattern) |
| Forces that change strength over time | **exact**: a stepped curve multiplies the force |
| Keyframed knobs | their tick-0 value |
| Lights | one single-particle emitter each with a Niagara Light renderer: colour x peak intensity, radius, on/off timing, intensity track as its brightness over life (exponent falloff) |
| Ribbons (lightning, streams, rings) | baked into static meshes (each path a cross of two strips, its width, end fade and per-path opacity): one mesh per shape the layer takes, up to 24 per layer, with the flicker kept as opacity; past 24, neighbouring shapes share one; pictures are drawn, except lightning sheets, which become their straightened line |
| Pictures on trails | baked from the editor into up to 24 shapes, like ribbons |
| Swarm on a path (PathFlow) | the path as a curve that carries each particle; sprites and meshes that point along their motion use their own drift, not the path |
| 3D objects on a path, bent paper and cloth, pictures on meshes, imported GLB | one static mesh holding every moment, shown one at a time by its material |
| More than 50 Niagara emitters (each held ribbon shape counts as one; lightning, water, wind, lances, slash crescent) | all beams and single-head trails of one blend mode share one layer of up to 48 shapes, each strip keeping its own colour and soft edge. 74 emitters needed 9 GB of memory to import, 207 never finished |
| Light position | kept (a light at the target lights the target) |
| Mesh particles, screen flash | exported; approximations are in report.md |
| Dissolve | a plain fade that ends at the same moment |
| Rim, distortion, camera shake | left out |
| Glow | Unreal's own bloom/post-process (not exported) |

### Checking an import

`node tools/unreal-check.mjs <package-dir>` imports the package into the test project and renders a frame in a
windowed editor kept off-screen (`tools/unreal-capture.py`: waits for shaders, places the system at Source height,
simulates `VFX_UE_SECONDS` = 1.0 s and pauses there, captures through a SceneCapture2D) to `work/unreal/<name>.png`. `VFX_CAM_X`/`VFX_CAM_DIST` frame long effects (a 15 m bolt: 700/1600), `VFX_UE_SKIP_IMPORT=1` re-renders without importing; `node --experimental-strip-types tools/unreal-export.mjs <component>` writes a package for any built-in component. Read the image;
the script does not judge it.

## Godot 4

`vfx_export_godot { docId, path? }` (default `work/godot/<docId>/`) or the editor's **Export → Export Godot** (a zip)
writes `<name>.tscn`, `Textures/*.png`, `README.md` and `report.md`, plus `ribbons.json` + `vfx_ribbons.gd` when the effect has beams and `vfx_shake.gd` when it shakes the camera. (When exporting a Godot game, add `*.json` to the export filter so the beam data is packed.)

- Copy the folder into your project as `res://vfx_studio/<name>/` (the scene's texture paths point there) and instance
  the scene where the effect starts: its origin is the **Source** anchor. It plays once on load; call
  `$AnimationPlayer.play("play")` to play it again.
- Godot uses metres and +Y up like VFX Oven, so positions and directions carry over unchanged.
- Each emitter is a `GPUParticles3D` with a `ParticleProcessMaterial`: spawn shape, direction/spread, speed, gravity,
  lifetime, spin, flipbook animation. **Size, colour and opacity over life are exact** (Godot curves and colour ramps).
  An `AnimationPlayer` ("play", autoplay) switches emitters on and off, scales the rate over time (`amount_ratio`),
  fires bursts (one-shot, explosive), moves moving sources (projectiles) and animates light intensity (`OmniLight3D`).

| VFX Oven | In Godot 4 |
|---|---|
| Size / colour / opacity over life | exact |
| Rate over time, bursts (one node each, up to 16), moving source, light intensity | exact timing (animation tracks) |
| Even more bursts | a stream with the same total that visits the burst places in order |
| Drag | damping matched at launch speed (Godot damping is constant) |
| Curl noise | turbulence with a small influence (check the look) |
| Velocity-stretched sprites, flat sprites from a sheet | kept, drawn by a small bundled shader that faces them like the editor and picks each particle's cell |
| Trail behind one moving source | baked per frame in `ribbons.json`, like beams |
| Trails behind many particles | `RibbonTrailMesh` on a second emitter with the same seed (with a picture: baked in `ribbons.json`) |
| Swarm on a path (PathFlow) | a speed curve that adds up to the path; every particle gets the average lifetime |
| 3D objects on a path, bent paper and cloth, pictures on meshes, imported GLB | kept, drawn by `vfx_bodies.gd` |
| Burning-edge dissolve | a plain fade that ends at the same moment |
| Rim glow | left out |
| Beams/ribbons (lightning, streams, rings) | every path (trunk + branches) with its flicker/decay, baked per frame in `ribbons.json`, drawn by the bundled `vfx_ribbons.gd` as camera-facing strips; no distortion |
| Mesh particles, attraction, vortex, ground collision | exported (meshes as OBJ, the vortex as sampled vector fields, finer toward its axis); approximations are in report.md |
| Screen flash | exported |
| Forces that change over time, sprites that fade at the floor or draw over everything, spin over life | kept |
| Camera shake | kept (`CameraShake` node, `vfx_shake.gd`): sideways and up/down, fades out from 20 to 60 m; `strength = 0` turns it off |

`node tools/godot-check.mjs <package-dir> [seconds]` builds a throwaway Godot project (camera, floor, glow), imports
the package and renders frames with Godot's movie writer to `work/godot/<name>.png` (Godot: `VFX_GODOT`). Read it.

## Unity 6

`vfx_export_unity { docId, path? }` (default `work/unity/<docId>/`) or the editor's **Export → Export Unity** (a zip)
writes `effect.unity.json` (compact), `Textures/*.png`, `README.md` and `report.md`.

- Import: copy `integrations/unity/VfxStudio` into the project as `Assets/VfxStudio/` (once), copy the exported folder
  into `Assets/` too, then **Tools > VFX Oven > Import Effect...** and pick `effect.unity.json`, or run the batch
  method `VfxStudio.EditorTools.VfxStudioImporter.ImportCli -vfxPackage <folder>`. It builds `<name>.prefab`: one
  Particle System per emitter, Lights, and a `VfxStudioEffect` player (timing, bursts, moving sources, beams drawn by
  LineRenderers). The prefab origin is the **Source** anchor; it plays on enable, `Play()` fires it again.
- Units are metres, +Y up. **Z is mirrored** (Unity is left-handed): positions, directions and accelerations are
  converted `(x, y, -z)`, a vortex keeps the editor's spin direction.
- Light intensity = preview intensity x 0.15 (built-in pipeline scale). `sourceHeight` in effect.unity.json is how high
  the Source stood above the floor in the editor: place the prefab that high (hand / nozzle height).
- Velocity-aligned sprites become Stretched Billboards. Unity runs a texture's horizontal axis along the motion and
  ignores rotation there, so the importer writes a quarter-turned copy of those sheets (`<sheet>.stretch.png`).
- Material emission (the editor's colour x (1 + emission)) becomes material tint above 1: white-hot cores clip to
  white without bloom. Add Bloom (URP Volume or Post Processing) for the editor's glow.
- Check headless: `node tools/unity-check.mjs <package-dir> [ticks] [yaw] [pitch] [zoom]` imports into
  F:/Dev2/UnityVFXLab and renders PNGs to work/unity/frames (needs Unity; VFX_UNITY_EXE / VFX_UNITY_PROJECT).
- Exact: timing, rate and burst schedule, lifetime, speed, size/colour/opacity over life, spin over life, flipbooks,
  moving sources, attraction, vortex, forces that change over time, camera shake (`VfxStudioEffect.cameraShake`, 0 =
  off), beam geometry per frame. Approximated (listed in `report.md`): curl noise, ground collision, drag, dissolve (a
  plain fade), beams without distortion. Whatever is left out is also in `report.md`;
  read it after every export.

## Choosing what to build for export

If the effect is meant for Roblox, prefer what converts cleanly: sprite particles with over-life curves, beams for
paths, a trail on a projectile head, one or two lights. Put essential motion in speed/gravity/drag rather than
turbulence or vortex, and read the report after every export.
