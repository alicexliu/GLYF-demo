import Stats from 'stats.js';
import { GUI } from 'dat.gui';

import { initWebGPU, Renderer, device } from './renderer';
import { ClusteredDeferredRenderer } from './renderers/texture_render';

import { setupLoaders, Scene } from './stage/scene';
import { Camera } from './stage/camera';
import { Stage } from './stage/stage';
import { Lights } from './stage/lights';

import { GlyfManager } from 'glyf';

// get the GPU adapter + device
await initWebGPU();

// loader for gltf / image
setupLoaders();

const SCENE_PATH = './scenes/sponza/Sponza.gltf';
const TEXTURE_MODE: 'image' | 'glyf' = 'glyf';

let glyfManager = new GlyfManager(device);
let scene = new Scene();
await scene.loadGltf(SCENE_PATH, TEXTURE_MODE, glyfManager);

const camera = new Camera();
const lights = new Lights(camera);
const stats = new Stats();
stats.showPanel(0);
document.body.appendChild(stats.dom);

const gui = new GUI();

const stage = new Stage(scene, lights, camera, stats);

var renderer: Renderer | undefined;


function setRenderer(mode: string) {
    renderer?.stop();

    renderer = new ClusteredDeferredRenderer(stage, glyfManager);
}

const renderModes = { defTex: 'default texture'};
let renderModeController = gui.add({ mode: renderModes.defTex }, 'mode', renderModes);
renderModeController.onChange(setRenderer);

setRenderer(renderModeController.getValue());
