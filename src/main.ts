import Stats from 'stats.js';
import { GUI } from 'dat.gui';

import { initWebGPU, Renderer, device } from './renderer';
import { ClusteredDeferredRenderer } from './renderers/texture_render';

import { setupLoaders, Scene } from './stage/scene';
import { Camera } from './stage/camera';
import { Stage } from './stage/stage';

import { GlyfManager, GlyfLOD } from 'glyf';

// get the GPU adapter + device
await initWebGPU();

// loader for gltf / image
setupLoaders();

const SCENE_PATH = './scenes/demo/aquarium.gltf';
const TEXTURE_MODE: 'image' | 'glyf' = 'glyf';

let lodLevels: GlyfLOD[] = [
    { width: 1024, height: 1024, maxDistance: 20},
    { width: 512, height: 512, maxDistance: 40 },
    { width: 256, height: 256 },
];

let glyfManager = new GlyfManager(device, lodLevels);
let scene = new Scene();
await scene.loadGltf(SCENE_PATH, TEXTURE_MODE, glyfManager);

const camera = new Camera();
const stats = new Stats();
stats.showPanel(0);
document.body.appendChild(stats.dom);

const gui = new GUI();

const stage = new Stage(scene, camera, stats);

var renderer: Renderer | undefined;


function setRenderer(mode: string) {
    renderer?.stop();

    renderer = new ClusteredDeferredRenderer(stage, glyfManager);
}

const renderModes = { defTex: 'default texture'};
let renderModeController = gui.add({ mode: renderModes.defTex }, 'mode', renderModes);
renderModeController.onChange(setRenderer);

setRenderer(renderModeController.getValue());
