import Stats from 'stats.js';
import { GUI } from 'dat.gui';

import { initWebGPU, Renderer, device } from './renderer';
import { ClusteredDeferredRenderer } from './renderers/texture_render';

import { setupLoaders, Scene, loadFishMesh, Material } from './stage/scene';
import { Camera } from './stage/camera';
import { Stage } from './stage/stage';
import { Boids } from './stage/boids';

import { GlyfManager, GlyfLOD } from 'glyf';

// get the GPU adapter + device
await initWebGPU();

// loader for gltf / image
setupLoaders();

const SCENE_PATH = './scenes/demo/aquarium.gltf';
// mode from the URL 
// (?mode=image / ?mode=glyf)
const TEXTURE_MODE: 'image' | 'glyf' = new URLSearchParams(location.search).get('mode') === 'image' ? 'image' : 'glyf';

let lodLevels: GlyfLOD[] = [
    { width: 1024, height: 1024, maxDistance: 15},
    { width: 512, height: 512, maxDistance: 30 },
    { width: 64, height: 64 },
];

let glyfManager = new GlyfManager(device, lodLevels);
let scene = new Scene();
await scene.loadGltf(SCENE_PATH, TEXTURE_MODE, glyfManager);

// todo
const fishSampler = device.createSampler({ magFilter: "linear", minFilter: "linear",
                                           addressModeU: "repeat", addressModeV: "repeat" });
const fishGlyf = await glyfManager.load("./materials/starfish_yellow.glyf");
const fishMaterial = Material.fromGlyf(fishGlyf, fishSampler);
const fish = await loadFishMesh("./scenes/aquarium/fish/orange_fish.gltf", fishMaterial);
const boids = new Boids(400, [-11, -2, -8], [-4, 6, 8]); // box: 10.4, 8.08, 12.6


const camera = new Camera();
const stats = new Stats();
stats.showPanel(0);
document.body.appendChild(stats.dom);

const gui = new GUI();

const stage = new Stage(scene, camera, stats);

var renderer: Renderer | undefined;


function setRenderer() {
    renderer?.stop();

    renderer = new ClusteredDeferredRenderer(stage, glyfManager, boids, fish);
}

// switch mode -> reloads page with new url parameter
gui.add({ mode: TEXTURE_MODE }, 'mode', ['image', 'glyf'])
   .onChange((m: string) => location.search = `?mode=${m}`);
gui.add({ 'go to stress test': () => location.href = './stress.html' }, 'go to stress test');

setRenderer();
