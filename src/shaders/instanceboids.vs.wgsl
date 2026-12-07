@group(${bindGroup_scene}) @binding(0) var<uniform> cameraUniforms: CameraUniforms;

@group(1) @binding(0) var<storage, read> boidPos: array<vec4f>;
@group(1) @binding(1) var<storage, read> boidVel: array<vec4f>;


struct VertexInput
{
    @location(0) pos: vec3f,
    @location(1) nor: vec3f,
    @location(2) uv: vec2f
}

struct VertexOutput
{
    @builtin(position) fragPos: vec4f,
    @location(0) pos: vec3f,
    @location(1) nor: vec3f,
    @location(2) uv: vec2f
}

@vertex
fn main(in: VertexInput, @builtin(instance_index) instanceIndex: u32) -> VertexOutput
{
    let bPos = boidPos[instanceIndex].xyz;
    let fwd = normalize(boidVel[instanceIndex].xyz + vec3f(0.0, 0.0, 1e-6));
    let upw = vec3f(0.0, 1.0, 0.0);
    let right = normalize(cross(upw, fwd));
    let up = cross(fwd, right);

    
    let thickness = 3.0;
    let local = in.pos * vec3f(0.07, 0.07 * thickness, 0.07);

    let world = bPos + local.x * fwd - local.y * right - local.z * up;
    var out: VertexOutput;
    out.fragPos = cameraUniforms.viewProjMat * vec4(world, 1.0);
    out.pos = world;
    out.nor = normalize(in.nor.x * fwd - in.nor.y / thickness * right - in.nor.z * up);
    out.uv = in.uv;
    return out;
}