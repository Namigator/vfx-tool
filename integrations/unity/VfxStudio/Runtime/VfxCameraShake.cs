// Camera shake of an effect: moves one camera only while it renders and puts it back afterwards, so it never fights the
// game's own camera code. Works in the built-in pipeline (onPreCull) and in URP (beginCameraRendering).
using UnityEngine;
using UnityEngine.Rendering;

namespace VfxStudio
{
    public sealed class VfxCameraShake
    {
        Camera _camera; Vector3 _offset; float _roll;
        bool _listening, _moved; Vector3 _homePosition; Quaternion _homeRotation;

        /// <summary>Shake `camera` by a world offset (m) and a roll (degrees) until the next call. No camera or no shake = stop.</summary>
        public void Set(Camera camera, Vector3 offset, float rollDegrees)
        {
            _camera = camera; _offset = offset; _roll = rollDegrees;
            bool listen = camera && (offset != Vector3.zero || rollDegrees != 0f);
            if (listen == _listening) return;
            _listening = listen;
            if (listen)
            {
                Camera.onPreCull += Before; Camera.onPostRender += After;
                RenderPipelineManager.beginCameraRendering += BeforeSrp; RenderPipelineManager.endCameraRendering += AfterSrp;
            }
            else
            {
                Camera.onPreCull -= Before; Camera.onPostRender -= After;
                RenderPipelineManager.beginCameraRendering -= BeforeSrp; RenderPipelineManager.endCameraRendering -= AfterSrp;
            }
        }

        void BeforeSrp(ScriptableRenderContext _, Camera c) => Before(c);
        void AfterSrp(ScriptableRenderContext _, Camera c) => After(c);

        void Before(Camera c)
        {
            if (c != _camera || _moved) return;
            var t = c.transform;
            _homePosition = t.localPosition; _homeRotation = t.localRotation; _moved = true;
            t.position += _offset;
            t.Rotate(0f, 0f, _roll, Space.Self);
        }

        void After(Camera c)
        {
            if (c != _camera || !_moved) return;
            _moved = false;
            c.transform.localPosition = _homePosition; c.transform.localRotation = _homeRotation;
        }
    }
}
