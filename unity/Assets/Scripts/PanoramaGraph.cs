using System;

#pragma warning disable CS0649 // JsonUtility populates these fields.

namespace VrStreetView
{
    [Serializable]
    internal sealed class PanoramaGraph
    {
        public int schema_version;
        public string cluster_id;
        public GeoOrigin origin;
        public string rotation_convention;
        public string start_id;
        public string attribution;
        public string license_url;
        public PanoramaNode[] nodes;
        public PanoramaEdge[] edges;
    }

    [Serializable]
    internal sealed class GeoOrigin
    {
        public double longitude;
        public double latitude;
        public double altitude;
    }

    [Serializable]
    internal sealed class PanoramaNode
    {
        public string id;
        public double longitude;
        public double latitude;
        public double altitude;
        public float[] enu;
        public float[] rotation;
        public string image_path;
        public string creator;
        public string source_url;
    }

    [Serializable]
    internal sealed class PanoramaEdge
    {
        public string from;
        public string to;
        public float distance_m;
    }
}

#pragma warning restore CS0649
