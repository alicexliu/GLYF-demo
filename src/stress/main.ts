import Stats from 'stats.js';

import { initWebGPU } from '../renderer';
import { Scene } from '../stage/scene';
import { Camera } from '../stage/camera';
import { Stage } from '../stage/stage';
import { StressRenderer } from './stress_renderer';

await initWebGPU();

const stats = new Stats();
document.body.appendChild(stats.dom);

new StressRenderer(new Stage(new Scene(), new Camera(), stats));
