using UnityEngine.Rendering;
using UnityEngine.Rendering.RenderGraphModule;
using UnityEngine.Rendering.Universal;

namespace VrStreetView
{
    public sealed class PanoramaRenderFeature : ScriptableRendererFeature
    {
        private PanoramaPass pass;

        public override void Create()
        {
            pass = new PanoramaPass { renderPassEvent = RenderPassEvent.BeforeRenderingSkybox };
        }

        public override void AddRenderPasses(ScriptableRenderer renderer, ref RenderingData renderingData)
        {
            if (PanoramaViewer.TryGetView(renderingData.cameraData.camera, out _))
                renderer.EnqueuePass(pass);
        }

        private sealed class PanoramaPass : ScriptableRenderPass
        {
            private sealed class PassData
            {
                internal PanoramaViewer Viewer;
            }

            public override void RecordRenderGraph(RenderGraph graph, ContextContainer frameData)
            {
                var camera = frameData.Get<UniversalCameraData>().camera;
                if (!PanoramaViewer.TryGetView(camera, out PanoramaViewer viewer))
                    return;

                var resources = frameData.Get<UniversalResourceData>();
                using var builder = graph.AddRasterRenderPass<PassData>("Panorama Reprojection", out var data);
                data.Viewer = viewer;
                builder.SetRenderAttachment(resources.activeColorTexture, 0, AccessFlags.ReadWrite);
                builder.SetRenderAttachmentDepth(resources.activeDepthTexture, AccessFlags.ReadWrite);
                builder.SetRenderFunc(static (PassData frame, RasterGraphContext context) =>
                    frame.Viewer.DrawPanorama(context.cmd));
            }
        }
    }
}
