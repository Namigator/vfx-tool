// Names of the included 3D meshes (geometry: render/builtinMeshes.ts). Apart from it so the node registry stays free of three.js.
export const BUILTIN_MESHES = ['shard', 'rock-a', 'rock-b', 'rock-c', 'orb', 'cone', 'crystal', 'crystal-b', 'cylinder', 'box', 'plane', 'sheet'] as const;
export type BuiltinMesh = typeof BUILTIN_MESHES[number];
