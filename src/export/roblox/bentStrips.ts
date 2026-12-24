// Paper and cloth for Roblox, whose Parts cannot bend: a bent piece becomes a row of thin straight strips laid along its
// curve, each a Part of its own. In: one baked piece and its bend. Out: where each strip is at a tick, in editor metres.
import type { Vec3 } from '../../model/types.ts';
import { bendPhase, bendPoint, type MeshBend } from '../../render/meshBend.ts';
import { qFromAxes, qMul, type Quat } from '../../runtime/meshPose.ts';
import { rotate, unit } from '../../runtime/rotate.ts';
import type { PieceFrame } from '../pieces.ts';

export type StripPose = { centre: Vec3; rot: Quat; size: Vec3 };

/** The bend with its roll turned to run along or across the sheet: strips cannot follow a diagonal one. */
export function squareRoll(b: MeshBend): MeshBend {
  return { ...b, angle: Math.abs(Math.sin(b.angle)) > Math.SQRT1_2 ? Math.PI / 2 : 0 };
}

/** `ext` = the shape's width, length and depth at size 1 (length stretch included), `overlap` hides gaps between strips. */
export function stripPose(f: PieceFrame, hash: number, bend: MeshBend, ext: Vec3, index: number, strips: number, thickness: number, overlap = 1.06): StripPose {
  const alongX = Math.abs(Math.sin(bend.angle)) > 0.5, dir: Vec3 = alongX ? [1, 0, 0] : [0, 1, 0], side: Vec3 = alongX ? [0, -1, 0] : [1, 0, 0];
  const length = alongX ? ext[0] : ext[1], width = alongX ? ext[1] : ext[0], phase = bendPhase(hash), seconds = f.tick / 60;
  const at = (k: number): Vec3 => { const s = (k / strips - 0.5) * length; return bendPoint(bend, ext[1] / ext[0], phase, seconds, [(dir[0] * s) / ext[0], (dir[1] * s) / ext[0], 0], [0, 0, 1], f.bent).p; };
  const a = at(index), b = at(index + 1), chord: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(chord[0], chord[1], chord[2]), t = unit(chord) ?? dir;
  const normal: Vec3 = [side[1] * t[2] - side[2] * t[1], side[2] * t[0] - side[0] * t[2], side[0] * t[1] - side[1] * t[0]];
  const k = f.size * ext[0], mid = rotate(f.rot, [((a[0] + b[0]) / 2) * k, ((a[1] + b[1]) / 2) * k, ((a[2] + b[2]) / 2) * k]);
  return {
    centre: [f.pos[0] + mid[0], f.pos[1] + mid[1], f.pos[2] + mid[2]], rot: qMul(f.rot, qFromAxes(t, normal)),
    size: [width * f.size, l * k * overlap, Math.max(thickness, ext[2] * f.size)],
  };
}
