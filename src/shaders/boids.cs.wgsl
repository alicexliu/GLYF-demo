const rule1Distance: f32 = 1.2; // cohesion
const rule2Distance: f32 = 0.6;  // separation
const rule3Distance: f32 = .7; // alignment

const rule1Scale: f32 = 0.01;
const rule2Scale: f32 = 0.02;
const rule3Scale: f32 = 0.02;

const maxSpeed: f32 = 0.5;


struct SimParams {
    dt: f32,
    numBoids: u32,
    pad0: f32,
    pad1: f32,
    boundsMin: vec4f,
    boundsMax: vec4f,
};


@group(0) @binding(0) var<uniform> sim: SimParams;
@group(0) @binding(1) var<storage, read_write> pos: array<vec4f>;
@group(0) @binding(2) var<storage, read> vel1: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> vel2: array<vec4f>;


fn computeVelocityChange(iSelf: u32) -> vec3f {
    let selfPos = pos[iSelf].xyz;

    var perceivedCenter = vec3f(0.0);
    var neighborCount1 = 0.0;
    var avoider = vec3f(0.0);
    var perceivedVelocity = vec3f(0.0);
    var neighborCount3 = 0.0;

    for (var i = 0u; i < sim.numBoids; i++) {
        if (i == iSelf) { continue; }

        let otherPos = pos[i].xyz;
        let dist = length(otherPos - selfPos);

        if (dist < rule1Distance) {
            perceivedCenter += otherPos;
            neighborCount1 += 1.0;
        }
        if (dist < rule2Distance) {
            avoider -= (otherPos - selfPos);
        }
        if (dist < rule3Distance) {
            perceivedVelocity += vel1[i].xyz;
            neighborCount3 += 1.0;
        }
    }

    var v1 = vec3f(0.0);
    if (neighborCount1 > 1e-4) {
        v1 = (perceivedCenter / neighborCount1 - selfPos) * rule1Scale;
    }
    let v2 = avoider * rule2Scale;
    var v3 = vec3f(0.0);
    if (neighborCount3 > 1e-4) {
        v3 = perceivedVelocity / neighborCount3 * rule3Scale;
    }
    return v1 + v2 + v3;
}


@compute @workgroup_size(128)
fn updateVelocity(@builtin(global_invocation_id) id: vec3u) {
    let iSelf = id.x;
    if (iSelf >= sim.numBoids) { return; }

    var v = vel1[iSelf].xyz + computeVelocityChange(iSelf);
    let speed = length(v);
    let minSpeed = 0.2;
    if (speed > 0.0) {
        let clampedSpeed = clamp(speed, minSpeed, maxSpeed);
        v = (v / speed) * clampedSpeed;
    }

    v = mix(vel1[iSelf].xyz, v, 0.2);
    vel2[iSelf] = vec4f(v, 0.0);
}

// todo: add big fish avoid logic 

@compute @workgroup_size(128)
fn updatePosition(@builtin(global_invocation_id) id: vec3u) {
    let i = id.x;
    if (i >= sim.numBoids) { return; }

    var p = pos[i].xyz + vel2[i].xyz * sim.dt;

    p = select(p, sim.boundsMax.xyz, p < sim.boundsMin.xyz);
    p = select(p, sim.boundsMin.xyz, p > sim.boundsMax.xyz);
    
    pos[i] = vec4f(p, 1.0);
}
