import Stats from 'stats.js';
import { GUI } from 'dat.gui';

import { initWebGPU, device } from './renderer';
import { ClusteredDeferredRenderer } from './renderers/texture_render';
import { benchmarkAquarium, benchmarkModes } from './renderers/aquarium_benchmark';
import { seededRandom } from './benchmark';

import { setupLoaders, Scene, loadFishMesh, Material } from './stage/scene';
import { Camera } from './stage/camera';
import { Stage } from './stage/stage';
import { Boids } from './stage/boids';

import { GlyfManager, GlyfLOD } from 'glyf';

const params = new URLSearchParams(location.search);
const benchmark = benchmarkModes.find(mode => mode === params.get('benchmark'));

// get the GPU adapter + device
await initWebGPU(benchmark ? [1280, 720] : undefined, Boolean(benchmark));

// loader for gltf / image
setupLoaders();

const SCENE_PATH = './scenes/demo/aquarium.gltf';
// mode from the URL 
// (?mode=image / ?mode=glyf)
const TEXTURE_MODE = (benchmark ?? params.get('mode')) === 'image' ? 'image' : 'glyf';

let lodLevels: GlyfLOD[] = [
    { width: 1024, height: 1024, maxDistance: 15},
    { width: 512, height: 512, maxDistance: 30 },
    { width: 64, height: 64 },
];

const cacheSize = benchmark === 'cached' ? 12 * 1024 * 1024 : benchmark ? 0 : undefined;
const glyfManager = TEXTURE_MODE === 'glyf' ? new GlyfManager(device, lodLevels, undefined, cacheSize) : undefined;
const scene = new Scene();
await scene.loadGltf(SCENE_PATH, TEXTURE_MODE, glyfManager, benchmark ? 1024 : undefined);

// use the same starfish texture export on the fish in both modes
const fishSampler = device.createSampler({ magFilter: "linear", minFilter: "linear",
                                           addressModeU: "repeat", addressModeV: "repeat" });
const fishMaterial = glyfManager
    ? Material.fromGlyf(await glyfManager.load('./materials/starfish_yellow.glyf'), fishSampler)
    : await Material.fromImage('./scenes/demo/starfish_yellow.png', fishSampler);
scene.imageBytes += fishMaterial.imageBytes;
const fish = await loadFishMesh("./scenes/aquarium/fish/orange_fish.gltf", fishMaterial);
const random = benchmark ? seededRandom(9281) : Math.random;
const boids = new Boids(400, [-10, -1, -7], [-3, 5, 7], random); // box: 10.4, 8.08, 12.6


const camera = new Camera(!benchmark);
const stats = new Stats();
const stage = new Stage(scene, camera, stats);
const renderer = new ClusteredDeferredRenderer(stage, glyfManager, boids, fish, !benchmark);

if (benchmark) {
    await benchmarkAquarium(renderer, camera, scene, benchmark);
} else {
    stats.showPanel(0);
    document.body.appendChild(stats.dom);

    const gui = new GUI();
    // switch mode -> reloads page with new url parameter
    gui.add({ mode: TEXTURE_MODE }, 'mode', ['image', 'glyf'])
       .onChange((m: string) => location.search = `?mode=${m}`);
    gui.add({ 'go to stress test': () => location.href = './stress.html' }, 'go to stress test');
}
