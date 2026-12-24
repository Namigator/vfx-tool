// Draws an effect's baked 3D objects (VfxBodyData): one pooled MeshRenderer per live piece, placed from its track at the
// effect's (fractional) tick. Bent pieces own their mesh and are reshaped every frame; the others share one.
using System.Collections.Generic;
using UnityEngine;

namespace VfxStudio
{
    public class VfxBodies
    {
        class Shape { public Mesh mesh; public Vector3[] points, normals; }
        class Slot { public GameObject go; public MeshRenderer renderer; public Mesh own; public Vector3[] points, normals; }

        readonly VfxEffectData _data;
        readonly Transform _root;
        readonly Material[] _materials;
        readonly Shape[] _shapes;
        readonly List<Slot>[] _pools;
        readonly MaterialPropertyBlock _look = new MaterialPropertyBlock();
        static readonly int Color1 = Shader.PropertyToID("_Color"), Color2 = Shader.PropertyToID("_BaseColor"), Glow = Shader.PropertyToID("_EmissionColor"),
            St1 = Shader.PropertyToID("_MainTex_ST"), St2 = Shader.PropertyToID("_BaseMap_ST");

        /// <summary>`materials`: one per baked layer, in export order.</summary>
        public VfxBodies(VfxEffectData data, Transform parent, Material[] materials)
        {
            _data = data; _materials = materials;
            var old = parent.Find("3D objects");
            if (old) { if (Application.isPlaying) Object.Destroy(old.gameObject); else Object.DestroyImmediate(old.gameObject); }
            _root = new GameObject("3D objects") { hideFlags = HideFlags.DontSave }.transform;
            _root.SetParent(parent, false);
            _shapes = new Shape[data.bodies.Length]; _pools = new List<Slot>[data.bodies.Length];
            for (int i = 0; i < _pools.Length; i++) { _shapes[i] = Build(data.bodies[i]); _pools[i] = new List<Slot>(); }
        }

        static Shape Build(VfxBodyData b)
        {
            int n = b.vertices.Length / 3;
            var s = new Shape { points = new Vector3[n], normals = new Vector3[n] };
            var uv = new Vector2[n]; var colors = new Color[n];
            bool tinted = b.colors != null && b.colors.Length >= n * 3, linear = QualitySettings.activeColorSpace == ColorSpace.Linear;
            for (int i = 0; i < n; i++)
            {
                s.points[i] = VfxEffectData.V(b.vertices, i); s.normals[i] = VfxEffectData.V(b.normals, i);
                uv[i] = new Vector2(b.uvs[i * 2], b.uvs[i * 2 + 1]);
                var c = tinted ? new Color(b.colors[i * 3], b.colors[i * 3 + 1], b.colors[i * 3 + 2]) : Color.white;
                colors[i] = linear ? c : c.gamma;
            }
            s.mesh = new Mesh { name = b.name, hideFlags = HideFlags.DontSave };
            if (n > 65535) s.mesh.indexFormat = UnityEngine.Rendering.IndexFormat.UInt32;
            s.mesh.vertices = s.points; s.mesh.normals = s.normals; s.mesh.uv = uv; s.mesh.colors = colors; s.mesh.triangles = b.triangles;
            s.mesh.RecalculateBounds();
            return s;
        }

        public void Hide() { foreach (var pool in _pools) foreach (var s in pool) if (s.go) s.go.SetActive(false); }

        public void Draw(float tick)
        {
            float seconds = tick / _data.ticksPerSecond;
            for (int i = 0; i < _pools.Length; i++)
            {
                var b = _data.bodies[i]; int used = 0;
                foreach (var piece in b.pieces)
                {
                    if (tick < piece.start || tick >= piece.end) continue;
                    if (used == _pools[i].Count) _pools[i].Add(NewSlot(i));
                    Place(_pools[i][used++], i, piece, tick, seconds);
                }
                for (int k = used; k < _pools[i].Count; k++) if (_pools[i][k].go) _pools[i][k].go.SetActive(false);
            }
        }

        Slot NewSlot(int layer)
        {
            var b = _data.bodies[layer]; var shape = _shapes[layer];
            var go = new GameObject(b.name) { hideFlags = HideFlags.DontSave };
            go.transform.SetParent(_root, false);
            var s = new Slot { go = go, renderer = go.AddComponent<MeshRenderer>() };
            if (b.Bends)
            {
                s.own = Object.Instantiate(shape.mesh); s.own.hideFlags = HideFlags.DontSave; s.own.MarkDynamic();
                // Room for any bend: a shape never reaches further than its own length.
                s.own.bounds = new Bounds(Vector3.zero, Vector3.one * (2f + 2f * b.aspect));
                s.points = new Vector3[shape.points.Length]; s.normals = new Vector3[shape.points.Length];
            }
            go.AddComponent<MeshFilter>().sharedMesh = b.Bends ? s.own : shape.mesh;
            s.renderer.sharedMaterial = layer < _materials.Length ? _materials[layer] : null;
            s.renderer.sortingOrder = b.order;
            if (b.blend != "opaque" && b.blend != "cutout") s.renderer.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
            return s;
        }

        void Place(Slot s, int layer, VfxBodyPiece piece, float tick, float seconds)
        {
            const int F = VfxBodyData.Frame;
            var b = _data.bodies[layer]; var f = piece.frames; int last = f.Length - F, a = 0;
            while (a + F < last && f[a + F] <= tick) a += F;
            int c = Mathf.Min(a + F, last);
            float u = Mathf.Clamp01((tick - f[a]) / Mathf.Max(0.001f, f[c] - f[a]));
            float Mix(int k) => Mathf.Lerp(f[a + k], f[c + k], u);
            var t = s.go.transform;
            t.localPosition = new Vector3(Mix(1), Mix(2), Mix(3));
            t.localRotation = Quaternion.Slerp(new Quaternion(f[a + 4], f[a + 5], f[a + 6], f[a + 7]), new Quaternion(f[c + 4], f[c + 5], f[c + 6], f[c + 7]), u);
            t.localScale = Vector3.one * Mathf.Max(0.0001f, Mix(8));
            if (b.Bends)
            {
                var shape = _shapes[layer];
                VfxBend.Apply(b.bend, b.aspect, piece.phase, seconds, shape.points, shape.normals, s.points, s.normals, Mix(14));
                s.own.vertices = s.points; s.own.normals = s.normals;
            }

            // As vectors, already in the project's colour space: property blocks do not tell HDR colours apart.
            var tint = new Color(Mix(9), Mix(10), Mix(11)); bool linear = QualitySettings.activeColorSpace == ColorSpace.Linear;
            float gain = b.lit ? 1f : 1f + b.emission; var lin = tint.linear;
            Vector4 Out(Color light, float k, float alpha) { var o = new Color(light.r * k, light.g * k, light.b * k); if (!linear) o = o.gamma; return new Vector4(o.r, o.g, o.b, alpha); }
            var color = Out(lin, gain, Mix(12));
            _look.Clear();
            _look.SetVector(Color1, color); _look.SetVector(Color2, color); _look.SetVector(Glow, Out(lin, b.lit ? b.emission : 0f, 1f));
            var st = new Vector4(1f, 1f, 0f, 0f);
            if (b.repeats) { if (b.scroll != null && b.scroll.Length > 1) st = new Vector4(1f, 1f, Mathf.Repeat(b.scroll[0] * seconds, 1f), Mathf.Repeat(b.scroll[1] * seconds, 1f)); }
            else
            {
                int cell = Mathf.RoundToInt(f[a + 13]);
                st = new Vector4(1f / b.columns, 1f / b.rows, cell % b.columns / (float)b.columns, (b.rows - 1 - cell / b.columns) / (float)b.rows);
            }
            _look.SetVector(St1, st); _look.SetVector(St2, st);
            s.renderer.SetPropertyBlock(_look);
            s.go.SetActive(true);
        }
    }
}
