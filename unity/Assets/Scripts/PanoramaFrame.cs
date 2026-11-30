using System;
using UnityEngine;
using UnityEngine.Rendering;

namespace VrStreetView
{
    internal sealed class PanoramaFrame : IDisposable
    {
        public readonly PanoramaNode Node;
        public readonly Matrix4x4 CameraToWorld;
        public readonly Texture2D Color;
        public readonly Texture2D Depth;
        public readonly Texture2D Sky;

        internal readonly ComputeBuffer Vertices;
        internal readonly ComputeBuffer Triangles;
        internal readonly ComputeBuffer Arguments;

        private readonly ComputeShader compute;
        private readonly Material material;
        private readonly int gridWidth;
        private readonly int gridHeight;
        private readonly int triangleKernel;
        private readonly int countKernel;

        public PanoramaFrame(PanoramaNode node, Texture2D color, Texture2D depth, Texture2D sky,
                             ComputeShader computeShader, Shader shader, int stride, float ratio)
        {
            Node = node;
            CameraToWorld = PoseMatrix(node);
            Color = color;
            Depth = depth;
            Sky = sky;
            compute = computeShader;
            gridWidth = (depth.width - 1) / stride + 2;
            gridHeight = (depth.height - 2) / stride + 2;
            int vertexKernel = compute.FindKernel("BuildVertices");
            triangleKernel = compute.FindKernel("BuildTriangles");
            countKernel = compute.FindKernel("SetVertexCount");

            try
            {
                material = new Material(shader) { enableInstancing = true };
                Vertices = new ComputeBuffer(gridWidth * gridHeight, sizeof(float) * 8);
                Triangles = new ComputeBuffer((gridWidth - 1) * (gridHeight - 1) * 2,
                                              sizeof(uint) * 4, ComputeBufferType.Append);
                Arguments = new ComputeBuffer(4, sizeof(uint), ComputeBufferType.IndirectArguments);
                Arguments.SetData(new uint[] { 0, 1, 0, 0 });

                GridSettings();
                compute.SetInt("_SourceWidth", depth.width);
                compute.SetInt("_SourceHeight", depth.height);
                compute.SetInt("_Stride", stride);
                compute.SetInt("_HasSky", sky == null ? 0 : 1);
                compute.SetTexture(vertexKernel, "_Depth", depth);
                compute.SetTexture(vertexKernel, "_Sky", sky == null ? Texture2D.blackTexture : sky);
                compute.SetBuffer(vertexKernel, "_Vertices", Vertices);
                compute.Dispatch(vertexKernel, Groups(gridWidth), Groups(gridHeight), 1);
                RebuildTriangles(ratio);

                material.SetBuffer("_Vertices", Vertices);
                material.SetBuffer("_Triangles", Triangles);
                material.SetTexture("_Color", Color);
                material.SetTexture("_OtherColor", Texture2D.blackTexture);
                material.SetTexture("_OtherDepth", Depth);
                material.SetTexture("_OtherSky", Texture2D.blackTexture);
                material.SetMatrix("_CameraToWorld", CameraToWorld);
            }
            catch
            {
                ReleaseGeometry();
                throw;
            }
        }

        public static Vector3 Position(PanoramaNode node) => new(node.enu[0], node.enu[2], node.enu[1]);

        public static Matrix4x4 PoseMatrix(PanoramaNode node)
        {
            var axisAngle = new Vector3(node.rotation[0], node.rotation[1], node.rotation[2]);
            float angle = axisAngle.magnitude;
            Quaternion inverse = angle > 1e-7f
                ? Quaternion.AngleAxis(-angle * Mathf.Rad2Deg, axisAngle / angle)
                : Quaternion.identity;
            var matrix = Matrix4x4.identity;
            matrix.SetColumn(0, EnuToWorld(inverse * Vector3.right));
            matrix.SetColumn(1, EnuToWorld(inverse * Vector3.up));
            matrix.SetColumn(2, EnuToWorld(inverse * Vector3.forward));
            Vector3 position = Position(node);
            matrix.SetColumn(3, new Vector4(position.x, position.y, position.z, 1));
            return matrix;
        }

        public void RebuildTriangles(float ratio)
        {
            GridSettings();
            Triangles.SetCounterValue(0);
            compute.SetFloat("_DepthRatio", ratio);
            compute.SetBuffer(triangleKernel, "_Vertices", Vertices);
            compute.SetBuffer(triangleKernel, "_Triangles", Triangles);
            compute.Dispatch(triangleKernel, Groups(gridWidth - 1), Groups(gridHeight - 1), 1);
            ComputeBuffer.CopyCount(Triangles, Arguments, 0);
            compute.SetBuffer(countKernel, "_Arguments", Arguments);
            compute.Dispatch(countKernel, 1, 1, 1);
        }

        public void Draw(RasterCommandBuffer commands, PanoramaFrame other, float otherWeight)
        {
            material.SetFloat("_OtherWeight", otherWeight);
            if (other != null && otherWeight > 0)
            {
                material.SetMatrix("_OtherWorldToCamera", other.CameraToWorld.inverse);
                material.SetTexture("_OtherColor", other.Color);
                material.SetTexture("_OtherDepth", other.Depth);
                material.SetTexture("_OtherSky", other.Sky == null ? Texture2D.blackTexture : other.Sky);
                material.SetFloat("_OtherHasSky", other.Sky == null ? 0 : 1);
                material.SetVector("_OtherSize", new Vector4(other.Depth.width, other.Depth.height, 0, 0));
            }
            commands.DrawProceduralIndirect(Matrix4x4.identity, material, 0, MeshTopology.Triangles, Arguments);
        }

        public void Dispose()
        {
            ReleaseGeometry();
            UnityEngine.Object.Destroy(Color);
            UnityEngine.Object.Destroy(Depth);
            if (Sky != null)
                UnityEngine.Object.Destroy(Sky);
        }

        private void ReleaseGeometry()
        {
            Vertices?.Release();
            Triangles?.Release();
            Arguments?.Release();
            if (material != null)
                UnityEngine.Object.Destroy(material);
        }

        private void GridSettings()
        {
            compute.SetInt("_GridWidth", gridWidth);
            compute.SetInt("_GridHeight", gridHeight);
        }

        private static Vector4 EnuToWorld(Vector3 enu) => new(enu.x, enu.z, enu.y, 0);
        private static int Groups(int length) => (length + 7) / 8;
    }
}
