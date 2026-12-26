# VFX Oven: feature checklist

One line per user-visible feature. Ticked by the owner's word, or a `[SAW]`/`[RAN]` result. Started 2026-10-21 (older
features are tracked in STATE.md / docs/v2-plan/evidence/TRACEABILITY.md, not yet copied here).


## Gate H: engine exports (Roblox, Unity, Godot, Unreal), added 2026-10-30

Full text: docs/v2-plan/17-ACCEPTANCE.md (gitignored copy). Passing = every line below ticked.
- [x] H-01 Every editor feature has a feature-grid case (52 cases, tools/feature-grid/cases.mjs) · [RAN] grid · 2026-10-30
- [x] H-01b MotionTrail width over trail + Spiral (baked from the editor into ribbon/Beam frames, src/export/trailBake.ts) and Emitter axis follows motion: all four engines · [SAW] work/compare/new-cases-engines.png, follow.png, rbx-new.png, urp-new.png · 2026-10-30
- [x] H-02 Every case exports and renders in all four engines (no NOT RUN / EXPORT FAIL) · [RAN] score.mjs · 2026-10-30
- [ ] H-03 Every case OK by eye or UNSUPPORTED with the reason reported · open: URP sprites · 2026-10-30
- [x] H-04 Ten Arcane effects side by side in each engine, no regressions · [SAW] work/compare/*-vs-tool.png · 2026-10-30
- [x] H-05 Packages import with only the shipped integration; Unity Play mode checked · [SAW] uplay sheets · 2026-10-30
- [x] H-06 Roblox textures and meshes uploaded and shipped in src/export/roblox/assets.ts · [SAW] grid · 2026-10-30
- [x] H-07 Owner approves the grid (52 cases x 5 engine columns) · owner: "Approve grid" · 2026-10-30

## Gates A-G: the plan's acceptance (docs/v2-plan/17-ACCEPTANCE.md, T01-T40 in evidence/TRACEABILITY.md), added 2026-10-30
Order agreed with the owner: finish A-G (sound included), then Gate P. Open lines only; ticked T-items live in TRACEABILITY.
- [ ] BACKLOG E / T25 Sound round 2 (owner 2026-10-31: some better, round 3 later): owner notes applied to all presets (soft magic charges, clean whooshes, thunder/low booms, electric only as short sparks, multi-gust wind, smoke silent); 43 CC0 Freesound sounds added (208 total, tools/freesound.mjs) · [RAN] every mix renders, no long bright mix, 793 tests pass · owner re-listens on https://claude.ai/artifact/JpbZZML5m8NtssA9x1tquv (round 1: 2 keep, 17 fix, 5 replace) · 2026-10-31
- [x] T18 WAV decoding (PCM 8-32 / float, any rate, header + length limits) · [RAN] tests/v2-audio-samples.test.ts · 2026-10-30
- [x] T28 Curve/gradient editing: automated DOM test with trusted mouse + keyboard (keys typed/added/dragged/deleted, interpolation, invalid points refused, gradient stops, knob-driven field + Unbind) · [RAN] node tools/ui-test.mjs t28 15/15; fixed: a refused value stayed in the field · 2026-10-31
- [x] T29 Graph shortcuts / outline / focus navigation: automated UI test (select, Ctrl+D, Delete, Ctrl+Z, Escape, F, middle-drag pan, Outline select + Solo, Issues link selects + focuses, Reduced effects, Enter/Escape into groups) · [RAN] node tools/ui-test.mjs 35/35 total; fixed: Escape selected the focused node, clicking empty graph lost keyboard focus · 2026-10-31
- [x] T17 Dissolve pixel assertion: same frame before dissolveStart, mostly gone late, orange edge band mid-burn · [RAN] node tools/dissolve-pixels.mjs + [SAW] work/mcp/frames/burn-t50.png · 2026-10-31
- [ ] T37 Benchmarks run 2026-10-31: 200-node graph (tools/perf-graph200.mjs, production build) FAILS 50 ms p95: select ~150, drag ~155, pan ~55 ms (was 950/960/210 in dev before fixes); focused-window fps 5/8 heavy effects at 16.7/16.8 ms, water-broad + arcane-lance p95 34-50 ms also headless · evidence docs/v2-plan/evidence/perf-graph200-2026-10-31.md, perf-fps-focused-2026-10-31.md
- [ ] T11 Local simulation space · rejected by design (named error); owner to confirm it stays out
- [ ] T35 Fire/water/shadow variants · needs owner approval (defaults approved)
- [ ] T39 A new mixed effect built by the owner without code · needs owner
- [ ] T40 A-05 model build test run 6 · needs owner's visual verdict
- [ ] T14 Background simulation worker · parked by measurement (every component < 1 ms/tick); owner to confirm

- [ ] BACKLOG T37: 200-node clicks: select INP p50 64 / p95 ~90-130 ms vs a 40-48 ms no-op floor (was 112 ms p50); benchmark select p95 ~105-125, pan ~50 (that measure's floor is ~50). Done 2026-11-01: compact cards below 50% zoom (title + handles only), on top of the 2026-10-31 memoization/deferral. Still over the 50 ms p95 target; rest is paint/composite next to the live 3D canvas · [RAN] tools/perf-graph200.mjs · 2026-11-01
- [ ] BACKLOG T37: water-broad and arcane-lance playback p95 34-50 ms (short hitches; headless too) · [RAN] perf-fps-headless-3-2026-10-31.md · 2026-10-31

## Gate P: publishing, added 2026-10-30 (after A-G)
- [x] P-01 License chosen for the tool and its exports (and third-party asset licenses listed: assets/sprites provenance) · owner 2026-11-01: proprietary (LICENSE.md); exports free to use in users' games; assets listed in licenses/README.md
- [x] P-02 Terms / privacy note for the hosted site · PRIVACY.md 2026-11-01: browser storage only; AI requests + feedback leave the device; no logs kept by us (owner: logs not needed); contact = Feedback form
- [ ] P-03 Public README: what it is, how to run, engine export guides · 2026-12-25: moving pictures on top (Paper spell, library, one effect in Unity/Unreal/Godot), links to the site pages · owner read
- [x] P-04 First-time-user check of the deployed site: open, build from Blank, export to each engine, import it · 2026-11-01 live site (5444ebf): New + Flame jet + 4 exports download [RAN] tools/first-user-check.mjs; downloads import: Godot [SAW] work/godot/Untitled_effect.png, Unreal [SAW] work/unreal/Untitled_effect.png, Roblox roblox-check pass [RAN]; Unity skipped (owner: editor licence expired)
- [ ] P-05 Landing / store page with a demo clip and screenshots per engine (promo pipeline: F:/Dev2/Promotions)
- [x] P-06 Pricing / distribution decision · owner 2026-11-01: free for now; money later. Google search: metadata + sitemap added, Search Console verification = owner
- [x] Discoverability pack: flipbook logo, share card (og-image), llms.txt, JSON-LD (app + FAQ), crawlable fallback text · [SAW] share card + logo render · [RAN] live: llms.txt, og-image, icons, JSON-LD served; editor still loads [SAW] · 2026-11-02
- [x] First-visit intro: black cover, tool-made sling-ring Portal (tools/build-intro-portal.mjs, density 0.5), editor shows through the ring, then the tutorial opens on the Paper spell, already playing (was a blank effect until 2026-12-25); click/key skips; once only · [SAW] GPU frames + tutorial, [RAN] ~34 fps with GPU (was 9) · [RAN] live: ~37 fps, tutorial opens · deployed 2026-11-02
  - Sling-ring look (2026-11-02): sparkler head, close flare + ignition, vortex-swirled spark band with trails, flung embers, outer counter band, sparks shed on the widening edge, tight bloom · [SAW] headless GPU live frames work/intro-portal/after-live.png + before-after.png · owner not yet seen
- [x] P-07 Support contact · owner 2026-11-01: the in-editor Feedback form (Web3Forms -> owner inbox) is the support channel; linked from README and PRIVACY.md
- [ ] P-08 Roblox store items · 2026-11-01 [RAN] toolbox API: Arcane Bloom, Inferno and both Free packs all visible (appeals cleared); Storm/Frost/Shadow never listed ("Seller does not meet marketplace publishing requirements") · owner: Creator Dashboard
- [ ] P-09 Version tag + changelog for the first public release · DRAFT CHANGELOG.md 2026-11-01 (0.1.0, feature list + known limits); tag at release · owner


- [x] Force Lance preset (thrown spear, tight purple helix closed at the tip) · owner: "looks much better" + [SAW] stills · 2026-10-21
- [ ] Arcane Lance preset (beam version) · [SAW] stills, owner not asked · 2026-10-21
- [ ] Fireball: simulated preset · owner: better but not right yet · 2026-10-21
- [x] Slash crescent component (anime flying sword cut: white core, blue rim, glow, streaks, belly first, stretches + fades; knobs length, thickness, travel, cut angle, glow, streaks, colour), default vertical cut · [SAW] work/at/slash/strip.png, clip work/at/slash/all.mp4 · owner not yet seen · 2026-12-14
- [ ] BROKEN-ish Slash crescent at a diagonal/horizontal Cut angle: the half lying along the flight line overlaps itself and blows out white, the other half shows the strand comb · [SAW] work/at/slash/diag/strip.png · 2026-12-14
- [x] Slash crescent in Godot and Unity exports (was 7 thin lines: the crescent exported black) · [SAW] work/audit/compare/before-after.png · 2026-12-23
- [x] Slash crescent in the Roblox export · [SAW] Studio film beside the editor, paler blue than the editor · 2026-12-25
- [x] OffsetAnchor Angle / Angle axis (turns the offset; one knob rotates a shape built from offset anchors) · [RAN] tests/v2-to-particles · 2026-12-14
- [x] render-layer-clips spec "controls" (set knob values) · [SAW] diagonal clip work/at/slash/diag/all.mp4 · 2026-12-14
- [x] Simulated sprites in the library (sim-fireball, sim-flame, sim-smoke-wispy, sim-explosion…) · [RAN] tests + listed in the Sprite dropdown · 2026-10-21
- [x] Emitter Axis "follow motion" · [RAN] tests/v2-follow-motion · 2026-10-21
- [x] MotionTrail Width over trail · [RAN] tests/v2-motion-trail-width · 2026-10-21
- [x] MotionTrail Spiral · [RAN] tests/v2-trail-spiral + [SAW] Force Lance close-up · 2026-10-21
- [x] Engine exports of follow motion / trail width / spiral (Roblox, Godot, Unreal, Unity) · built 2026-10-30, see H-01b · Godot/Unity trails re-checked [SAW] grid motion-trail* · 2026-12-23
- [x] Layer clips for breakdown videos (tools/render-layer-clips.ts) · [SAW] 7 clips · 2026-10-21
- [x] Godot export of the 10 Arcane effects matches the tool (Helix/Arc pink, Summon riders + trails) · [SAW] work/compare/cmp3-*.png · 2026-10-28
- [ ] Unreal export of the 10 Arcane effects: all 10 render with head/impact glows (Bolt, Needle, Orb), Blessing halo, Nova node glows; close by eye: Bolt/Needle/Orb/Blessing/Pulse/Helix/Arc/Summon (owner not asked); still off: glow halos smaller/dimmer than tool, floor light pools too strong, Charge sparks sparse, Arc side sparks missing, Nova haze faint · [SAW] work/compare/fix4-vs-tool.png · 2026-10-29
- [x] Unreal capture is reliable (Movie Render Queue, VFX_UE_CAPTURE=mrq) · [RAN] 2 passes, max 0.25% pixels differ · 2026-10-29
- [ ] Roblox export of the 10 Arcane effects (fresh export, matched camera): close by eye Bolt/Needle/Orb/Charge/Pulse/Helix/Arc/Summon/Nova (owner not asked; Arc zigzags + flickers like the tool, the sheet frame hit a straight phase - work/fidelity/rbx-ArcaneArc/strip.png); Arc loses the texture speckle (straightened #line, by design); Blessing big halo missing; all: PointLight floor patches too strong/textured, hot cores lack the pink bloom halo, Helix haze missing; fidelity tick sync can be 1-3 frames off · [SAW] work/compare/rbx1-vs-tool.png · 2026-10-29
- [ ] Unity export of the 10 Arcane effects (fresh export, tool camera, batch built-in pipeline): close by eye Bolt/Needle/Orb (streak trails + halo rings now), Charge/Pulse/Helix, Blessing (halo ring back, fainter), Summon/Nova (spokes/star strokes now; owner not asked); Arc thinner with odd small upright kinks; all: no bloom so glows/halos smaller and dimmer, capture floor lit grey instead of near-black · [SAW] work/compare/unity1-vs-tool.png · 2026-10-29
- [ ] BACKLOG Unity: bloom/glow halo size + brightness vs tool (built-in pipeline has no bloom; Summon/Nova node glows weakest) · not built · 2026-10-29
- [x] Unity Arc kinks: LineRenderer corner vertices drew hourglass loops at zigzags (now 0) · [SAW] work/compare/arc-corners.png, unity2-vs-tool.png · 2026-10-29
- [ ] BACKLOG Unity: Arc thinner and less glowy than the tool (no bloom) · [SAW] work/compare/unity2-vs-tool.png · 2026-10-29
- [x] Unity URP: grid column unity-urp (F:/Dev2/UnityVFXLabURP); additive colours, gain encoding and mesh shaders fixed · [SAW] grid unity-urp · 2026-10-30
- [ ] BACKLOG Unity URP: emission-boosted sprites dimmer/greyer than the editor (sprite, projectile, emission-hot). 3 tries, stopped: emission is not the cause; projects are Gamma space, and raw gain (no LinearToGamma) brightens sprites but washes rings/beams to white (needs per-channel HDR or a tone curve, not a gain) · [SAW] grid unity-urp · 2026-10-30
- [x] Unity Play mode (Update + Time.deltaTime, Particle Systems on their own clock) matches the batch capture: Arcane Charge, Bolt, Helix · [SAW] work/compare/uplay/sheet.png, sheet2.png (VFX_UNITY_PLAY=1 node tools/unity-check.mjs) · 2026-10-30
- [x] Unity: trails left by many particles (sparks) export via the per-particle Trails module · [SAW] grid particle-trail row · 2026-10-29
- [x] Unity capture stage near-black (dim flat ambient, no sky reflections) · [SAW] work/feature-grid/grid.png · 2026-10-29
- [x] Feature grid: one test effect per node feature (48), editor vs Unity side by side, scored + eye verdicts (tools/feature-grid/, README there) · [SAW] work/feature-grid/grid.png, [RAN] npm test -- v2-feature-grid · 2026-10-29
- [x] Box emitters export as boxes in every engine IR (fell back to a point) · [SAW] grid shape-box row · 2026-10-29
- [x] Unity export reports dropped mesh layers (were silent) · [RAN] v2-unity-export test + grid UNSUPPORTED rows · 2026-10-29
- [x] Flat (world-axis) billboards + flat SpriteRenderer lie flat in Unity and Godot (IR facingAxis) · [SAW] grid world-axis, sprite-flat · 2026-10-29
- [x] Roblox: slow-drifting flat billboards (ground rings) lie flat · [SAW] grid world-axis · 2026-10-30
- [x] Roblox: variant sheets hold one cell per particle (sprite ring no longer animates into a glow ball) · [SAW] grid sprite, variant + Arcane re-check (Blessing/Bolt halo rings now show, no regressions: work/compare/rbx3-cells-compare.png) · 2026-10-30
- [x] Roblox: soft-glow.png#1-3 cells, star-ray, sim-fireball (+grey) uploaded with owner approval (ids in work/roblox/asset-ids.json) · [SAW] grid spin, flipbook, variant · 2026-10-30
- [x] Untextured sprites ship soft-disc.png (editor procedural disc) in every IR engine · [SAW] grid untextured Unity+Godot · 2026-10-29
- [x] Unity static sheet cells (startFrame is a fraction) - variant cell matches · [SAW] grid variant + 4-cell probe · 2026-10-29
- [x] Unity point light pool brightness/size (x0.15, range x1.3) · [SAW] grid light · 2026-10-29
- [x] Path-shaped emitters export as emitters spaced along the path · [SAW] grid shape-path Unity+Godot · 2026-10-29
- [x] Mesh particles + prop meshes export to Unity and Godot (built-in meshes as OBJ) · [SAW] grid mesh-particles, prop-mesh · 2026-10-29
- [x] Godot: attraction, ground collision, positioned bursts (sub-emitters), drag reach, noise strength · [SAW] grid rows · 2026-10-29
- [x] Static ribbons hold to the effect end (closing IR frame) · [RAN] v2-unity-export test; Unreal re-render pending · 2026-10-29
- [x] Unity attract: Force Field gravity x0.03 (Unity pulls far harder per unit; calibrated on the grid case, 1.5 m) · [SAW] grid attract + work/compare/unity-attract-ba.png · 2026-10-30
- [ ] BACKLOG Unity: Arcane Charge sparks a little tighter than the editor after the attract calibration (Unity force law is not a constant pull) · [SAW] unity-attract-ba.png · 2026-10-30
- [ ] BACKLOG Unity (grid): light a little yellower than the editor; flat rings a little dimmer · [SAW] grid · 2026-10-29
- [x] Godot flat sprite cell (UV cut), positioned bursts, attract, collision, noise, drag, screen flash · [SAW] grid · 2026-10-30
- [x] Godot: flat and velocity-stretched sprites from a sheet show one cell each (each particle picks its own) · [SAW] grid sprite-flat, world-axis, velocity-stretch · 2026-12-23
- [x] Unreal: shape primitives, point cone, static ribbons, sRGB ribbon colour, flat sprites, light scale, positioned bursts, mesh particles · [SAW] grid unreal · 2026-10-30
- [x] Unreal mesh particles: random size, random orientation (axis-angle), ambient fill in the lit material · [SAW] work/compare/ue-mesh-zoom.png · 2026-10-30
- [ ] BACKLOG Unreal (grid): mesh rocks paler (cream vs tan) than the editor · [SAW] ue-mesh-zoom · 2026-10-30
- [x] Screen flashes in Unity, Godot and Roblox · [SAW] grid screen-flash · 2026-10-30
- [x] Roblox: path split, light range/brightness, beam alphaTrack (driven opacity), positioned bursts from a part copy · [SAW] grid roblox · 2026-10-30
- [x] Roblox lightning holds each bolt until the next (interpolation averaged random bolts flat) · [SAW] work/fidelity/rbx-arc-ticks2/sheet.png · 2026-10-30
- [ ] BACKLOG Roblox: Arc bolt has fewer kinks than the editor (beam segment budget) · [SAW] rbx-arc-ticks2 · 2026-10-30
- [x] Roblox real meshes: the 11 built-in meshes uploaded, MeshIds resolved (Asset Delivery), exported as MeshParts; ids shipped in src/export/roblox/assets.ts so the deployed editor uses them too · [SAW] work/compare/rbx-meshes2.png, rbx-rocks-mat.png · 2026-10-30
- [x] Unreal screen flash: huge camera-facing sprite, depth-test-off flash material, opacity linearised (IR flashEmitters) · [SAW] grid screen-flash (mean 37 vs editor 33) · 2026-10-30
- [x] Unreal many-particle trails (sparks) baked from the editor simulation into ribbon frames (IR trailRibbons) · [SAW] grid particle-trail · 2026-10-30
- [x] Godot vortex swirls like the editor · [SAW] work/clips/strips/godot-e.png · 2026-12-24 (the 2026-10-30 tick was wrong: it pushed everything one way)
- [x] Godot tumbling mesh pieces: random rotation per particle in the draw-pass vertex shader · [SAW] work/compare/g-mesh-zoom.png · 2026-10-30
- [x] Unreal attract motes stay around the orb (no clumps jumping far away) · [RAN] motion-diff Pulse 19 -> 4 jump frames, [SAW] pu-cmp · 2026-11-02
- [x] Unreal Charge motes last to the end (not gone at tick 70) · [SAW] tick 100 side by side, lit area 0.14x -> 0.80x · 2026-11-02
- [x] Unreal beams/rings change shape smoothly (no 12-17 tick snaps) · [RAN] stutter scan: Arc every 3 ticks like editor, Helix every ~4 · 2026-11-02
- [x] Unreal particles are pulled to a point, also while it moves · [SAW] grid attract and pull-moving, work/clips/strips/unreal-d.png · 2026-12-24
- [ ] Unreal Charge and Pulse with the new pull · untested
- [x] Roblox side-by-side video of the 10 Arcane effects · [RAN] work/video/roblox-vs-editor.mp4, all 10 synced · 2026-11-02
- [ ] BACKLOG Roblox Charge motes spread 2x wider (no attraction force in Roblox), Bolt/Orb white sparkles around the head · [SAW] rb-mid · 2026-11-02

## Audit 2026-12-23 (editor, exports, code cleanup)
- [x] Flamethrower and shadow puff in Godot look like the editor (each particle showed the whole sprite sheet) · [SAW] work/audit/compare/before-after.png · 2026-12-23
- [x] Exports keep the editor's draw order: the flamethrower's white-hot core is back in Godot and Unity · [SAW] same sheet · 2026-12-23
- [x] Particles born from other particles keep the parent's speed in Godot and Unity (Spark aftershock pops, flamethrower smoke) · [SAW] same sheet · 2026-12-23
- [x] Godot: opening bursts and repeated bursts all fire · [SAW] shadow-puff, rain-splash side by side · 2026-12-23
- [x] Godot: beams land on the same frame as their flash and impact; a screen flash snaps on instead of fading in from the start · beams [SAW] lightning-strike ticks 23-27, flash [RAN] tests/v2-godot-export · 2026-12-23
- [x] Unity: the changed C# scripts compile and all 52 grid cases + 13 effects render · [RAN] render-unity.mjs, exit 0 · 2026-12-23
- [x] Unreal: the changed importer compiles and draws the flamethrower with its bright core · [SAW] work/unreal/audit_flamethrower.png · 2026-12-23
- [x] Editor after the code split: drag an anchor (saved to the millimetre), undo, play, save a pack and open it again · [RAN] clicked through in the browser · 2026-12-23
- [x] First-time-user check: new effect, add a component, all four engine exports download, no page errors · [RAN] tools/first-user-check.mjs on the local editor · 2026-12-23
- [x] Unreal: heavy effects import at all (lightning asked for 237 Niagara emitters, Arcane lance 519, slash crescent 207: the PC ran out of memory; now 50 at most, about 1 minute and 6 GB) · [RAN] slash crescent, lightning strike, wind whirl, Arcane lance · 2026-12-23
- [x] Unreal: those four look like the editor, each strip in its own colour, the bolt on the same tick as its sparks · [SAW] work/audit/compare/unreal.png · 2026-12-23
- [x] Unreal: importing a newer export over an older one replaces it (`-Replace`); it used to keep the old beams and then fail · [RAN] crescent once, lightning twice · 2026-12-23
- [x] Unity: a stream plus a burst in one emitter both show in captured frames (Play mode was already right) · [SAW] shadow puff, earth upheaval · 2026-12-23
- [ ] Unreal: water, wind gust/cut, shadow tendril/collapse, light pulse/cone/blessing, force lance after the emitter limit · [PROXY] counts tested, not opened in Unreal · 2026-12-23
- [x] Source/Target: every shot keeps its shape whichever way Target is (energy bolts, water, fireball, lightning no longer bend sideways or start backwards; slash crescent no longer flies back to front; flamethrower lights, flash and stand turn; whirl faces Target) · [SAW] bolt, water, crescent, flamethrower: work/audit/compare/source-target.png · [RAN] all 53 components, tests/v2-source-target · 2026-12-23
- [x] Target on top of Source: fire jets, gusts and the flamethrower still play (they used to fail) · [SAW] flamethrower · [RAN] all 53 components · 2026-12-23
- [x] Moving Target farther at a set speed lengthens the effect so the hit is not cut off (editor and AI tools; undo works) · [RAN] clicked through, 120 to 182 ticks · 2026-12-23
- [x] Remove an extra anchor (x in the Anchors list; refused while in use) + AI tools vfx_remove_anchor, vfx_set_component_anchor · [RAN] clicked through + tool run · 2026-12-23
- [x] Path Follower added but not connected yet: the effect keeps playing (the compile used to crash) · [SAW] added one in the editor · [RAN] test · 2026-12-23
- [x] Graph compilers split into small files: same output as before · [RAN] every component and example, all 4 exporters, 1,618 test effects, thousands of random ones; render smoke · 2026-12-23
- [ ] Source/Target fixes seen in an exported effect · [PROXY] exports use the same compiled effect, not opened in an engine · 2026-12-23
- [ ] BACKLOG Aim at a moving target in game: only the Roblox player can; Unity, Unreal and Godot play the direction they were exported with · 2026-12-23
- [ ] Roblox: draw order, inherited speed, trail fade, camera shake, no leftover ScreenGui after a flash · [PROXY] tests only, not opened in Studio · 2026-12-23
- [ ] Camera shake in exports (Godot, Unity, Roblox) · [PROXY] tests only, not seen in motion · 2026-12-23
- [ ] Your own imported textures arrive in Unity, Unreal and Godot exports · [PROXY] package contents tested, not opened in an engine · 2026-12-23
- [ ] BACKLOG Slash crescent cannot be duplicated in one effect (1034 connections, the limit is 1024) · 2026-12-23

## 3D objects on paths, paper and cloth (2026-12-24)

- [x] Godot export of 3D objects on paths, pictures, paper and flag, 8 scenes · [SAW] beside the editor · 2026-12-24
- [x] Editor: 3D objects ride paths, wear pictures, bend like paper or cloth · [SAW] paper and imported lantern on a path · 2026-12-24
- [x] Unity export of the same 8 scenes, shape and motion; lit colours are paler than the editor · [SAW] work/clips/strips/unity-a.png, unity-b.png · 2026-12-24
- [x] Unreal export of 3D objects on paths: paper, pictures, colours, imported lantern, the right way out · [SAW] zoomed, work/clips/strips/z.png · 2026-12-24 (an earlier tick was wrong: they showed their inside)
- [ ] Roblox export of bending sheets as strips · numbers tested only, never seen in Roblox
- [x] Bend over time: a sheet starts flat and bends as the wind takes it, editor, Unreal, Unity and Godot · [SAW] work/clips/strips/bend.png, bend-unity.png, bend-unreal.png · 2026-12-24
- [ ] Bend over time in Roblox · numbers tested only, never seen in Roblox
- [x] Imported 3D model with its own picture and colours flies along a path, editor and Godot · [SAW] work/clips/strips/model.png · 2026-12-24
- [x] The same imported model in Unity · [SAW] work/clips/strips/unity-a.png · 2026-12-24
- [ ] BACKLOG Imported models with see-through pictures (cut-out leaves) draw those parts black, or solid in Unity · found by reading the code · 2026-12-24
- [x] Moving points work as aim, force centre and path ends, editor and Godot · [SAW] pull-moving, aim-moving, watch-moving · 2026-12-24
- [x] Repeating schedules restart everything they drive, editor and Godot · [SAW] repeat-flight, repeat-rings · 2026-12-24
- [x] A swarm of particles follows a path (Path flow), editor and Godot · [SAW] swarm-spiral, swarm-papers, swarm-split · 2026-12-24
- [x] Pictures on trails, and looping pictures on single sprites, editor and Godot · [SAW] trail-picture, trail-picture-swarm, sprite-loop · 2026-12-24
- [x] Swarm on a path, pictures on trails, looping pictures, repeating flight in Unreal · [SAW] work/clips/strips/unreal-b.png · 2026-12-24
- [x] Sparks pulled to, aimed at or from a moving point in Unreal · [SAW] unreal-c.png, unreal-d.png · 2026-12-24
- [x] Forces that switch on or change halfway, editor, Godot, Unity and Unreal · [SAW] force-time in godot-e.png, unity-d.png, unreal-d.png · 2026-12-24
- [x] A jet that pulses keeps its separate puffs in Unreal · [SAW] repeat-rings in unreal-d.png · 2026-12-24
- [ ] BACKLOG Unreal: rings show two small breaks · [SAW] repeat-rings in unreal-d.png · 2026-12-24
- [ ] BACKLOG Godot: particles pulled with drag overshoot the moving point a little (Godot slows them linearly) · [SAW] pull-moving in godot-e.png · 2026-12-24
- [ ] BACKLOG Unreal: a flying trail with a picture or a repeating flight stops a little short of its head (one shape per ~4 frames, limit 24) · [SAW] · 2026-12-24
- [x] Moving points, repeating schedules, swarm on a path, pictures on trails and looping pictures in Unity · [SAW] unity-a.png, unity-b.png, unity-d.png · 2026-12-24
- [ ] The same five in Roblox · numbers tested only, never seen in Roblox

## Community library (2026-12-24)

- [x] Share button and Community tab are on the live site · [RAN] headless browser on demo.xpo.dev, tab says it is empty · 2026-12-24
- [x] Community tab: moving previews, search, "Use this" opens the effect · [SAW] practice library, work/clips/ui/tab.png, use.png · 2026-12-24
- [x] Share button: preview, terms, file saved, GitHub page filled in · [SAW] work/clips/ui/share-form.png, share.png · 2026-12-24
- [x] A link to a shared effect opens it, after asking · [RAN] headless browser · 2026-12-24
- [x] Community tab and Share dialog on a phone · [SAW] work/clips/strips/ui-phone.png · 2026-12-24
- [ ] Check, approve, refuse, remove · tested here (npm test), never run on GitHub
- [x] AI agents: prepare a share file · [RAN] vfx_share_effect, six effects · 2026-12-24
- [ ] AI agents: list and open shared effects · untested until the library exists on GitHub

## Connect AI: your own AI app works in the browser tab (docs/connect-ai.md), added 2026-12-24
- [x] An AI app opens the editor by itself, builds, recolours, looks, undoes, exports (Roblox, Godot, Unity, Unreal, pack, sprite sheet) and imports a picture · [RAN] node tools/connect-ai-check.mjs, production build installed by npx + [SAW] blue fireball in the tab · 2026-12-24
- [x] Reloading the tab reconnects; a hidden tab still renders (first look 4-14 s on a busy PC) · [RAN] same check · 2026-12-24
- [x] Connect AI window on desktop and phone, and the notice when the browser refuses · [SAW] headless Chrome · 2026-12-24
- [x] Browser question "reach apps on this computer": refused shows the notice, allowed + Try again connects · [RAN] headless Chrome with the page treated as public · 2026-12-24
- [x] Claude Code install line in PowerShell 7, Windows PowerShell, cmd and Git Bash · [RAN] claude mcp add + claude mcp list says Connected · 2026-12-24
- [ ] A real AI (Claude) builds an effect through it · untested (Claude Code login on this PC had expired)
- [ ] Claude Desktop file, Cursor, VS Code and Codex buttons · untested in those apps (file passes the official validator; Codex accepts the line)
- [x] On the live site, helper installed from it by npx; browser question refused, then allowed · [RAN] node tools/connect-ai-check.mjs https://demo.xpo.dev/avi/vfx-tool/index.html https://demo.xpo.dev/avi/vfx-tool/mcp.tgz · 2026-12-25

## Getting found (2026-12-25)
- [x] First visit opens the Paper spell already playing, tour card beside it, desktop and phone · [SAW] headless Chrome, production build · 2026-12-25
- [x] Library cards show moving pictures of all 53 effects · [SAW] contact sheet and editor · 2026-12-25
- [x] Pressing a picture, or a `?preset=<id>` link, opens the effect and it keeps playing · [RAN] headless Chrome (sound not heard) · 2026-12-25
- [x] Site pages: all effects, Roblox, Unity, Godot, Unreal, AI apps; every link and picture loads, fits a phone · [SAW] three pages, [RAN] all six · 2026-12-25
- [x] Share picture (og-image.png) shows the Paper spell · [SAW] · 2026-12-25
- [x] Search box on the all-effects page · [RAN] headless Chrome: fire, two words, nonsense, cleared · 2026-12-25
- [x] Live: opening effect, `?preset=` link, effects page with search, six pages, GitHub page with pictures · [SAW] demo.xpo.dev and github.com · 2026-12-25
- [ ] New pages listed by Google and Bing · Bing told 2026-12-25 ([RAN] IndexNow answered 202, received); Google Search Console took the sitemap, 7 pages discovered (user, 2026-12-25); not seen in results yet, look again 2027-01-08
- [x] Support button (Ko-fi): editor top bar, File menu on phones, site pages, GitHub page · [SAW] headless Chrome · live, pressed on demo.xpo.dev [RAN] · 2026-12-25
- [x] GitHub's own Sponsor button, links to Ko-fi · [SAW] github.com, signed out · 2026-12-25
- [ ] The Ko-fi page can take a tip · [SAW] tip form with one time and monthly, $5 · 2026-12-25 · no payment made yet
- [x] GitHub description and topics corrected · [RAN] read back from GitHub · 2026-12-25
- [x] New name VFX Oven (was VFX Kiln, VFX Studio): editor, tour, site pages, share picture, GitHub page, AI helper · [SAW] production build, [RAN] tools/connect-ai-check.mjs all passed · 2026-12-25
- [ ] Unity menu now says Tools > VFX Oven, Unreal plugin shows VFX Oven Importer · not opened in Unity or Unreal
- [x] Comparison page (EmberGen, Blender), desktop and phone · [SAW] headless Chrome · 2026-12-25 · live, [RAN] every page read back
- [x] Transparent PNG sequence laid over other footage (bright photo, dark game scene) · [SAW] ffmpeg overlay, fireball 1920x1080 and lightning 1280x720 · 2026-12-25
- [ ] The same in After Effects, Premiere Pro or DaVinci Resolve itself · untested (none installed here); steps on the page come from Adobe's help and user guides
- [x] Page for video editors, desktop and phone · [SAW] headless Chrome · 2026-12-25
- [ ] ChatGPT plugin directory · needs a small public server (or OpenAI's approval for a desktop-only plugin) and the owner's identity check
- [ ] Posts (drafts: work/launch/posts.md) · owner posts them
- [ ] MCP registry listing · needs a GitHub release with vfx-studio.mcpb and the owner's sign-in

## Roblox export looks (2026-12-25, reported by the owner: exports look bad at times, icicles most of all)
Evidence: `node tools/roblox-film/run.mjs <clips.json>` films the export in Studio beside the editor (work/roblox-film/lab1-lab8).
- [x] Ice keeps its shape (was half as wide), facets, pale colour and glow, in daylight, on grass and in the dark · [SAW] frost nova, ice eruption, ice shards · 2026-12-25
- [x] Rings fade out and join without teeth · [SAW] frost nova, water ripples · 2026-12-25
- [x] Sprites are as wide as in the editor (were 2x) · [SAW] frost nova mist, fireball, flamethrower, poison, earth · 2026-12-25
- [x] Mist and glows are not cut in a straight line at the floor · [SAW] frost nova, fireball, energy bolt · 2026-12-25
- [x] Ribbons in the air curve without kinks or notches · [SAW] water stream, wind whirl; lightning keeps its kinks · 2026-12-25
- [x] Water foam lies flat · [SAW] water stream · 2026-12-25
- [x] Ribbons played from a server Script look like the client's · [SAW] 12 ribbon effects, hunt.mjs --server · 2026-12-26
- [x] Icicles have the editor's blue (the glow over them had turned them turquoise) · [SAW] ice eruption, cluster, fan, shards, ice spikes · 2026-12-26
- [x] Slashes keep a thin blue tail (ended in a white block) · [SAW] slash crescent · 2026-12-26
- [x] Straight beams and light rays end in points · [SAW] helix beam, light blessing · 2026-12-26
- [x] Big rings are round and stay on their spot · [SAW] arcane nova · 2026-12-26
- [x] A charge's halo grows with its core; dark crystals keep their facets · [SAW] arcane charge, fire charge, shadow spikes · 2026-12-26
- [x] Sparks, smoke, clouds and tornadoes move and shine about as in the editor (Roblox scatters them its own way) · [SAW] library and packs · 2026-12-26
- [x] 3D objects without a halo of their own, burning edges glow · [SAW] prop mesh, mesh dissolve · 2026-12-26
- [x] Every play option (again, scaled, moved, turned, recoloured, aimed, looped, low frame rate, stopped, cloned) · [RAN] fuzz.mjs on 181 effects, 0 faults · 2026-12-26
- [x] All 53 library, 50 pack and 78 feature effects filmed beside the editor · [RAN] hunt.mjs, no script errors; most flags are Roblox's own random scatter · 2026-12-26
- [x] Looping has no gap; `color` tints an all-white effect · [RAN] fuzz.mjs · 2026-12-26
- [ ] The ice glow recolours with `color` / `hueShift` · [RAN] hue checked by fuzz.mjs, not seen
- [ ] BACKLOG Fireball's flame trail breaks into clumps when Roblox runs at a low frame rate · [SAW] 2 of 4 films · 2026-12-25
- [ ] BACKLOG Pictures not uploaded to Roblox yet use a stand-in: fireball explosion, simulated flame, ring cell, cloth weave · needs the owner's OK to upload
- [ ] BACKLOG Imported 3D models show as a plain box until the user uploads the mesh; particles pass through the ground instead of bouncing · [SAW] · 2026-12-26
