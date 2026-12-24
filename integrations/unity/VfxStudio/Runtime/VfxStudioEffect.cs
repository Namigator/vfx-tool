// Plays a VFX Studio effect built by the importer: drives each Particle System's emission rate, bursts and moving
// source tick by tick (60 per second, like the editor), light intensity/position, baked beam geometry through
// pooled LineRenderers, and baked 3D objects (VfxBodies). The Particle Systems keep their own modules (shape, speed, forces, curves over life), so they
// stay editable in the Inspector.
using System.Collections.Generic;
using UnityEngine;

namespace VfxStudio
{
    [DisallowMultipleComponent]
    public class VfxStudioEffect : MonoBehaviour
    {
        [Tooltip("effect.unity.json from the export package.")]
        public TextAsset effectJson;
        [Tooltip("One Particle System per exported emitter, in export order.")]
        public ParticleSystem[] systems = new ParticleSystem[0];
        [Tooltip("One Light per exported light, in export order.")]
        public Light[] lights = new Light[0];
        [Tooltip("Beam materials: per layer (export order) one per sheet cell; ribbonMaterialFirst/Count index into this.")]
        public Material[] ribbonMaterials = new Material[0];
        [HideInInspector] public int[] ribbonMaterialFirst = new int[0];
        [HideInInspector] public int[] ribbonMaterialCount = new int[0];
        [Tooltip("One material per layer of baked 3D objects, in export order.")]
        public Material[] bodyMaterials = new Material[0];
        public bool playOnEnable = true;
        public bool loop;
        [Min(0f)] public float speed = 1f;
        [Tooltip("Camera that shows the effect's screen flashes and shake (empty = Camera.main).")] public Camera flashCamera;
        [Tooltip("Strength of the effect's camera shake (0 = off).")] [Min(0f)] public float cameraShake = 1f;
        [Tooltip("Metres from the effect to the camera: full shake up to X, none from Y on.")] public Vector2 shakeDistance = new Vector2(20f, 60f);

        /// <summary>Our curl noise is an acceleration (m/s²); the Noise module offsets velocity: strength ~ amplitude x this.</summary>
        public const float NoiseStrength = 0.15f;

        VfxEffectData _data;
        Vector3[] _homes = new Vector3[0];
        float _time; int _tick = -1; bool _playing;
        List<LineRenderer>[] _pools;
        VfxBodies _bodies;
        Transform _ribbonRoot;
        MaterialPropertyBlock _mpb;
        static readonly int MainTexSt = Shader.PropertyToID("_MainTex_ST"), BaseMapSt = Shader.PropertyToID("_BaseMap_ST");

        public VfxEffectData Data => _data ??= effectJson ? VfxEffectData.Parse(effectJson.text) : null;
        public float Duration => Data != null ? Data.durationTicks / (float)Data.ticksPerSecond : 0f;
        public bool IsPlaying => _playing;
        /// <summary>The last applied effect tick (-1 before Play).</summary>
        public int Tick => _tick;
        /// <summary>When true (capture tools), nothing advances in Update; call Advance(dt) and the particles are simulated there.</summary>
        public bool ManualSimulation { get; set; }

        void OnEnable() { if (playOnEnable && Application.isPlaying) Play(); }
        void OnDisable() => _shake.Set(null, Vector3.zero, 0f);
        void Clear() { HideRibbons(); _bodies?.Hide(); }

        public void Play()
        {
            if (Data == null) { Debug.LogWarning("[VfxStudio] no effectJson on " + name); return; }
            if (_homes.Length != systems.Length) { _homes = new Vector3[systems.Length]; for (int i = 0; i < systems.Length; i++) if (systems[i]) _homes[i] = systems[i].transform.localPosition; }
            _time = 0f; _tick = -1; _playing = true;
            foreach (var ps in systems) if (ps) { ps.Clear(true); SetRate(ps, 0f); if (!ManualSimulation) ps.Play(true); }
            foreach (var l in lights) if (l) l.intensity = 0f;
            if (_bodies == null && Data.bodies.Length > 0) _bodies = new VfxBodies(Data, transform, bodyMaterials);
            Clear();
            Apply(0, 0f);
        }

        public void Stop(bool clear = false)
        {
            _playing = false;
            foreach (var ps in systems) if (ps) { SetRate(ps, 0f); if (clear) ps.Clear(true); }
            foreach (var l in lights) if (l) l.intensity = 0f;
            Clear();
            _shake.Set(null, Vector3.zero, 0f);
        }

        void Update() { if (!ManualSimulation && _playing) Step(Time.deltaTime * speed, false); }

        /// <summary>Advance by dt seconds and simulate the particles by the same amount (ManualSimulation).</summary>
        public void Advance(float dt) { if (_playing || _tick < 0) Step(dt, true); }

        void Step(float dt, bool simulate)
        {
            var d = Data; if (d == null) return;
            float tps = d.ticksPerSecond;
            // Whole ticks are applied one by one so bursts and rate changes land on their tick; particles simulate in tick slices.
            float target = _time + dt;
            // + 0.01: summed frame times land just under a whole tick (43.9999), which showed trails one frame late.
            while (_playing && Mathf.FloorToInt(target * tps + 0.01f) > _tick)
            {
                int next = _tick + 1;
                float tickTime = next / tps;
                ApplyFields(1f / tps);
                if (simulate && tickTime > _time) { Simulate(tickTime - _time); _time = tickTime; }
                Apply(next, next);
                if (next >= d.durationTicks) { if (loop) { Play(); target -= Duration; } else { _playing = false; foreach (var ps in systems) if (ps) SetRate(ps, 0f); } }
            }
            if (simulate && target > _time) Simulate(target - _time);
            _time = target;
            if (_tick >= 0 && _playing) Move(_time * tps);
            Shake(_playing ? _time * tps : -1f);
        }

        readonly VfxCameraShake _shake = new VfxCameraShake();
        void Shake(float tick)
        {
            var cam = flashCamera ? flashCamera : Camera.main;
            if (!cam || cameraShake <= 0f || !Data.ShakeAt(tick, out var offset, out var roll)) { _shake.Set(null, Vector3.zero, 0f); return; }
            float near = 1f - Mathf.SmoothStep(0f, 1f, Mathf.InverseLerp(shakeDistance.x, shakeDistance.y, Vector3.Distance(cam.transform.position, transform.position)));
            _shake.Set(cam, transform.TransformDirection(offset) * (cameraShake * near), roll * cameraShake * near);
        }

        void Simulate(float dt) { foreach (var ps in systems) if (ps) ps.Simulate(dt, false, false, false); }

        // ---- attraction and swirl, per particle, with the editor's formulas (runtime/particles.ts step) ----
        ParticleSystem.Particle[] _buf;
        void ApplyFields(float dt)
        {
            var d = Data;
            for (int i = 0; i < systems.Length && i < d.emitters.Length; i++)
            {
                var ps = systems[i]; var e = d.emitters[i];
                if (!ps || !e.ExactFields || (!e.hasAttract && !e.hasVortex)) continue;
                int n = ps.particleCount; if (n == 0) continue;
                if (_buf == null || _buf.Length < n) _buf = new ParticleSystem.Particle[Mathf.NextPowerOfTwo(n)];
                n = ps.GetParticles(_buf, n);
                // Field centres and axis are effect-local; particles live in the system's simulation space.
                bool world = ps.main.simulationSpace == ParticleSystemSimulationSpace.World;
                Vector3 P(Vector3 p) => world ? transform.TransformPoint(p) : ps.transform.InverseTransformPoint(transform.TransformPoint(p));
                Vector3 D(Vector3 v) => world ? transform.TransformDirection(v) : ps.transform.InverseTransformDirection(transform.TransformDirection(v));
                Vector3 ac = P(e.AttractAt(_tick)), vc = P(e.VortexAt(_tick)), ax = D(e.VortexAxisAt(_tick)).normalized;
                float soft2 = e.attractSoftRadius * e.attractSoftRadius;
                float pull = e.attractAccel * e.Gain("attract", _tick), swirl = e.Gain("vortex", _tick);
                for (int k = 0; k < n; k++)
                {
                    var p = _buf[k]; var x = p.position; var a = Vector3.zero;
                    if (e.hasAttract)
                    {
                        var r = x - ac; float dd = r.magnitude;
                        if (e.attractKillRadius > 0f && dd < e.attractKillRadius) { p.remainingLifetime = 0f; _buf[k] = p; continue; }
                        if (dd > 1e-9f) a += r * (-pull / Mathf.Sqrt(dd * dd + soft2));
                    }
                    if (e.hasVortex)
                    {
                        var r = x - vc; var q = r - ax * Vector3.Dot(r, ax); float rho = q.magnitude;
                        if (rho > 1e-9f)
                        {
                            var u = q / rho; float fall = swirl * Mathf.Exp(-rho / e.vortexFalloff);
                            a += fall * (e.vortexTangential * Vector3.Cross(ax, u) - e.vortexInward * u);
                        }
                    }
                    p.velocity += a * dt; _buf[k] = p;
                }
                ps.SetParticles(_buf, n);
            }
        }

        /// <summary>Forces the Particle System applies itself, at their strength for this tick.</summary>
        static void SetForces(ParticleSystem ps, VfxEmitterData e, int tick)
        {
            foreach (var g in e.gains)
            {
                float k = e.Gain(g.force, tick);
                if (g.force == "gravity") { var f = ps.forceOverLifetime; var a = VfxEffectData.V(e.acceleration) * k; f.x = a.x; f.y = a.y; f.z = a.z; }
                else if (g.force == "drag") { var lv = ps.limitVelocityOverLifetime; lv.drag = e.drag * k; }
                else if (g.force == "noise") { var n = ps.noise; n.strength = e.noiseAmplitude * NoiseStrength * k; }
            }
        }

        static void SetRate(ParticleSystem ps, float rate) { var em = ps.emission; em.rateOverTime = rate; }

        void Apply(int tick, float fractionalTick)
        {
            var d = Data;
            int from = _tick;
            _tick = tick;
            for (int i = 0; i < systems.Length && i < d.emitters.Length; i++)
            {
                var ps = systems[i]; if (!ps) continue;
                var e = d.emitters[i];
                SetRate(ps, VfxEffectData.Step(e.rateTicks, e.rateValues, tick));
                if (e.HasGains) SetForces(ps, e, tick);
                MoveEmitter(i, e, fractionalTick);
                if (e.burstTicks == null) continue;
                for (int b = 0; b < e.burstTicks.Length; b++)
                {
                    if (e.burstTicks[b] <= from || e.burstTicks[b] > tick) continue;
                    var t = ps.transform; var keep = t.localPosition;
                    if (e.burstHasPosition != null && b < e.burstHasPosition.Length && e.burstHasPosition[b] == 1) t.localPosition = VfxEffectData.V(e.burstPositions, b);
                    // Simulate() leaves the system paused, and Emit() on a paused system switches its stream off for good.
                    if (ManualSimulation && !ps.isPlaying) ps.Play(false);
                    ps.Emit(e.burstCounts[b]);
                    t.localPosition = keep;
                }
            }
            for (int i = 0; i < lights.Length && i < d.lights.Length; i++)
            {
                if (!lights[i]) continue;
                lights[i].intensity = VfxEffectData.Step(d.lights[i].intensityTicks, d.lights[i].intensityValues, tick);
            }
            Move(fractionalTick);
            DrawRibbons(tick);
            DrawFlash(tick);
        }

        // ---- screen flashes: a quad just in front of the camera, the strongest flash at this tick ----
        Renderer _flash;
        void DrawFlash(int tick)
        {
            var fl = Data.flashes;
            if (fl == null || fl.Length == 0) return;
            float best = 0f; var c = Color.white;
            foreach (var f in fl)
            {
                float u = (tick - f.tick) / Mathf.Max(1f, f.durationTicks);
                if (u >= 0f && u < 1f && f.alpha * (1f - u) > best) { best = f.alpha * (1f - u); c = new Color(f.color[0], f.color[1], f.color[2]); }
            }
            var cam = flashCamera ? flashCamera : Camera.main;
            if (!_flash)
            {
                if (best <= 0f || !cam) return;
                var q = GameObject.CreatePrimitive(PrimitiveType.Quad);
                if (q.TryGetComponent<Collider>(out var col)) { if (Application.isPlaying) Destroy(col); else DestroyImmediate(col); }
                q.name = "ScreenFlash"; q.hideFlags = HideFlags.DontSave;
                _flash = q.GetComponent<Renderer>();
                _flash.sharedMaterial = new Material(Shader.Find("Sprites/Default"));
                _flash.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off;
            }
            if (cam && _flash.transform.parent != cam.transform)
            {
                float dist = cam.nearClipPlane * 1.5f, h = 2.2f * dist * Mathf.Tan(cam.fieldOfView * 0.5f * Mathf.Deg2Rad);
                _flash.transform.SetParent(cam.transform, false);
                _flash.transform.localPosition = new Vector3(0f, 0f, dist);
                _flash.transform.localRotation = Quaternion.identity;
                _flash.transform.localScale = new Vector3(h * cam.aspect, h, 1f);
            }
            c.a = best;
            _flash.sharedMaterial.color = c;
            _flash.enabled = best > 0f;
        }

        void Move(float tick)
        {
            var d = Data;
            for (int i = 0; i < systems.Length && i < d.emitters.Length; i++) if (systems[i]) MoveEmitter(i, d.emitters[i], tick);
            for (int i = 0; i < lights.Length && i < d.lights.Length; i++)
                if (lights[i] && VfxEffectData.Track(d.lights[i].trackTicks, d.lights[i].trackPositions, tick, out var p)) lights[i].transform.localPosition = p;
            _bodies?.Draw(tick);
        }

        void MoveEmitter(int i, VfxEmitterData e, float tick)
        {
            if (VfxEffectData.Track(e.trackTicks, e.trackPositions, tick, out var p)) systems[i].transform.localPosition = p;
            // Axis follows motion (editor axisMode motion*): face the emitter's +Z (its shape axis) along the last tick's travel.
            if (e.followMotion != 0 && VfxEffectData.Track(e.trackTicks, e.trackPositions, tick - 1f, out var p0) && VfxEffectData.Track(e.trackTicks, e.trackPositions, tick, out var p1))
            {
                var v = p1 - p0;
                if (v.sqrMagnitude < 1e-10f && VfxEffectData.Track(e.trackTicks, e.trackPositions, tick + 1f, out var p2)) v = p2 - p1;
                if (v.sqrMagnitude > 1e-10f) systems[i].transform.localRotation = Quaternion.FromToRotation(Vector3.forward, v.normalized * e.followMotion);
            }
            else if (VfxEffectData.Track(e.axisTicks, e.axisValues, tick, out var axis) && axis.sqrMagnitude > 1e-10f) systems[i].transform.localRotation = Quaternion.FromToRotation(Vector3.forward, axis.normalized);
        }

        // ---- beams: one LineRenderer per path, pooled per layer ----
        void HideRibbons() { if (_pools == null) return; foreach (var pool in _pools) foreach (var lr in pool) if (lr) lr.enabled = false; }

        void DrawRibbons(int tick)
        {
            var d = Data;
            if (d.ribbons.Length == 0) return;
            if (_pools == null || _pools.Length != d.ribbons.Length)
            {
                _pools = new List<LineRenderer>[d.ribbons.Length];
                for (int i = 0; i < _pools.Length; i++) _pools[i] = new List<LineRenderer>();
            }
            if (!_ribbonRoot) { var go = transform.Find("Ribbons"); _ribbonRoot = go ? go : new GameObject("Ribbons").transform; _ribbonRoot.SetParent(transform, false); }
            for (int li = 0; li < d.ribbons.Length; li++)
            {
                var layer = d.ribbons[li];
                VfxRibbonFrame frame = null;
                if (layer.frames != null) foreach (var f in layer.frames) { if (f.tick <= tick) frame = f; else break; }
                var pool = _pools[li];
                int used = 0;
                if (frame?.paths != null)
                    foreach (var path in frame.paths)
                    {
                        if (path.points == null || path.points.Length < 8 || path.alpha <= 0f) continue;
                        if (used == pool.Count) pool.Add(NewLine(layer));
                        var lr = pool[used++];
                        lr.sharedMaterial = RibbonMaterial(li, path.cell);
                        Fill(lr, layer, path);
                        UvTransform(lr, layer, tick / (float)d.ticksPerSecond);
                    }
                for (int k = used; k < pool.Count; k++) pool[k].enabled = false;
            }
        }

        /// <summary>The layer's material for a sheet cell (prefabs from older importers: one material per layer).</summary>
        Material RibbonMaterial(int layer, int cell)
        {
            if (ribbonMaterialFirst == null || ribbonMaterialFirst.Length <= layer || ribbonMaterialCount.Length <= layer)
                return layer < ribbonMaterials.Length ? ribbonMaterials[layer] : null;
            int i = ribbonMaterialFirst[layer] + Mathf.Clamp(cell, 0, Mathf.Max(0, ribbonMaterialCount[layer] - 1));
            return i < ribbonMaterials.Length ? ribbonMaterials[i] : null;
        }

        /// <summary>Tiling (u = metres along the path / tile) and UV scroll through the texture transform, per line.</summary>
        void UvTransform(LineRenderer lr, VfxRibbonData layer, float seconds)
        {
            var s = layer.Scroll;
            if (layer.tile <= 0f && s == Vector2.zero) { lr.SetPropertyBlock(null); return; }
            _mpb ??= new MaterialPropertyBlock();
            var st = new Vector4(layer.tile > 0f ? 1f / layer.tile : 1f, 1f, s.x * seconds, s.y * seconds);
            _mpb.SetVector(MainTexSt, st); _mpb.SetVector(BaseMapSt, st);
            lr.SetPropertyBlock(_mpb);
        }

        LineRenderer NewLine(VfxRibbonData layer)
        {
            var go = new GameObject(layer.name);
            go.transform.SetParent(_ribbonRoot, false);
            var lr = go.AddComponent<LineRenderer>();
            lr.sortingOrder = layer.order;
            lr.useWorldSpace = false;
            lr.alignment = LineAlignment.View;
            lr.textureMode = layer.tile > 0f ? LineTextureMode.Tile : LineTextureMode.Stretch; // Tile: u = metres along the line
            lr.numCapVertices = 0; lr.numCornerVertices = 0; // corner fans drew hourglass loops at lightning zigzags (Arc kinks, 2026-10-29)
            lr.shadowCastingMode = UnityEngine.Rendering.ShadowCastingMode.Off; lr.receiveShadows = false;
            return lr;
        }

        static readonly GradientColorKey[] _ck = new GradientColorKey[2];
        static void Fill(LineRenderer lr, VfxRibbonData layer, VfxRibbonPath path)
        {
            int n = path.points.Length / 4;
            var pts = new Vector3[n];
            var cum = new float[n];
            float maxW = 0f;
            for (int i = 0; i < n; i++)
            {
                pts[i] = new Vector3(path.points[i * 4], path.points[i * 4 + 1], path.points[i * 4 + 2]);
                maxW = Mathf.Max(maxW, path.points[i * 4 + 3]);
                cum[i] = i == 0 ? 0f : cum[i - 1] + Vector3.Distance(pts[i - 1], pts[i]);
            }
            float len = Mathf.Max(1e-5f, cum[n - 1]);
            lr.positionCount = n;
            lr.SetPositions(pts);
            // Width per point (widths already include the export's end taper); keys by distance along the line.
            var keys = new Keyframe[n];
            for (int i = 0; i < n; i++) keys[i] = new Keyframe(cum[i] / len, maxW > 0 ? path.points[i * 4 + 3] / maxW : 0f);
            var curve = new AnimationCurve(keys);
            for (int i = 0; i < n; i++) { curve.SmoothTangents(i, 0f); }
            lr.widthCurve = curve;
            lr.widthMultiplier = maxW;
            var c = new Color(layer.color[0], layer.color[1], layer.color[2]);
            float a = Mathf.Clamp01(path.alpha), fade = Mathf.Clamp(layer.endFade, 0f, 0.5f);
            var g = new Gradient();
            _ck[0] = new GradientColorKey(c, 0f); _ck[1] = new GradientColorKey(c, 1f);
            g.SetKeys(_ck, fade > 0.001f && layer.keepHead
                ? new[] { new GradientAlphaKey(0f, 0f), new GradientAlphaKey(a, fade), new GradientAlphaKey(a, 1f) }
                : fade > 0.001f
                ? new[] { new GradientAlphaKey(0f, 0f), new GradientAlphaKey(a, fade), new GradientAlphaKey(a, 1f - fade), new GradientAlphaKey(0f, 1f) }
                : new[] { new GradientAlphaKey(a, 0f), new GradientAlphaKey(a, 1f) });
            lr.colorGradient = g;
            lr.enabled = true;
        }
    }
}
