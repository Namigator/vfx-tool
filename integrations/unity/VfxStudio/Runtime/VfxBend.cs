// Paper and cloth bending: the editor's formula (src/render/meshBend.ts bendPoint in the VFX-Tool repo; change both
// together). The shape rolls along one direction of its XY plane, keeping its length; cloth also ripples across.
using UnityEngine;

namespace VfxStudio
{
    public static class VfxBend
    {
        const int Steps = 16;
        const float Tau = Mathf.PI * 2f;
        // Positions along the roll only depend on t, so they are integrated once per piece and moment, then looked up.
        static readonly float[] Along = new float[Samples + 1], Up = new float[Samples + 1];
        const int Samples = 48;
        const float Reach = 0.75f; // t covers -0.5..0.5 for a unit shape; the margin covers imported ones

        /// <summary>Bends rest points into `outP` / `outN` (Unity axes: the editor's Z is mirrored). `amount`: how much of the bend shows, 0..1.</summary>
        public static void Apply(float[] b, float aspect, float phase, float seconds, Vector3[] p, Vector3[] n, Vector3[] outP, Vector3[] outN, float amount = 1f)
        {
            float flutter = b[0] * amount, speed = b[1], waves = b[2], curl = b[3] * amount, dx = Mathf.Sin(b[4]), dy = Mathf.Cos(b[4]), softness = b[5];
            bool held = b[6] > 0.5f;
            float half = 0.5f * (Mathf.Abs(dx) + Mathf.Abs(dy) * aspect), halfR = 0.5f * (Mathf.Abs(dy) + Mathf.Abs(dx) * aspect);
            float from = held ? 0.5f : 0f, time = seconds * speed * (0.85f + 0.3f * Mathf.Repeat(phase * 7.31f, 1f));
            float Envelope(float x) => held ? Mathf.Clamp01(0.5f - x) : 1f;
            float Angle(float x) => curl * (x - from) + flutter * Envelope(x) * Mathf.Cos(Tau * (waves * x + time + phase));
            for (int k = 0; k <= Samples; k++)
            {
                float t = Mathf.Lerp(-Reach, Reach, k / (float)Samples), step = (t - from) / Steps, along = from * 2f * half, up = 0f;
                for (int i = 0; i < Steps; i++) { float a = Angle(from + (i + 0.5f) * step); along += Mathf.Cos(a) * step * 2f * half; up += Mathf.Sin(a) * step * 2f * half; }
                Along[k] = along; Up[k] = up;
            }
            float wave = Tau * 0.8f / (2f * halfR), drift = Tau * (0.63f * time + phase * 3.7f);
            for (int i = 0; i < p.Length; i++)
            {
                float s = p[i].x * dx + p[i].y * dy, r = p[i].x * dy - p[i].y * dx, t = s / (2f * half);
                float at = Mathf.Clamp((t + Reach) / (2f * Reach), 0f, 1f) * Samples; int k = Mathf.Min((int)at, Samples - 1); float f = at - k;
                float along = Mathf.Lerp(Along[k], Along[k + 1], f), up = Mathf.Lerp(Up[k], Up[k + 1], f);
                float a = Angle(t), ca = Mathf.Cos(a), sa = Mathf.Sin(a), ripple = 0.16f * softness * flutter * Envelope(t) * halfR, w = wave * r + drift + 4f * t;
                float lift = -p[i].z + ripple * Mathf.Sin(w), slope = ripple * wave * Mathf.Cos(w), outS = along - sa * lift;
                float nz = -n[i].z, nS = n[i].x * dx + n[i].y * dy, nR = n[i].x * dy - n[i].y * dx - slope * nz, mS = ca * nS - sa * nz;
                outP[i] = new Vector3(outS * dx + r * dy, outS * dy - r * dx, -(up + ca * lift));
                outN[i] = new Vector3(mS * dx + nR * dy, mS * dy - nR * dx, -(sa * nS + ca * nz)).normalized;
            }
        }
    }
}
