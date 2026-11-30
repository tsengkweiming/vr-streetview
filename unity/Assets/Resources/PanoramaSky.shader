Shader "VR Street View/Panorama Sky"
{
    SubShader
    {
        Tags { "RenderPipeline"="UniversalPipeline" "Queue"="Background" "RenderType"="Background" "PreviewType"="Skybox" }
        Pass
        {
            Cull Off ZWrite Off
            HLSLPROGRAM
            #pragma vertex VertexMain
            #pragma fragment FragmentMain
            #pragma multi_compile_instancing
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            #include "PanoProjection.hlsl"

            TEXTURE2D(_Color);
            SAMPLER(sampler_Color);
            TEXTURE2D(_OtherColor);
            SAMPLER(sampler_OtherColor);
            float4x4 _WorldToCamera, _OtherWorldToCamera;
            float _OtherWeight;

            struct Attributes
            {
                float4 positionOS : POSITION;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float3 directionWS : TEXCOORD0;
                UNITY_VERTEX_OUTPUT_STEREO
            };

            Varyings VertexMain(Attributes input)
            {
                UNITY_SETUP_INSTANCE_ID(input);
                Varyings output;
                UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(output);
                output.positionCS = TransformObjectToHClip(input.positionOS.xyz);
                output.directionWS = input.positionOS.xyz;
                return output;
            }

            half4 FragmentMain(Varyings input) : SV_Target
            {
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(input);
                float2 uv = PanoUv(mul((float3x3)_WorldToCamera, input.directionWS));
                half4 color = SAMPLE_TEXTURE2D(_Color, sampler_Color, uv);
                if (_OtherWeight > 0)
                {
                    float2 otherUv = PanoUv(mul((float3x3)_OtherWorldToCamera, input.directionWS));
                    color = lerp(color, SAMPLE_TEXTURE2D(_OtherColor, sampler_OtherColor, otherUv), _OtherWeight);
                }
                return color;
            }
            ENDHLSL
        }
    }
}
