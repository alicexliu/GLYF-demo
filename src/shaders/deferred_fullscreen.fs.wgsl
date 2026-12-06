@group(${bindGroup_scene}) @binding(0) var<uniform> cameraUniforms: CameraUniforms;

@group(${bindGroup_gBuffer}) @binding(0) var albedoTex: texture_2d<f32>;
@group(${bindGroup_gBuffer}) @binding(1) var normalTex: texture_2d<f32>;
@group(${bindGroup_gBuffer}) @binding(2) var depthTex: texture_depth_2d;

const PI: f32 = 3.141592653589793;

struct FragmentInput {
    @builtin(position) fragCoord: vec4f
};

// BSDF code
fn fresnelSchlick(cosTheta: f32, R: vec3f) -> vec3f {
    return R + (vec3f(1.0) - R) * pow(1.0 - cosTheta, 5.0);
}

// probability wh aligns with microfacets
fn distributionMicrofacet(nor: vec3f, wh: vec3f, roughness: f32) -> f32 {
    let a: f32 = roughness * roughness;
    let a2: f32 = a * a;
    let nh: f32 = dot(nor, wh);
    let D: f32 = nh * nh * (a2 - 1.0) + 1.0;
    return a2 / (PI * D * D);
}

fn geometricOcclusion(wo: vec3f, wi: vec3f, nor: vec3f, roughness: f32) -> f32 {
    let k: f32 = pow(roughness + 1.0, 2.0) / 8.0;
    let ndotwi: f32 = max(dot(nor, wi), 0.0);
    let ndotwo: f32 = max(dot(nor, wo), 0.0);
    let G_wi: f32 = ndotwi / max(ndotwi * (1.0 - k) + k, 0.0001);
    let G_wo: f32 = ndotwo / max(ndotwo * (1.0 - k) + k, 0.0001);
    // G_smith
    return G_wo * G_wi; 
}

struct attenLight { pos: vec3f, radius: f32, col: vec3f };

// one light above each tank
const NUM_LIGHTS = 6;
var<private> lights = array<attenLight, NUM_LIGHTS>(
    attenLight(vec3f(-5.7, 5.0, -4.0), 16.0, vec3f(0.247059, 0.411765, 0.94902) * 80.0),
    attenLight(vec3f(-5.7, 5.0, 4.0), 16.0, vec3f(0.7, 0.9, 1.0) * 80.0),
    attenLight(vec3f(8.5, 0.7, -2.5), 3.0, vec3f(0.7, 0.9, 1.0) * 6.0),
    attenLight(vec3f(4.4, 0.7, -2.5), 3.0, vec3f(0.7, 0.9, 1.0) * 6.0),
    attenLight(vec3f(8.5, 0.7, 2.5), 3.0, vec3f(0.7, 0.9, 1.0) * 6.0),
    attenLight(vec3f(4.4, 0.7, 2.5), 3.0, vec3f(0.7, 0.9, 1.0) * 6.0),
);

fn falloff(d: f32, radius: f32) -> f32 {
    let w = clamp(1.0 - pow(d / radius, 4.0), 0.0, 1.0);
    return w * w / (d * d + 1.0);
}

// RENDERING LIGHT TRANSPORT EQUATION
    // Lo(p, wo) = integral { f(p, wi, wo) * Li(p, wi) * ndotwi } dwi -> approximate with sums
    // where f = (k_d * f_lambert) + (k_s * f_cooktorrance)
    //         = (k_d * c / PI) + (k_s * DFG / (4 * wo dot n * wi dot n))
fn computeLo(worldPos : vec3f, nor: vec3f, wo: vec3f, baseCol : vec3f, lightPos : vec3f, lightCol : vec3f, radius : f32, roughness : f32, metallicness : f32) -> vec3f {

    // temp
    let attenuation : f32 = falloff(length(lightPos - worldPos), radius);

    let wi : vec3f = normalize(lightPos - worldPos);
    // half vector
    let wh : vec3f = normalize(wo + wi);

    // 0. radiance Li(p, wi) energy wavelength, in terms of rgb
    let Li : vec3f = lightCol * attenuation;

    // 1. ndotwi
    let cosTheta : f32 = max(dot(nor, wi), 0.);

    // 2. f(p, wi, wo)
    var f_lambert : vec3f = baseCol / PI;

    let D : f32 = distributionMicrofacet(nor, wh, roughness);
    let F0 : vec3f = mix(vec3f(0.04, 0.04, 0.04), baseCol, metallicness); // TODO F0???
    let F : vec3f = fresnelSchlick(max(dot(wh, wo), 0.0f), F0);
    let G : f32 = geometricOcclusion(wo, wi, nor, roughness);
    var f_cooktorrance : vec3f = D * F * G / (4. * max(0.0001, dot(wo, nor) * dot(wi, nor)));
    
    let k_s : vec3f = F;
    var k_d : vec3f = 1. - k_s;
    k_d *= (vec3f(1.0) - metallicness); // TODO

    // 3. combine them all 0-2
    let f : vec3f = k_d * f_lambert + k_s * f_cooktorrance;
    var Lo : vec3f = f * Li * cosTheta;

    return Lo;
}

fn aces(x: vec3f) -> vec3f {
    let a = 2.51; let b = 0.03; let c = 2.43; let d = 0.59; let e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3f(0.0), vec3f(1.0));
}

fn gammaCorrect(rgb: vec3<f32>) -> vec3f {
    let sRGB: vec3<f32> = aces(rgb);

    let gCorrected: vec3<f32> = pow(sRGB, vec3<f32>(1.0 / 2.2));
    return gCorrected;
}

// --------------------------------------------------------------------------




@fragment
fn main(in: FragmentInput) -> @location(0) vec4f
{
    let pixelCoord = vec2i(in.fragCoord.xy);

    let albedo = textureLoad(albedoTex, pixelCoord, 0);
    let normalTexel = textureLoad(normalTex, pixelCoord, 0);
    let normal = normalize(normalTexel.xyz);
    let depth = textureLoad(depthTex, pixelCoord, 0);

    // convert screen pixel coordinates into world space
    let ndcX = (in.fragCoord.x / cameraUniforms.screenDimensions.x) * 2.0 - 1.0;
    let ndcY = (1.0 - (in.fragCoord.y / cameraUniforms.screenDimensions.y)) * 2.0 - 1.0;
    let ndcPos = vec4f(ndcX, ndcY, depth, 1.0);

    let viewPosH = cameraUniforms.inverseProjMat * ndcPos;
    let viewPos = viewPosH.xyz / viewPosH.w;

    let r0 = vec3f(cameraUniforms.viewMat[0].x, cameraUniforms.viewMat[1].x, cameraUniforms.viewMat[2].x);
    let r1 = vec3f(cameraUniforms.viewMat[0].y, cameraUniforms.viewMat[1].y, cameraUniforms.viewMat[2].y);
    let r2 = vec3f(cameraUniforms.viewMat[0].z, cameraUniforms.viewMat[1].z, cameraUniforms.viewMat[2].z);
    let t  = cameraUniforms.viewMat[3].xyz;

    let eye = -(r0 * t.x + r1 * t.y + r2 * t.z);
    let worldPos = (r0 * viewPos.x + r1 * viewPos.y + r2 * viewPos.z) + eye;

   
    // lighting 
    // let lightPos = vec3f(10.0, 10.0, 0.0); // temp
    
    let wo = normalize(eye - worldPos);
    let baseCol = pow(albedo.rgb, vec3f(2.2));
    let ambientOcclusion : f32 = 0.05;
    var col = ambientOcclusion * baseCol;  // TODO
    for (var i = 0; i < NUM_LIGHTS; i++) {
        col += computeLo(worldPos, normal, wo, baseCol, lights[i].pos, lights[i].col, lights[i].radius, clamp(albedo.a, 0.05, 1.0), normalTexel.w);
    }

    var finalColor = gammaCorrect(col);
    // finalColor *= vec3f(0.6, 0.9, 1.3); // tint?
    return vec4(finalColor, 1);
}