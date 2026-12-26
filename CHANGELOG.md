# Changelog

## 0.1.0 (first public release, not tagged yet)

DRAFT (P-09), 2026-11-01. The version number and release date are set when the owner tags the release.

### Editor
- Ten elements (fire, lightning, water, ice, earth, wind, poison, shadow, light, energy): 53 ready-made components and
  ready-made presets, each with a few knobs, colour pickers and keyframes.
- Node graph underneath for full control: groups, breadcrumbs, keyboard shortcuts, curve and gradient editors, and
  compact cards when zoomed out on big graphs.
- Deterministic 60 Hz simulation with a Three.js preview (glow, ribbons and beams, meshes, lights, dissolve).
- Timeline: play, scrub, step, and per-component start times and events.
- Layered effect sounds in the editor (208 CC0 samples).
- 3D objects can ride a path, wear a picture and bend like paper or cloth, more or less over time; a swarm of particles can follow a path (Path flow).
- Attraction, swirl, aims, lights and trails can hang on a moving point; repeating Schedules restart everything they drive.
- Pictures along trails; single sprites can loop an animated picture at their own speed.
- Projects autosave in the browser; save and open `.json`, import your own images, meshes and sounds.
- Optional AI assistant using your own provider and key, or a model on your own computer.
- Connect AI: your own AI app (Claude, Cursor, VS Code, Codex and others) builds in the open tab by MCP while you watch.
- In-editor Feedback form.
- The first visit opens an effect that is already playing (Paper spell), and the tour starts from it.
- Library cards show a moving picture of every effect; `?preset=<id>` links open one directly.
- Website pages for each engine, for AI apps, and a searchable gallery of all effects.
- A page on using effects in After Effects, Premiere Pro and DaVinci Resolve, and the export window names them.
- The tool is now called VFX Oven (was VFX Studio). Saved projects, files and installed helpers keep working.
- Support button that opens the maker's Ko-fi page.
- Community library: share an effect with the Share button, and open effects other people shared, with moving previews.

### Export
- Portable `.vfxpack`; sprite sheets, PNG sequences, GIF, MP4/WebM.
- Roblox: a model plus the `EffectPlayer` module (`play(model, nil, { source, target, speed, scale })`).
- Roblox looks much closer to the editor: ice keeps its shape and glow, sprites have the right size, rings fade and join
  without teeth, ribbons curve smoothly, and the floor no longer cuts mist and glows. Export your effects again to get this.
- Roblox: sparks and smoke without a picture show (they were nearly invisible), faint sparks, glows and fades are as bright
  as in the editor, and smoke, clouds, tornadoes and gathering sparks move like they do there.
- Roblox: sparks keep their tails, dark smoke keeps its coloured glow, bright trails and spark bursts get their bloom, 3D
  objects have the editor's colours (some came out white or pink), many glowing puffs no longer add up to flat white, and
  curved ribbons need about a fifth of the Beams. Big rings are round, stay on their spot, and a charge's glow grows with it.
- Roblox: fast slashes keep their thin blue tails (they ended in a white block), and straight beams and light rays end in
  points as in the editor.
- Roblox player: looping has no gap, the effect follows its moving or resized model, `color` tints all-white effects, and a
  second play of the same model replaces the first.
- Unreal Engine 5: Niagara through the bundled VfxStudioImporter plugin.
- Godot 4: a `.tscn` scene with particles, an AnimationPlayer and baked beams.
- Unity 6: a prefab through the bundled importer (built-in pipeline and URP).
- Engine exports keep the editor's draw order, every burst, changing spawn rates, light flicker, camera shake (Roblox,
  Godot, Unity) and your own imported textures (Unreal, Godot, Unity).
- Effects keep their shape whichever way the Target is, and still play when Target sits on Source. Components already in a saved
  effect keep the old behaviour; insert them again to get this.
- Adding a Path Follower no longer stops the effect while it is not connected yet.
- Moving the Target farther at a set speed lengthens the effect; extra anchors can be removed.
- Unreal: heavy effects (lightning, lances, slash crescent, water, wind) stay within 50 Niagara emitters, and `-Replace` imports
  a newer export over an older one.
- Unreal: pull, swirl, forces and spawn rates that change over time follow the editor exactly; 3D objects face the right way out.
- Godot: swirl works (it pushed particles to one side).
- Every engine package includes a `report.md` listing what it approximates or leaves out.

### For AI agents
- MCP server whose `vfx_*` tools mirror every editor action and render frames headlessly, plus a written guide.

### Known limits
- Engine exports and video carry no sound.
- The preview simulates in world space only.
- Unity: no bloom in the built-in pipeline, and URP sprites are dimmer than in the editor.
- Some effect sounds still need better picks.
- Very large graphs (200+ nodes) respond to clicks in about 0.1 s.
