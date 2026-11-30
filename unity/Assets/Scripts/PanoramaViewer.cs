using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using UnityEngine;
using UnityEngine.Networking;
using UnityEngine.Rendering;

namespace VrStreetView
{
    public sealed class PanoramaViewer : MonoBehaviour
    {
        [SerializeField] private Camera view;
        [SerializeField, Range(1, 16)] private int stride = 4;
        [SerializeField, Range(1.01f, 2f)] private float depthRatio = 1.25f;
        [SerializeField, Range(0.6f, 1f)] private float duration = 0.8f;
        [SerializeField] private bool vignette = true;

        private static readonly Dictionary<Camera, PanoramaViewer> Views = new();
        private readonly Dictionary<string, PanoramaNode> nodes = new();
        private readonly Dictionary<string, List<PanoramaNode>> neighbors = new();
        private PanoramaGraph graph;
        private PanoramaFrame current;
        private PanoramaFrame destination;
        private ComputeShader compute;
        private Shader geometryShader;
        private Material skybox;
        private Material previousSkybox;
        private string root;
        private string status;
        private bool loading;
        private float travel;
        private double transitionStartedAt;
        private Vector3 offset;
        private float yaw, pitch;

        public string ActivePanorama => current?.Node.id;
        public bool IsTransitioning => destination != null;
        public string Error { get; private set; }
        public Camera View => view;

        private IEnumerator Start()
        {
            view = view != null ? view : Camera.main;
            if (view == null || !SystemInfo.supportsComputeShaders || !SystemInfo.SupportsTextureFormat(TextureFormat.RFloat))
            {
                Fail("A camera and compute-shader support are needed.");
                yield break;
            }

            compute = Resources.Load<ComputeShader>("PanoGeometry");
            geometryShader = Resources.Load<Shader>("Panorama");
            var skyShader = Resources.Load<Shader>("PanoramaSky");
            if (compute == null || geometryShader == null || skyShader == null ||
                !geometryShader.isSupported || !skyShader.isSupported)
            {
                Fail("Panorama shaders are unavailable.");
                yield break;
            }
            Views[view] = this;
            skybox = new Material(skyShader);
            previousSkybox = RenderSettings.skybox;
            root = BundleRoot();

            loading = true;
            status = "Loading panorama graph";
            yield return Download("graph.json", false, data =>
            {
                graph = JsonUtility.FromJson<PanoramaGraph>(System.Text.Encoding.UTF8.GetString(data));
                ValidateGraph();
            });
            if (Error != null)
                yield break;
            yield return LoadFrame(nodes[graph.start_id], frame =>
            {
                current = frame;
                Vector3 forward = frame.CameraToWorld.MultiplyVector(Vector3.forward);
                yaw = Mathf.Atan2(forward.x, forward.z) * Mathf.Rad2Deg;
                pitch = -Mathf.Asin(Mathf.Clamp(forward.y, -1, 1)) * Mathf.Rad2Deg;
                ApplyCamera(PanoramaFrame.Position(frame.Node));
                SetSky();
            });
            loading = false;
        }

        public bool Navigate(string id)
        {
            if (current == null || destination != null || loading ||
                !neighbors[current.Node.id].Exists(node => node.id == id))
                return false;
            Error = null;
            StartCoroutine(PrepareDestination(nodes[id]));
            return true;
        }

        private IEnumerator PrepareDestination(PanoramaNode node)
        {
            loading = true;
            status = $"Loading {node.id}";
            yield return LoadFrame(node, frame =>
            {
                current.RebuildTriangles(depthRatio + 0.12f);
                destination = frame;
                travel = 0;
                transitionStartedAt = Time.unscaledTimeAsDouble;
            }, depthRatio + 0.12f);
            loading = false;
        }

        private IEnumerator LoadFrame(PanoramaNode node, Action<PanoramaFrame> loaded, float ratio = 0)
        {
            string folder = node.image_path[..node.image_path.LastIndexOf('/')];
            byte[] jpeg = null, exr = null, mask = null;
            yield return Download(node.image_path, false, data => jpeg = data);
            if (Error != null)
                yield break;
            yield return Download($"{folder}/depth.exr", false, data => exr = data);
            if (Error != null)
                yield break;
            yield return Download($"{folder}/sky.png", true, data => mask = data);

            Texture2D color = null, depth = null, sky = null;
            PanoramaFrame frame = null;
            try
            {
                color = LoadTexture(jpeg, false, true);
                float[] values = DepthExr.Read(exr, out int width, out int height);
                depth = new Texture2D(width, height, TextureFormat.RFloat, false, true)
                {
                    filterMode = FilterMode.Point,
                    wrapMode = TextureWrapMode.Clamp
                };
                depth.SetPixelData(values, 0);
                depth.Apply(false, true);
                if (mask != null)
                {
                    sky = LoadTexture(mask, true, false);
                    if (sky.width != width || sky.height != height)
                        throw new InvalidDataException("Sky mask dimensions differ from depth.");
                }
                frame = new PanoramaFrame(node, color, depth, sky, compute, geometryShader, stride,
                                          ratio == 0 ? depthRatio : ratio);
                loaded(frame);
            }
            catch (Exception exception)
            {
                if (frame != null)
                    frame.Dispose();
                else
                {
                    Destroy(color);
                    Destroy(depth);
                    Destroy(sky);
                }
                Fail($"Could not load {node.id}: {exception.Message}");
            }
        }

        private IEnumerator Download(string relative, bool optional, Action<byte[]> received)
        {
            string url = $"{root}/{relative}";
            using var request = UnityWebRequest.Get(url);
            request.timeout = 30;
            yield return request.SendWebRequest();
            if (request.result != UnityWebRequest.Result.Success)
            {
                if (!optional)
                    Fail($"Could not read {relative}: {request.error}");
                yield break;
            }
            try
            {
                received(request.downloadHandler.data);
            }
            catch (Exception exception)
            {
                Fail($"Invalid {relative}: {exception.Message}");
            }
        }

        private static Texture2D LoadTexture(byte[] bytes, bool linear, bool repeat)
        {
            var texture = new Texture2D(2, 2, TextureFormat.RGBA32, false, linear);
            if (!ImageConversion.LoadImage(texture, bytes, true))
            {
                Destroy(texture);
                throw new InvalidDataException("Couldn't decode a panorama texture.");
            }
            texture.wrapModeU = repeat ? TextureWrapMode.Repeat : TextureWrapMode.Clamp;
            texture.wrapModeV = TextureWrapMode.Clamp;
            texture.filterMode = repeat ? FilterMode.Bilinear : FilterMode.Point;
            return texture;
        }

        private void ValidateGraph()
        {
            if (graph == null || graph.schema_version != 1 || graph.nodes == null || graph.edges == null ||
                graph.rotation_convention != "mapillary_angle_axis_world_to_camera_radians")
                throw new InvalidDataException("Unsupported panorama graph.");

            foreach (PanoramaNode node in graph.nodes)
            {
                if (node == null || string.IsNullOrEmpty(node.id) || !IsVector(node.enu) || !IsVector(node.rotation) ||
                    node.image_path != $"panos/{node.id}/image.jpg" ||
                    node.id.Contains("/") || node.id.Contains("\\") || node.id.Contains(".."))
                    throw new InvalidDataException("Panorama graph contains an invalid node.");
                nodes.Add(node.id, node);
                neighbors.Add(node.id, new List<PanoramaNode>());
            }
            if (!nodes.ContainsKey(graph.start_id))
                throw new InvalidDataException("Panorama graph has no valid starting node.");
            foreach (PanoramaEdge edge in graph.edges)
            {
                if (edge == null || !nodes.TryGetValue(edge.from, out PanoramaNode first) ||
                    !nodes.TryGetValue(edge.to, out PanoramaNode second) || first == second)
                    throw new InvalidDataException("Panorama graph contains an invalid edge.");
                neighbors[first.id].Add(second);
                neighbors[second.id].Add(first);
            }
        }

        private static bool IsVector(float[] vector) =>
            vector != null && vector.Length == 3 && Array.TrueForAll(vector, value => float.IsFinite(value));

        private static string BundleRoot()
        {
            string path = Path.Combine(Application.streamingAssetsPath, "Panoramas");
            string[] args = Environment.GetCommandLineArgs();
            int argument = Array.IndexOf(args, "-panoBundle");
            if (argument >= 0 && argument + 1 < args.Length)
                path = Path.GetFullPath(args[argument + 1]);
            return path.Contains("://", StringComparison.Ordinal) || path.StartsWith("jar:", StringComparison.Ordinal)
                ? path.TrimEnd('/')
                : new Uri(path).AbsoluteUri.TrimEnd('/');
        }

        private void LateUpdate()
        {
            if (current == null)
                return;
            ReadDesktopInput();
            Vector3 position = PanoramaFrame.Position(current.Node);
            if (destination != null)
            {
                travel = Mathf.Clamp01((float)((Time.unscaledTimeAsDouble - transitionStartedAt) / duration));
                position = Vector3.Lerp(position, PanoramaFrame.Position(destination.Node), travel);
                if (travel >= 1)
                {
                    current.Dispose();
                    current = destination;
                    destination = null;
                    current.RebuildTriangles(depthRatio);
                }
            }
            ApplyCamera(position);
            SetSky();
        }

        internal static bool TryGetView(Camera camera, out PanoramaViewer viewer) =>
            Views.TryGetValue(camera, out viewer) && viewer != null && viewer.current != null;

        internal void DrawPanorama(RasterCommandBuffer commands)
        {
            current.Draw(commands, destination, destination == null ? 0 : travel);
            destination?.Draw(commands, current, 1 - travel);
        }

#if UNITY_EDITOR || DEVELOPMENT_BUILD
        internal (uint active, uint adjacent) SmokeTriangleCounts()
        {
            var args = new uint[4];
            current.Arguments.GetData(args);
            uint activeCount = args[0] / 3;
            if (destination == null)
                return (activeCount, 0);
            destination.Arguments.GetData(args);
            return (activeCount, args[0] / 3);
        }

#endif

        private void ReadDesktopInput()
        {
            if (Input.GetMouseButton(1))
            {
                yaw += Input.GetAxisRaw("Mouse X") * 3;
                pitch = Mathf.Clamp(pitch - Input.GetAxisRaw("Mouse Y") * 3, -85, 85);
            }
            Vector3 move = new Vector3(
                (Input.GetKey(KeyCode.D) ? 1 : 0) - (Input.GetKey(KeyCode.A) ? 1 : 0),
                (Input.GetKey(KeyCode.E) ? 1 : 0) - (Input.GetKey(KeyCode.Q) ? 1 : 0),
                (Input.GetKey(KeyCode.W) ? 1 : 0) - (Input.GetKey(KeyCode.S) ? 1 : 0));
            Vector3 goal = destination == null
                ? Vector3.ClampMagnitude(move, 1) * 0.5f
                : Vector3.zero;
            offset = Vector3.MoveTowards(offset, goal, Time.unscaledDeltaTime * 1.5f);
        }

        private void ApplyCamera(Vector3 position)
        {
            Quaternion horizontal = Quaternion.Euler(0, yaw, 0);
            view.transform.SetPositionAndRotation(position + horizontal * offset, Quaternion.Euler(pitch, yaw, 0));
        }

        private void SetSky()
        {
            skybox.SetTexture("_Color", current.Color);
            skybox.SetMatrix("_WorldToCamera", current.CameraToWorld.inverse);
            skybox.SetFloat("_OtherWeight", destination == null ? 0 : travel);
            if (destination != null)
            {
                skybox.SetTexture("_OtherColor", destination.Color);
                skybox.SetMatrix("_OtherWorldToCamera", destination.CameraToWorld.inverse);
            }
            RenderSettings.skybox = skybox;
        }

        private void OnGUI()
        {
            if (current == null || loading || Error != null)
                GUI.Label(new Rect(18, 14, Screen.width - 36, 26), Error ?? status ?? "Loading");
            if (current == null || graph == null)
                return;
            var attribution = new Rect(18, Screen.height - 36, 380, 24);
            if (!string.IsNullOrEmpty(current.Node.source_url))
            {
                if (GUI.Button(attribution, $"{graph.attribution} · {current.Node.creator}"))
                    Application.OpenURL(current.Node.source_url);
            }
            else
                GUI.Label(attribution, graph.attribution ?? string.Empty);
            if (destination != null)
            {
                if (vignette)
                    DrawVignette();
                return;
            }
            if (loading)
                return;
            foreach (PanoramaNode neighbor in neighbors[current.Node.id])
            {
                Vector3 marker = PanoramaFrame.Position(neighbor) + Vector3.down * 1.3f;
                Vector3 screen = view.WorldToScreenPoint(marker);
                if (screen.z > 0 && GUI.Button(new Rect(screen.x - 38, Screen.height - screen.y - 14, 76, 28), "Walk"))
                    Navigate(neighbor.id);
            }
            GUI.Label(new Rect(18, Screen.height - 63, 450, 24), "Right-drag to look · WASD / Q E to lean");
        }

        private void DrawVignette()
        {
            Color old = GUI.color;
            Color shade = new(0, 0, 0, 0.45f * Mathf.Sin(Mathf.PI * travel));
            for (int i = 0; i < 12; i++)
            {
                GUI.color = new Color(shade.r, shade.g, shade.b, shade.a * (1 - i / 12f));
                float width = Screen.width / 85f;
                GUI.DrawTexture(new Rect(i * width, 0, width + 1, Screen.height), Texture2D.whiteTexture);
                GUI.DrawTexture(new Rect(Screen.width - (i + 1) * width, 0, width + 1, Screen.height), Texture2D.whiteTexture);
            }
            GUI.color = old;
        }

        private void Fail(string message)
        {
            Error = message;
            Debug.LogError(message, this);
        }

        private void OnDestroy()
        {
            if (view != null && Views.TryGetValue(view, out PanoramaViewer registered) && registered == this)
                Views.Remove(view);
            current?.Dispose();
            destination?.Dispose();
            if (RenderSettings.skybox == skybox)
                RenderSettings.skybox = previousSkybox;
            Destroy(skybox);
        }
    }
}
