float2 PanoUv(float3 direction)
{
    float yaw = atan2(direction.x, direction.z);
    float pitch = atan2(direction.y, length(direction.xz));
    return float2(frac(yaw * 0.15915494309 + 0.5), saturate(0.5 - pitch * 0.31830988618));
}
