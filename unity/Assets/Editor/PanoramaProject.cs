using System.IO;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;
using UnityEngine.SceneManagement;

namespace VrStreetView
{
    internal static class PanoramaProject
    {
        private const string ScenePath = "Assets/Scenes/StreetView.unity";

        [MenuItem("Street View/Set up desktop scene")]
        public static void SetUpDesktop()
        {
            EnsureFolder("Settings");
            EnsureFolder("Scenes");
            var renderer = AssetDatabase.LoadAssetAtPath<UniversalRendererData>("Assets/Settings/StreetViewRenderer.asset");
            if (renderer == null)
            {
                renderer = ScriptableObject.CreateInstance<UniversalRendererData>();
                AssetDatabase.CreateAsset(renderer, "Assets/Settings/StreetViewRenderer.asset");
            }
            if (!renderer.rendererFeatures.Exists(feature => feature is PanoramaRenderFeature))
            {
                var feature = ScriptableObject.CreateInstance<PanoramaRenderFeature>();
                feature.name = "Panorama Reprojection";
                AssetDatabase.AddObjectToAsset(feature, renderer);
                renderer.rendererFeatures.Add(feature);
                renderer.SetDirty();
                EditorUtility.SetDirty(renderer);
            }
            var pipeline = AssetDatabase.LoadAssetAtPath<UniversalRenderPipelineAsset>("Assets/Settings/StreetViewURP.asset");
            if (pipeline == null)
            {
                pipeline = UniversalRenderPipelineAsset.Create(renderer);
                AssetDatabase.CreateAsset(pipeline, "Assets/Settings/StreetViewURP.asset");
            }

            GraphicsSettings.defaultRenderPipeline = pipeline;
            QualitySettings.renderPipeline = pipeline;
            if (!File.Exists(ScenePath))
            {
                Scene scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
                var cameraObject = new GameObject("Main Camera") { tag = "MainCamera" };
                Camera camera = cameraObject.AddComponent<Camera>();
                camera.clearFlags = CameraClearFlags.Skybox;
                camera.backgroundColor = new Color(0.1f, 0.12f, 0.15f);
                camera.nearClipPlane = 0.04f;
                camera.farClipPlane = 160;
                camera.fieldOfView = 64;
                new GameObject("Panorama Viewer").AddComponent<PanoramaViewer>();
                EditorSceneManager.SaveScene(scene, ScenePath);
            }
            EditorBuildSettings.scenes = new[] { new EditorBuildSettingsScene(ScenePath, true) };
            AssetDatabase.SaveAssets();
        }

        public static void BuildDesktopSmoke()
        {
            SetUpDesktop();
            string path = Path.GetFullPath(Path.Combine(Application.dataPath, "../../data/unity-smoke/StreetView.exe"));
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            var report = BuildPipeline.BuildPlayer(new BuildPlayerOptions
            {
                scenes = new[] { ScenePath },
                locationPathName = path,
                target = BuildTarget.StandaloneWindows64,
                options = BuildOptions.Development,
            });
            if (report.summary.result != BuildResult.Succeeded)
                throw new BuildFailedException($"Desktop build failed: {report.summary.result}");
        }

        private static void EnsureFolder(string name)
        {
            if (!AssetDatabase.IsValidFolder($"Assets/{name}"))
                AssetDatabase.CreateFolder("Assets", name);
        }
    }
}
