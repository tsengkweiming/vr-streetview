#if UNITY_EDITOR || DEVELOPMENT_BUILD
using System;
using System.Collections;
using System.IO;
using UnityEngine;
using UnityEngine.Rendering;

namespace VrStreetView
{
    internal sealed class PanoramaSmoke : MonoBehaviour
    {
        private string output;
        private Camera camera;
        private PanoramaViewer viewer;
        private string[] route = { "sample-1", "sample-2", "sample-3" };
        private RenderTexture renderTarget;
        private Texture2D pixels;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
        private static void Begin()
        {
            string[] args = Environment.GetCommandLineArgs();
            int index = Array.IndexOf(args, "-panoSmoke");
            if (index < 0 || index + 1 >= args.Length)
                return;
            var smoke = new GameObject("Panorama Smoke Test").AddComponent<PanoramaSmoke>();
            smoke.output = args[index + 1];
            int routeIndex = Array.IndexOf(args, "-panoRoute");
            if (routeIndex >= 0 && routeIndex + 1 < args.Length)
                smoke.route = args[routeIndex + 1].Split(',');
        }

        private IEnumerator Start()
        {
            Directory.CreateDirectory(output);
            viewer = FindFirstObjectByType<PanoramaViewer>();
            if (viewer == null)
            {
                Finish("Could not find the viewer.");
                yield break;
            }
            float deadline = Time.realtimeSinceStartup + 45;
            while (viewer.ActivePanorama == null && viewer.Error == null && Time.realtimeSinceStartup < deadline)
                yield return null;
            if (route.Length != 3 || viewer.ActivePanorama != route[0])
            {
                Finish(viewer.Error ?? "The starting panorama did not load.");
                yield break;
            }

            renderTarget = new RenderTexture(1280, 720, 24, RenderTextureFormat.ARGB32);
            pixels = new Texture2D(renderTarget.width, renderTarget.height, TextureFormat.RGB24, false);
            camera = viewer.View;
            renderTarget.Create();
            yield return Capture("01-start");
            yield return Capture("02-parallax", 0.4f);
            foreach (string next in new[] { route[1], route[2] })
            {
                Vector3 origin = camera.transform.position;
                if (!viewer.Navigate(next))
                {
                    Finish($"Could not navigate to {next}.");
                    yield break;
                }

                bool captured = false;
                deadline = Time.realtimeSinceStartup + 25;
                while (viewer.ActivePanorama != next && viewer.Error == null && Time.realtimeSinceStartup < deadline)
                {
                    if (!captured && viewer.IsTransitioning &&
                        Vector3.Distance(camera.transform.position, origin) > 2)
                    {
                        yield return Capture($"transit-{next}");
                        captured = true;
                    }
                    yield return null;
                }
                if (viewer.ActivePanorama != next || !captured)
                {
                    Finish(viewer.Error ?? $"Transition to {next} did not complete.");
                    yield break;
                }
                yield return Capture($"arrive-{next}");
            }
            yield return null;
            Finish(null);
        }

        private IEnumerator Capture(string name, float lateralOffset = 0)
        {
            yield return new WaitForEndOfFrame();
            var request = new RenderPipeline.StandardRequest { destination = renderTarget };
            if (!RenderPipeline.SupportsRenderRequest(camera, request))
            {
                Finish("The render pipeline does not support camera captures.");
                yield break;
            }
            var counts = viewer.SmokeTriangleCounts();
            if (counts.active == 0 || (viewer.IsTransitioning && counts.adjacent == 0))
            {
                Finish($"Missing indirect draw geometry for {name}.");
                yield break;
            }
            Debug.Log($"PANORAMA_CAPTURE {name} triangles active={counts.active} adjacent={counts.adjacent}");
            Vector3 original = camera.transform.position;
            camera.transform.position += camera.transform.right * lateralOffset;
            try
            {
                RenderPipeline.SubmitRenderRequest(camera, request);
            }
            finally
            {
                camera.transform.position = original;
            }
            RenderTexture previous = RenderTexture.active;
            try
            {
                RenderTexture.active = renderTarget;
                pixels.ReadPixels(new Rect(0, 0, renderTarget.width, renderTarget.height), 0, 0, false);
                var bytes = pixels.GetRawTextureData<byte>();
                bool visible = false;
                for (int index = 0; index < bytes.Length; index += 3)
                {
                    if (bytes[index] > 8 || bytes[index + 1] > 8 || bytes[index + 2] > 8)
                    {
                        visible = true;
                        break;
                    }
                }
                if (!visible)
                {
                    Finish($"The {name} capture is black.");
                    yield break;
                }
                if (SystemInfo.graphicsUVStartsAtTop)
                {
                    int stride = renderTarget.width * 3;
                    for (int row = 0; row < renderTarget.height / 2; row++)
                    {
                        int opposite = renderTarget.height - 1 - row;
                        for (int column = 0; column < stride; column++)
                        {
                            int first = row * stride + column;
                            int second = opposite * stride + column;
                            (bytes[first], bytes[second]) = (bytes[second], bytes[first]);
                        }
                    }
                }
                File.WriteAllBytes(Path.Combine(output, $"{name}.png"), pixels.EncodeToPNG());
            }
            finally
            {
                RenderTexture.active = previous;
            }
        }

        private void OnDestroy()
        {
            if (renderTarget != null)
            {
                renderTarget.Release();
                Destroy(renderTarget);
            }
            if (pixels != null)
                Destroy(pixels);
        }

        private void Finish(string error)
        {
            string report = error ?? $"Visited {string.Join(", ", route)}.";
            File.WriteAllText(Path.Combine(output, "result.txt"), report);
            if (error == null)
                Debug.Log(report);
            else
                Debug.LogError(report);
            Application.Quit(error == null ? 0 : 1);
        }
    }
}
#endif
