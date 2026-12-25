# VFX Oven: make game effects in your browser

[![Pages of paper spiralling up in golden light, made in VFX Oven](docs/pictures/paper-spell.webp)](https://demo.xpo.dev/avi/vfx-tool/)

### [▶ Open the editor](https://demo.xpo.dev/avi/vfx-tool/) (free, no account, nothing to install)

Start from one of 53 ready-made effects, change its colour, size and speed with a few knobs, and export it to **Roblox**,
**Unity**, **Unreal Engine** or **Godot**, or lay it over a video in
[After Effects and other video editors](https://demo.xpo.dev/avi/vfx-tool/vfx-for-video-editors.html). You can also let your own AI app build it for you.

[![Eight of the ready-made effects: fire, lightning, ice, light, tornado, charge-up, poison and a helix beam](docs/pictures/library.webp)](https://demo.xpo.dev/avi/vfx-tool/effects.html)

[See all 53 effects moving](https://demo.xpo.dev/avi/vfx-tool/effects.html). Each one opens in the editor, already playing.

## One effect, three engines

![One sheet of paper bending as it flies, recorded in Unity, Unreal Engine and Godot side by side](docs/pictures/same-effect-three-engines.webp)

Recorded inside each engine from one VFX Oven effect. How to get yours there:
[Roblox](https://demo.xpo.dev/avi/vfx-tool/roblox-vfx-maker.html) · [Unity](https://demo.xpo.dev/avi/vfx-tool/unity-vfx-maker.html) ·
[Unreal](https://demo.xpo.dev/avi/vfx-tool/unreal-niagara-vfx-maker.html) · [Godot](https://demo.xpo.dev/avi/vfx-tool/godot-vfx-maker.html)

## What is in it

- 53 ready-made components across ten elements (fire, lightning, water, ice, earth, wind, poison, shadow, light,
  energy), each with a few friendly knobs, colour pickers and keyframes.
- A node graph underneath for full control, a deterministic 60 Hz simulation and a Three.js preview with glow.
- Paper, cloth and your own 3D models can fly along paths, bend and wear pictures.
- Exports: portable `.vfxpack`, sprite sheets / transparent PNG sequences / GIF / MP4, and engine packages for Roblox (models
  with an aiming API), Unreal Engine 5 (Niagara, via the bundled importer plugin), Godot 4 (a scene) and Unity 6
  (a prefab, via the bundled importer). Each engine package has a `report.md` listing what it approximates or leaves out.
- Sounds: effects can carry layered sound in the editor (208 CC0 samples included); engine exports and video do not
  include sound yet.
- An MCP server so AI agents can do everything the editor can, with a written guide for them.

## Let your AI make the effect

In Claude Code, run this once and then ask for "a blue fireball in VFX Oven":

```bash
claude mcp add -s user vfx-oven npx https://demo.xpo.dev/avi/vfx-tool/mcp.tgz
```

For Claude Desktop, Cursor, VS Code or Codex, press **Connect AI** in the editor. [How it works](https://demo.xpo.dev/avi/vfx-tool/ai-vfx-mcp.html).

## Run it locally

Node 24+ and pnpm:

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm dev
```

Then open http://127.0.0.1:5174/ in Chrome or Edge (on Windows, `Start-VFX.cmd` does both steps).

```bash
pnpm test      # all tests
pnpm build     # production build -> dist/ (serve it over HTTP, any sub-folder works)
pnpm guide     # regenerate the AI guide's reference pages
```

## Using it

Open the **Library**, pick a preset or add a component, then turn its knobs under **Controls**. Play, scrub and
step through the timeline; open a component's internals in the graph when the knobs aren't enough. Save as
`.json`, keep projects in the browser, or export. A full map of the editor: [docs/ai-guide/editor.md](docs/ai-guide/editor.md).

## For AI agents (MCP)

**On the website:** press **Connect AI** in the editor. Your own AI app then builds in the open tab while you watch; adding it
takes one line, no account or key. Details: [docs/connect-ai.md](docs/connect-ai.md).

**In this repository:** `.mcp.json` registers the `vfx` MCP server (`mcp/vfx-mcp-reload.mjs`). Its `vfx_*` tools mirror every editor
action (documents, nodes, knobs, components, imports, exports, compile) and can render frames headlessly so an agent
can look at what it built. Start with the guide: [docs/ai-guide/README.md](docs/ai-guide/README.md), also served by
the `vfx_guide` tool. `node mcp/run-steps.mjs <file>` runs a scripted list of tool calls (see `mcp/examples/`).

## Exporting

Step-by-step import guides for every target are in [docs/ai-guide/export.md](docs/ai-guide/export.md):

| Target | You get | Import |
|---|---|---|
| Roblox | a model + `EffectPlayer` module | insert the model; `EffectPlayer.play(model, nil, { source, target, speed, scale })` |
| Unreal Engine 5 | `effect.json` + textures | install `integrations/unreal` (VfxStudioImporter plugin), then import the folder |
| Godot 4 | `.tscn` scene + textures | copy to `res://vfx_studio/<name>/` and instance the scene |
| Unity 6 | `effect.unity.json` + textures | copy `integrations/unity/VfxStudio` into Assets once, then **Tools > VFX Oven > Import Effect...** |

Unity: the built-in pipeline has no bloom, so add Bloom (URP Volume or Post Processing) for the editor's glow.

## Project layout

- `src/model/` document format, validation, knobs, persistence, packs
- `src/graph/` node registry, compilers (particles, paths, audio), components
- `src/runtime/` deterministic particle and path simulation
- `src/render/` preview viewport (particles, ribbons, meshes, lights, glow)
- `src/editor/`, `src/PreviewV2.tsx` the editor UI
- `src/export/` media, Roblox, Unreal, Godot and Unity exporters; `integrations/` the Unreal and Unity importers
- `mcp/` MCP server and examples; `tools/` build tools and generators; `tests/` the test suite
- `docs/ai-guide/` the guide; `docs/references/` the two reference effects the components were tuned against
- `licenses/` third-party licences and the included assets' sources ([licenses/README.md](licenses/README.md)): most sprites
  and all meshes are generated in code; 6 flipbooks and all 208 sounds are CC0, with per-file provenance

## Known limits

- Effect sounds are on their second tuning round; some presets still need better picks.
- The preview simulates in world space only.

## Privacy, licence and support

- Privacy: [PRIVACY.md](PRIVACY.md). Everything stays in your browser except AI-assistant requests, feedback you send and effects you share.
- Licence: proprietary, all rights reserved ([LICENSE.md](LICENSE.md)). Effects you make and export are yours to use in your games.
- Feedback and bug reports: the **Feedback** button in the editor.
- VFX Oven is free. If it saved you time, you can [support it on Ko-fi](https://ko-fi.com/avinadav).
- Shared effects: the **Share** button and the Library's Community tab ([docs/community.md](docs/community.md)).
