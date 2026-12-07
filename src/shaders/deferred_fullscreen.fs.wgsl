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
const NUM_LIGHTS = 7;
var<private> lights = array<attenLight, NUM_LIGHTS>(
    attenLight(vec3f(-9, 2.5, 0), 9.0, vec3f(0.247059, 0.411765, 0.94902) * 60.0),
    attenLight(vec3f(-5.7, 2.0, -4.0), 9.0, vec3f(0.247059, 0.411765, 0.94902) * 60.0),
    attenLight(vec3f(-5.7, 2.0, 4.0), 9.0, vec3f(0.7, 0.9, 1.0) * 60.0),
    attenLight(vec3f(8.5, 0.0, -2.), 2.2, vec3f(0.7, 0.9, 1.0) * 12.0),
    attenLight(vec3f(4.4, 0.0, -2.), 2.2, vec3f(0.7, 0.9, 1.0) * 12.0),
    attenLight(vec3f(8.5, 0.0, 2.), 2.2, vec3f(0.7, 0.9, 1.0) * 12.0),
    attenLight(vec3f(4.4, 0.0, 2.), 2.2, vec3f(0.7, 0.9, 1.0) * 12.0),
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
// LIGHT DEBUG VISUALIZER
// --------------------------------------------------------------------------
const DEBUG_LIGHTS: bool = true;        // Master toggle
const COLOR_BY_INDEX: bool = true;      // true = color by array index; false = actual light color
const SHOW_DROP_LINES: bool = true;     // Vertical plumb line + surface bullseye under each light
const SHOW_RADIUS_RINGS: bool = true;   // Surface contour ring where light radius ends
const LIGHT_MARKER_RADIUS: f32 = 0.20;  // World-space size of the 3D light orbs

fn debugLightColor(idx: i32, lightCol: vec3f) -> vec3f {
    if (!COLOR_BY_INDEX) {
        return lightCol / max(max(lightCol.r, max(lightCol.g, lightCol.b)), 0.001);
    }
    switch (idx % 7) {
        case 0:  { return vec3f(1.00, 0.25, 0.25); } // [0] Red
        case 1:  { return vec3f(1.00, 0.25, 0.25); } // [0] Red
        case 2:  { return vec3f(1.00, 0.60, 0.15); } // [1] Orange
        case 3:  { return vec3f(1.00, 0.92, 0.20); } // [2] Yellow
        case 4:  { return vec3f(0.25, 0.95, 0.35); } // [3] Green
        case 5:  { return vec3f(0.20, 0.85, 1.00); } // [4] Cyan
        default: { return vec3f(0.95, 0.30, 1.00); } // [5] Magenta
    }
}

fn raySphereIntersect(ro: vec3f, rd: vec3f, center: vec3f, radius: f32) -> f32 {
    let oc = ro - center;
    let b = dot(oc, rd);
    let c = dot(oc, oc) - radius * radius;
    let h = b * b - c;
    if (h < 0.0) {
        return -1.0;
    }
    let tNear = -b - sqrt(h);
    if (tNear > 0.0) {
        return tNear;
    }
    return -1.0;
}

fn renderLightDebug(baseColor: vec3f, eye: vec3f, worldPos: vec3f, depth: f32) -> vec3f {
    if (!DEBUG_LIGHTS) {
        return baseColor;
    }

    var outCol = baseColor;
    let isBackground = depth >= 0.99999;
    let rayVec = worldPos - eye;
    let sceneDist = select(length(rayVec), 1e9, isBackground);
    let rd = normalize(rayVec);

    var hasSolidOrb = false;
    var closestOrbT = sceneDist;
    var solidOrbCol = vec3f(0.0);
    var xrayAccum = vec3f(0.0);
    var xrayAlpha = 0.0;

    for (var i = 0; i < NUM_LIGHTS; i++) {
        let lPos = lights[i].pos;
        let lRad = lights[i].radius;
        let markerCol = debugLightColor(i, lights[i].col);

        // 1. Surface overlays (radius cutoff contour + bullseye directly beneath light)
        if (!isBackground) {
            if (SHOW_RADIUS_RINGS) {
                let distToLight = length(worldPos - lPos);
                let ringWidth = 0.025 + 0.002 * sceneDist;
                let ringMask = 1.0 - smoothstep(0.0, ringWidth, abs(distToLight - lRad));
                outCol = mix(outCol, markerCol, ringMask * 0.65);
            }

            if (SHOW_DROP_LINES && worldPos.y <= lPos.y) {
                let horizDist = length(worldPos.xz - lPos.xz);
                let centerDot = 1.0 - smoothstep(0.05, 0.08, horizDist);
                let targetRing = 1.0 - smoothstep(0.0, 0.025, abs(horizDist - 0.18));
                outCol = mix(outCol, markerCol, max(centerDot, targetRing * 0.85));
            }
        }

        // 2. 3D dashed vertical plumb line from light straight down
        if (SHOW_DROP_LINES) {
            let ocXZ = eye.xz - lPos.xz;
            let rdXZ = rd.xz;
            let denom = dot(rdXZ, rdXZ);
            if (denom > 1e-6) {
                let tLine = -dot(ocXZ, rdXZ) / denom;
                if (tLine > 0.0 && tLine < sceneDist) {
                    let pRay = eye + rd * tLine;
                    if (pRay.y <= lPos.y && pRay.y >= lPos.y - lRad) {
                        let distXZ = length(pRay.xz - lPos.xz);
                        let lineWidth = 0.012 + 0.0012 * tLine;
                        if (distXZ < lineWidth && fract(pRay.y * 3.0) < 0.55) {
                            outCol = mix(outCol, markerCol, 0.85);
                        }
                    }
                }
            }
        }

        // 3. 3D Orb at light position (solid if visible, X-ray ring if behind geometry)
        let tHit = raySphereIntersect(eye, rd, lPos, LIGHT_MARKER_RADIUS);
        if (tHit > 0.0) {
            let hitPos = eye + rd * tHit;
            let hitNor = normalize(hitPos - lPos);
            let ndotv = abs(dot(hitNor, rd));

            if (tHit < closestOrbT) {
                closestOrbT = tHit;
                hasSolidOrb = true;
                let rimDarken = smoothstep(0.15, 0.35, ndotv);
                let coreHighlight = mix(markerCol, vec3f(1.0), 0.35 * pow(ndotv, 3.0));
                solidOrbCol = coreHighlight * rimDarken;
            } else if (tHit >= sceneDist) {
                let xrayRing = (1.0 - smoothstep(0.0, 0.35, ndotv)) * 0.6;
                xrayAccum += markerCol * xrayRing;
                xrayAlpha = max(xrayAlpha, xrayRing);
            }
        }
    }

    outCol = mix(outCol, clamp(xrayAccum, vec3f(0.0), vec3f(1.0)), xrayAlpha);
    if (hasSolidOrb) {
        outCol = solidOrbCol;
    }
    return outCol;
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
    let ambientOcclusion : f32 = 0.07;
    var col = ambientOcclusion * baseCol;  // TODO
    for (var i = 0; i < NUM_LIGHTS; i++) {
        col += computeLo(worldPos, normal, wo, baseCol, lights[i].pos, lights[i].col, lights[i].radius, clamp(albedo.a, 0.05, 1.0), normalTexel.w);
    }

    var finalColor = gammaCorrect(col);
    // finalColor *= vec3f(0.7, 1.0, 1.1); // tint?
    // finalColor = renderLightDebug(finalColor, eye, worldPos, depth);
    return vec4(finalColor, 1);
}