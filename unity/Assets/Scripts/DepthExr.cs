using System;
using System.IO;
using System.Text;

namespace VrStreetView
{
    internal static class DepthExr
    {
        private const int Magic = 20000630;

        public static float[] Read(byte[] bytes, out int width, out int height)
        {
            using var buffer = new MemoryStream(bytes, writable: false);
            using var reader = new BinaryReader(buffer);
            if (reader.ReadInt32() != Magic || reader.ReadInt32() != 2)
                throw new InvalidDataException("Expected a single-part scanline OpenEXR file.");

            int[] window = null;
            bool isFloat = false;
            bool uncompressed = false;
            while (true)
            {
                string name = ReadName(reader);
                if (name.Length == 0)
                    break;
                string type = ReadName(reader);
                int size = reader.ReadInt32();
                long end = buffer.Position + size;
                if (size < 0 || end > buffer.Length)
                    throw new InvalidDataException("Invalid OpenEXR header attribute.");

                switch (name)
                {
                    case "dataWindow" when type == "box2i" && size == 16:
                        window = new[] { reader.ReadInt32(), reader.ReadInt32(),
                                         reader.ReadInt32(), reader.ReadInt32() };
                        break;
                    case "compression" when type == "compression" && size == 1:
                        uncompressed = reader.ReadByte() == 0;
                        break;
                    case "channels" when type == "chlist":
                        isFloat = CheckChannel(reader, end);
                        break;
                }
                buffer.Position = end;
            }
            if (window == null || !isFloat || !uncompressed)
                throw new InvalidDataException("Expected one uncompressed float32 OpenEXR channel.");

            long wide = (long)window[2] - window[0] + 1;
            long high = (long)window[3] - window[1] + 1;
            if (wide < 2 || high < 2 || wide > 16384 || high > 8192 || wide != high * 2)
                throw new InvalidDataException("Expected a 2:1 depth image.");

            width = (int)wide;
            height = (int)high;
            int rowBytes = width * sizeof(float);
            long endOfOffsets = buffer.Position + height * sizeof(long);
            if (endOfOffsets + (long)height * (rowBytes + 8) > buffer.Length)
                throw new InvalidDataException("Incomplete OpenEXR scanline data.");

            var offsets = new long[height];
            for (int y = 0; y < height; y++)
                offsets[y] = reader.ReadInt64();

            var seen = new bool[height];
            var pixels = new float[width * height];
            foreach (long offset in offsets)
            {
                if (offset < endOfOffsets || offset > buffer.Length - rowBytes - 8)
                    throw new InvalidDataException("Invalid OpenEXR scanline offset.");
                buffer.Position = offset;
                long row = (long)reader.ReadInt32() - window[1];
                if (row < 0 || row >= height || seen[row] || reader.ReadInt32() != rowBytes)
                    throw new InvalidDataException("Invalid OpenEXR scanline.");

                seen[row] = true;
                int index = (int)row * width;
                for (int x = 0; x < width; x++)
                    pixels[index + x] = reader.ReadSingle();
            }
            return pixels;
        }

        private static bool CheckChannel(BinaryReader reader, long end)
        {
            if (ReadName(reader).Length == 0 || end - reader.BaseStream.Position != 17)
                return false;
            int pixelType = reader.ReadInt32();
            reader.ReadInt32(); // pLinear and reserved bytes
            int xSampling = reader.ReadInt32();
            int ySampling = reader.ReadInt32();
            return pixelType == 2 && xSampling == 1 && ySampling == 1 && reader.ReadByte() == 0;
        }

        private static string ReadName(BinaryReader reader)
        {
            var name = new StringBuilder();
            for (int index = 0; index < 32; index++)
            {
                byte value = reader.ReadByte();
                if (value == 0)
                    return name.ToString();
                name.Append((char)value);
            }
            throw new InvalidDataException("Invalid OpenEXR attribute name.");
        }
    }
}
