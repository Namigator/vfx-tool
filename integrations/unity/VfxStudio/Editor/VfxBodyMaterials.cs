// Materials of an export's baked 3D objects (VfxBodyData): the pipeline's own particle surface shaders, which know vertex
// colours and every blend mode; tint, glow and picture cell come per object from VfxBodies.
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;

namespace VfxStudio.EditorTools
{
    static class VfxBodyMaterials
    {
        /// <summary>Saves the layer's material at `path`. `picture` may be null.</summary>
        public static Material Create(string path, VfxBodyData b, Texture2D picture)
        {
            bool urp = GraphicsSettings.currentRenderPipeline;
            string kind = b.lit ? (urp ? "Lit" : "Standard Surface") : urp ? "Unlit" : "Standard Unlit";
            var m = new Material(Shader.Find((urp ? "Universal Render Pipeline/Particles/" : "Particles/") + kind) ?? Shader.Find("Standard"));
            m.color = Color.white;
            if (urp) m.SetColor("_BaseColor", Color.white);
            if (picture) { m.SetTexture(urp ? "_BaseMap" : "_MainTex", picture); m.SetTexture("_EmissionMap", picture); }
            if (b.lit)
            {
                m.SetFloat("_Metallic", b.metalness); m.SetFloat(urp ? "_Smoothness" : "_Glossiness", 1f - b.roughness);
                if (b.emission > 0f) { m.EnableKeyword("_EMISSION"); m.SetFloat("_EmissionEnabled", 1f); m.SetColor("_EmissionColor", Color.white); m.globalIlluminationFlags = MaterialGlobalIlluminationFlags.RealtimeEmissive; }
            }
            SetBlend(m, b.blend, b.cutoff);
            AssetDatabase.DeleteAsset(path); AssetDatabase.CreateAsset(m, path);
            return m;
        }

        /// <summary>Blend state of a particle surface shader: additive | translucent | cutout | opaque.</summary>
        public static void SetBlend(Material m, string blend, float cutoff)
        {
            bool urp = GraphicsSettings.currentRenderPipeline, cutout = blend == "cutout", additive = blend == "additive", see = additive || blend == "translucent";
            if (cutout) { m.EnableKeyword("_ALPHATEST_ON"); m.SetFloat("_Cutoff", cutoff); m.SetFloat("_AlphaClip", 1f); }
            if (see) m.EnableKeyword(urp ? "_SURFACE_TYPE_TRANSPARENT" : "_ALPHABLEND_ON");
            if (urp) { m.SetFloat("_Surface", see ? 1f : 0f); m.SetFloat("_Blend", additive ? 2f : 0f); }
            else m.SetFloat("_Mode", cutout ? 1f : additive ? 4f : see ? 2f : 0f);
            m.SetFloat("_SrcBlend", (float)(see ? BlendMode.SrcAlpha : BlendMode.One));
            m.SetFloat("_DstBlend", (float)(additive ? BlendMode.One : see ? BlendMode.OneMinusSrcAlpha : BlendMode.Zero));
            // Like the editor: a see-through object still hides its own back side, a glow never does.
            m.SetFloat("_ZWrite", additive ? 0f : 1f);
            m.SetFloat("_Cull", (float)CullMode.Back); // both-sided shapes carry both sides
            m.SetOverrideTag("RenderType", see ? "Transparent" : cutout ? "TransparentCutout" : "Opaque");
            m.renderQueue = (int)(see ? RenderQueue.Transparent : cutout ? RenderQueue.AlphaTest : RenderQueue.Geometry);
        }
    }
}
