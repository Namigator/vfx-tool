// Baked 3D objects of an export (src/export/bodies.ts through unity/bodies.ts in the VFX-Tool repo): things that ride a
// path, bend like paper or cloth, wear a picture, or are imported models. Metres, Unity axes (Z already mirrored).
using System;

namespace VfxStudio
{
    /// <summary>One moving object: `frames` holds VfxBodyData.Frame numbers per moment, blended between moments.</summary>
    [Serializable] public class VfxBodyPiece { public int start, end; public float phase; public float[] frames; }

    [Serializable]
    public class VfxBodyData
    {
        /// <summary>Numbers per frame: tick, position (3), rotation (4), size, colour (3, sRGB), alpha, picture cell, share of the bend (0..1).</summary>
        public const int Frame = 15;

        public string name;
        public int order; // Renderer.sortingOrder: the editor's draw order
        // The shape at drawn proportions; both sides are already in it when both show. colors = linear RGB of an imported model.
        public float[] vertices, normals, uvs, colors;
        public int[] triangles;
        public bool lit;
        public float roughness, metalness, emission, cutoff;
        public string blend; // additive | translucent | opaque | cutout
        public string texture;
        public int columns, rows;
        public bool repeats; // the picture repeats (tiling, scrolling): the importer cuts its cell out
        public float[] scroll; // uv per second
        public float[] bend; // flutter, speed, waves, curl, angle, softness, held edge (0/1); empty = rigid
        public float aspect;
        public VfxBodyPiece[] pieces;
        public bool Bends => bend != null && bend.Length >= 7;
    }
}
