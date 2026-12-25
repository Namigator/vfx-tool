// What the website says next to the editor: one page per thing people search for. Words only; pages.ts knows nothing
// about HTML (render.ts) or files (build.ts). Every claim here has to be true of the shipped tool: the steps and the
// "what changes" lines come from docs/ai-guide/export.md.
export type Page = {
  /** File name on the site, without .html. */
  slug: string;
  title: string;
  description: string;
  heading: string;
  intro: string;
  /** A picture under the intro (from docs/pictures). */
  picture?: { file: string; alt: string; width: number; height: number };
  steps?: { heading: string; items: string[] };
  code?: { heading: string; text: string };
  /** First cell of each row is its label. */
  table?: { heading: string; columns: string[]; rows: string[][]; note: string };
  sections: { heading: string; paragraphs?: string[]; items?: string[] }[];
  questions: { q: string; a: string }[];
  /** Library effects shown on the page: ids, or 'all'. */
  effects: string[] | 'all';
  /** Short name in the links between pages. */
  link: string;
};

const ENGINES_PICTURE = { file: 'same-effect-three-engines.webp', alt: 'One sheet of paper bending as it flies, recorded in Unity, Unreal Engine and Godot side by side', width: 1200, height: 244 };
const FREE = { q: 'Is it free?', a: 'Yes. There is no account, no watermark and no limit on exports. The effects you make are yours to use in your games and videos, also ones you sell.' };
const INSTALL = { q: 'Do I need to install anything?', a: 'No. The editor runs in Chrome or Edge, and your work stays in your browser.' };

export const PAGES: Page[] = [
  {
    slug: 'effects', link: 'All effects',
    title: 'Free game effects you can edit: fire, ice, magic | VFX Oven',
    description: 'Over 50 free game effects: fire, lightning, water, ice, wind, poison, shadow and holy light. Open one in your browser, change it, and export it to Roblox, Unity, Unreal or Godot.',
    heading: 'Free game effects you can open and change',
    intro: 'Press any effect to open it in the editor, already playing. Change its colour, size and speed with a few knobs, then export it to your game.',
    sections: [], effects: 'all', questions: [FREE, { q: 'Can I mix effects?', a: 'Yes. In the Library, open Components and add as many parts as you like to one effect, for example a lightning strike with an ice eruption where it lands.' }],
  },
  {
    slug: 'roblox-vfx-maker', link: 'Roblox',
    title: 'Free Roblox VFX maker in your browser | VFX Oven',
    description: 'Make Roblox spells, fire, lightning and hit effects in your browser. Export a ready model with native ParticleEmitters, Beams, Trails and a one-line play script. Free.',
    heading: 'Make Roblox effects in your browser',
    intro: 'Build the effect here, export one file, and play it in your game with one line of Luau. It uses Roblox\'s own particles, beams, trails and lights, so there is no plugin to install.',
    steps: { heading: 'From here to Roblox Studio', items: ['Open an effect below and change it with the knobs.', 'Press Export, then Export Roblox. You get one .rbxmx file and a short report.', 'In Roblox Studio, right-click Workspace, choose Insert from File and pick the file.', 'Turn on the model\'s Demo script and press Play to see it, or call it from your own script.'] },
    code: { heading: 'Play it at a target', text: 'local EffectPlayer = require(model.EffectPlayer)\n\nEffectPlayer.play(model, nil, {\n    source = caster.HumanoidRootPart.Position,\n    target = mouseHit,\n    speed = 60, -- studs per second\n    color = Color3.fromRGB(80, 200, 255),\n})' },
    sections: [
      { heading: 'What you can do from your script', items: ['Aim it from the caster to any point, and follow a moving target with setTarget.', 'Change its speed, size and colour each time you play it.', 'Call hit() when the shot really lands, and the impact plays there.'] },
      { heading: 'Good to know', paragraphs: ['Roblox only shows pictures that were uploaded to Roblox. Until you upload an effect\'s pictures, it uses Roblox\'s built-in fire, smoke and sparkle pictures instead. Swirls, wind noise and bouncing are left out, because Roblox particles cannot do them. The report lists what changed in your effect.'] },
    ],
    questions: [FREE, { q: 'Do I need a plugin in Roblox Studio?', a: 'No. The export is a normal Roblox model with a ModuleScript that plays it.' }, { q: 'Can the effect follow a moving player?', a: 'Yes. Keep the handle that play() returns and call setTarget with the new position.' }],
    effects: ['fire-jet', 'lightning-strike', 'ice-eruption', 'light-blessing', 'fireball', 'wind-whirl', 'earth-upheaval', 'slash-crescent'],
  },
  {
    slug: 'unity-vfx-maker', link: 'Unity', picture: ENGINES_PICTURE,
    title: 'Free Unity VFX maker: spells and particle effects | VFX Oven',
    description: 'Make game effects for Unity in your browser and import them as a prefab with real Particle Systems, lights and beams. Free, no account.',
    heading: 'Make Unity effects in your browser',
    intro: 'Build a spell, a hit or a flame here, and import it into Unity 6 as a prefab made of normal Particle Systems, lights and beams that you can keep editing.',
    steps: { heading: 'From here to Unity', items: ['Open an effect below and change it with the knobs.', 'Press Export, then Export Unity, and unpack the .zip.', 'Copy integrations/unity/VfxStudio from the GitHub page into your Assets folder. You only do this once.', 'Copy the unpacked effect into Assets too.', 'Choose Tools > VFX Oven > Import Effect... and pick effect.unity.json.'] },
    sections: [
      { heading: 'What arrives in Unity', items: ['One prefab with a Particle System per emitter.', 'Size, colour and opacity over life, bursts and timing are exact.', 'Lightning, water streams and rings, drawn frame by frame.', 'Paper, cloth and 3D objects that fly along a path.'] },
      { heading: 'Good to know', paragraphs: ['Unity\'s built-in pipeline has no glow of its own. Add Bloom (a URP Volume or Post Processing) to match what you see in the editor. The report in the package lists what was changed or left out.'] },
    ],
    questions: [FREE, { q: 'Which Unity version does it need?', a: 'Unity 6. Both the built-in pipeline and URP work.' }, { q: 'Is this Unity\'s VFX Graph?', a: 'No. It imports as normal Particle Systems, so it needs no extra package.' }],
    effects: ['fireball', 'lightning-heavy-strike', 'ice-fan', 'holy-light', 'water-stream', 'poison-pool', 'charge-up', 'rock-burst'],
  },
  {
    slug: 'godot-vfx-maker', link: 'Godot', picture: ENGINES_PICTURE,
    title: 'Free Godot 4 VFX maker: particle effects as a scene | VFX Oven',
    description: 'Make 3D effects for Godot 4 in your browser: fire, lightning, ice, magic. Export a ready .tscn scene with GPUParticles3D and an AnimationPlayer. Free.',
    heading: 'Make Godot 4 effects in your browser',
    intro: 'Export a normal Godot scene: GPUParticles3D for the particles, lights, and an AnimationPlayer that runs the timing. No addon is needed.',
    steps: { heading: 'From here to Godot', items: ['Open an effect below and change it with the knobs.', 'Press Export, then Export Godot, and unpack the .zip.', 'Copy the folder into your project as res://vfx_studio/<name>/.', 'Add the .tscn scene where the effect should start. It plays once by itself.'] },
    code: { heading: 'Play it again', text: '$AnimationPlayer.play("play")' },
    sections: [
      { heading: 'What arrives in Godot', items: ['Size, colour and opacity over life are exact.', 'Lightning, water streams and rings, drawn frame by frame by a small script in the folder.', 'Paper, cloth and 3D objects that fly along a path.', 'Camera shake and screen flash, if the effect has them.'] },
      { heading: 'Good to know', paragraphs: ['When you export a game with beams or lightning in it, add *.json to the export filter so their data comes along. The report in the package lists what was changed or left out.'] },
    ],
    questions: [FREE, { q: 'Which Godot version does it need?', a: 'Godot 4.' }, INSTALL],
    effects: ['flamethrower', 'arc-beam', 'ice-cluster', 'light-pulse', 'water-broad', 'tornado', 'shadow-vortex', 'spark-burst'],
  },
  {
    slug: 'unreal-niagara-vfx-maker', link: 'Unreal', picture: ENGINES_PICTURE,
    title: 'Free Niagara effect maker for Unreal Engine 5 | VFX Oven',
    description: 'Make spells, fire and lightning in your browser and import them into Unreal Engine 5 as a Niagara System you can keep editing. Free, no account.',
    heading: 'Make Unreal Engine effects in your browser',
    intro: 'Build the effect here with a few knobs, then import it into Unreal Engine 5 as a normal Niagara System with one emitter per part.',
    steps: { heading: 'From here to Unreal', items: ['Open an effect below and change it with the knobs.', 'Press Export, then Export Unreal, and unpack the .zip.', 'Copy integrations/unreal/VfxStudioImporter from the GitHub page into your project\'s Plugins folder. You only do this once, and Unreal compiles it.', 'Import the unpacked folder from Unreal\'s Python console with the line below.', 'Drag the new Niagara System into your level.'] },
    code: { heading: 'Import it (Unreal\'s Python console)', text: 'unreal.VfxNiagaraImporter.import_package("C:/path/to/effect", "/Game/VFXStudio/MyEffect")' },
    sections: [
      { heading: 'What arrives in Unreal', items: ['One Niagara System with an emitter per part, and materials for them.', 'Size, colour and opacity over life, bursts and timing are exact.', 'Swirls and pulls use the editor\'s own formula.', 'Lightning, streams and rings arrive as ready shapes.'] },
      { heading: 'Good to know', paragraphs: ['The importer is a C++ plugin, so your project needs Visual Studio\'s C++ tools once to compile it. Rim glow, distortion and camera shake are left out. The report in the package lists what was changed in your effect.'] },
    ],
    questions: [FREE, { q: 'Can I edit the effect in Niagara afterwards?', a: 'Yes. It is a normal Niagara System. Importing again only replaces it if you ask for that.' }, INSTALL],
    effects: ['flamethrower', 'lightning-strike', 'charge-up', 'earth-heavy', 'energy-orb', 'light-cone', 'helix-beam', 'fire-burst'],
  },
  {
    slug: 'vfx-for-video-editors', link: 'Video',
    picture: { file: 'transparent-frames.webp', alt: 'Three frames of a fireball on a checkerboard, showing that the background is transparent', width: 1200, height: 225 },
    title: 'Free VFX for After Effects, Premiere and Resolve | VFX Oven',
    description: 'Make fire, lightning and magic effects in your browser and lay them over your video in After Effects, Premiere Pro or DaVinci Resolve. Transparent, free, no account.',
    heading: 'Effects for your videos too',
    intro: 'You do not need a game engine. Export any effect as pictures with a transparent background, one per frame, and lay it over your footage in After Effects, Premiere Pro, DaVinci Resolve or any editor that opens PNG sequences.',
    steps: { heading: 'From here to After Effects', items: ['Open an effect below and change it with the knobs.', 'Press Export, then Export media..., and choose PNG sequence with a transparent background.', 'Set the size and frames per second of your video, for example 1920 x 1080 at 30, then export and unpack the .zip.', 'In After Effects choose File > Import > File, pick the first picture and make sure the sequence option is ticked.', 'If it asks about the alpha channel, choose Straight. If the speed is off, set your frame rate under Interpret Footage.', 'Put it on a layer above your footage.'] },
    sections: [
      { heading: 'Other video editors', items: ['Premiere Pro: import only the first picture and tick Image Sequence.', 'DaVinci Resolve: open the unpacked folder on the Media page, where the numbered pictures show up as one clip.', 'No need for transparency? Export an MP4, WebM or GIF with a dark or light background.'] },
      { heading: 'Good to know', paragraphs: ['You get finished frames, up to 4096 pixels wide and 1200 frames long, not After Effects layers. To change the effect, change it here and export again. Sound, camera shake and screen flashes are not in the transparent frames, and glow looks a little different on a very bright background.'] },
    ],
    questions: [FREE, INSTALL, { q: 'Can I choose the camera angle?', a: 'Yes. Turn the 3D view to the angle you want and choose the current view in the export window.' }],
    effects: ['fireball', 'lightning-strike', 'holy-light', 'ice-eruption', 'charge-up', 'water-stream', 'slash-crescent', 'poison-pool'],
  },
  {
    slug: 'ai-vfx-mcp', link: 'With AI',
    title: 'Let Claude or another AI make game effects (MCP) | VFX Oven',
    description: 'Connect Claude, Cursor, VS Code or Codex to a free game effects editor. Ask for an effect and watch the AI build it in your browser, then export it to your game.',
    heading: 'Ask your AI for a game effect',
    intro: 'Your own AI app builds the effect in the open editor while you watch. It can look at what it made, fix it, and export it to Roblox, Unity, Unreal or Godot. Nothing extra to pay and no key to paste.',
    steps: { heading: 'Connect it once', items: ['Open the editor and press Connect AI. It shows the line or button for your AI app.', 'Ask for something, for example: "Make a blue fireball in VFX Oven".', 'The editor opens by itself and the effect appears. If your browser asks whether the site may reach apps on this computer, press Allow.'] },
    code: { heading: 'Claude Code', text: 'claude mcp add -s user vfx-oven npx https://demo.xpo.dev/avi/vfx-tool/mcp.tgz' },
    sections: [
      { heading: 'What the AI can do', items: ['Everything you can: add parts, turn knobs, connect nodes, set keyframes, import pictures and models.', 'Render frames and look at them, so it can see mistakes and fix them.', 'Export to all four engines, or as a sprite sheet, GIF or video.', 'Read a built-in guide on what makes effects look good.'] },
      { heading: 'Good to know', paragraphs: ['Every change the AI makes is one undo step. The connection stays on your own computer. It needs Node.js 20 or newer (not for Claude Desktop) and Chrome, Edge or Firefox.'] },
    ],
    questions: [FREE, { q: 'What is MCP?', a: 'The Model Context Protocol, a common way for AI apps to use other programs. VFX Oven is an MCP server, so any AI app that supports MCP can use it.' }],
    effects: ['fireball', 'arcane-lance', 'ice-eruption', 'light-blessing'],
  },
  {
    // Facts about other tools: read them again on the makers' own pages before changing the date in the note.
    slug: 'vfx-tools-compared', link: 'Compare',
    title: 'VFX Oven vs EmberGen vs Blender for game effects',
    description: 'Which tool should you use for game effects? What VFX Oven, EmberGen and Blender each do best, what they cost, and what you get in Roblox, Unity, Unreal and Godot.',
    heading: 'VFX Oven, EmberGen or Blender?',
    intro: 'They solve different problems. VFX Oven makes ready-to-play spells and hits for your engine. EmberGen simulates realistic fire and smoke. Blender is a complete 3D program.',
    table: {
      heading: 'Side by side', columns: ['', 'VFX Oven', 'EmberGen', 'Blender'],
      rows: [
        ['Best at', 'Spells, hits, beams and particles that play in your engine', 'Realistic fire, smoke and explosions', 'Models, animation and full 3D scenes'],
        ['Price', 'Free', 'Paid: $300 the first year for people and studios under $1 million a year', 'Free'],
        ['Where it runs', 'In your browser, nothing to install', 'A program you install', 'A program you install'],
        ['What you export', 'The engine\'s own particles, beams and lights, or transparent pictures, sprite sheets, GIF and video', 'Flipbooks, picture sequences and VDB volumes', 'Rendered pictures and video, models and animation'],
        ['Roblox', 'A ready model with a play script', 'Flipbook pictures you set up yourself', 'Models, or pictures you set up yourself'],
        ['Changing it later', 'Change colour, size and target while the game runs (Roblox), or edit the emitters in your engine', 'Change the simulation and export again', 'Change the scene and render again'],
      ],
      note: 'Checked on 25 December 2026. Price from jangafx.com. EmberGen and Blender belong to their makers, who have nothing to do with this page.',
    },
    sections: [
      { heading: 'Choose VFX Oven if', items: ['You need a fireball, lightning strike, heal or slash in your game today.', 'You make Roblox games and want an effect you can aim from a script.', 'You want the same effect in more than one engine.', 'You would rather turn a few knobs, or ask an AI, than learn a simulation program.'] },
      { heading: 'Choose EmberGen if', items: ['You need realistic explosions or thick rolling smoke. VFX Oven has no fluid simulation.', 'You need VDB volumes for film or cinematics.'] },
      { heading: 'Choose Blender if', items: ['You need your own 3D models or character animation.', 'You want to render a film or a trailer.'] },
      { heading: 'Use them together', paragraphs: ['A sprite sheet from EmberGen or a GLB model from Blender can be imported into VFX Oven, used in an effect, and exported to your engine.'] },
    ],
    questions: [FREE, { q: 'Is VFX Oven a free alternative to EmberGen?', a: 'For stylised game effects such as spells, hits and beams, yes. For realistic smoke and fire simulation, no: EmberGen does that and VFX Oven does not.' }],
    effects: ['fireball', 'lightning-strike', 'light-blessing', 'slash-crescent'],
  },
];
