Shader "VR Street View/Panorama"
{
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "Queue"="Geometry" "RenderType"="Opaque" }
        Pass
        {
            Tags { "LightMode"="UniversalForward" }
            Cull Off
            ZWrite On
            HLSLPROGRAM
            #pragma target 4.5
            #pragma vertex VertexMain
            #pragma fragment FragmentMain
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            #include "PanoProjection.hlsl"

            struct Vertex
            {
                float4 positionDepth;
                float4 uvValid;
            };

            struct Triangle
            {
                uint3 indices;
                float fade;
            };

            StructuredBuffer<Vertex> _Vertices;
            StructuredBuffer<Triangle> _Triangles;
            TEXTURE2D(_Color);
            SAMPLER(sampler_Color);
            TEXTURE2D(_OtherColor);
            SAMPLER(sampler_OtherColor);
            Texture2D<float> _OtherDepth;
            TEXTURE2D(_OtherSky);
            float4x4 _CameraToWorld, _OtherWorldToCamera;
            float4 _OtherSize;
            float _OtherWeight, _OtherHasSky;

            struct Attributes
            {
                uint vertexID : SV_VertexID;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv : TEXCOORD0;
                float3 positionWS : TEXCOORD1;
                nointerpolation float fade : TEXCOORD2;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            Varyings VertexMain(Attributes input)
            {
                UNITY_SETUP_INSTANCE_ID(input);
                Varyings output;
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(output);
                Triangle face = _Triangles[input.vertexID / 3];
                Vertex vertex = _Vertices[face.indices[input.vertexID % 3]];
                output.positionWS = mul(_CameraToWorld, float4(vertex.positionDepth.xyz, 1)).xyz;
                output.positionCS = TransformWorldToHClip(output.positionWS);
                output.uv = vertex.uvValid.xy;
                output.fade = face.fade;
                return output;
            }

            half4 FragmentMain(Varyings input) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(input);
                if (input.fade < 0.999)
                {
                    float dither = frac(dot(floor(input.positionCS.xy), float2(0.75487766, 0.56984029)));
                    clip(input.fade - dither - 0.001);
                }

                half4 color = SAMPLE_TEXTURE2D(_Color, sampler_Color, input.uv);
                if (_OtherWeight > 0)
                {
                    float3 other = mul(_OtherWorldToCamera, float4(input.positionWS, 1)).xyz;
                    float radial = length(other);
                    float2 uv = PanoUv(other);
                    int2 xy = clamp(int2(float2(uv.x, 1 - uv.y) * _OtherSize.xy),
                                    int2(0, 0), int2(_OtherSize.xy) - 1);
                    float depth = _OtherDepth.Load(int3(xy, 0));
                    bool isSky = false;
                    if (_OtherHasSky > 0)
                    {
                        xy.y = (int)_OtherSize.y - 1 - xy.y;
                        isSky = LOAD_TEXTURE2D(_OtherSky, xy).r >= 0.5;
                    }
                    if (!isSky && depth > 0 && abs(radial - depth) <= max(0.25, radial * 0.05))
                        color = lerp(color, SAMPLE_TEXTURE2D(_OtherColor, sampler_OtherColor, uv), _OtherWeight);
                }
                return color;
            }
            ENDHLSL
        }
    }
}
