import Stats from 'stats.js';
import { createGpuTimer, downloadCsv, percentiles, seededRandom } from '../benchmark';
import { device, initWebGPU } from '../renderer';
import { ClusteredDeferredRenderer } from '../renderers/texture_render';
import { Boids } from '../stage/boids';
import { Camera } from '../stage/camera';
import { Material, Scene, loadFishMesh, setupLoaders } from '../stage/scene';
import { Stage } from '../stage/stage';
import { loadTextures, textureSize } from './textures';

const run = document.querySelector<HTMLButtonElement>('#run')!;
const download = document.querySelector<HTMLButtonElement>('#download')!;
const status = document.querySelector('#status')!;

const counts = [12, 24, 48, 96, 128];
const fishCount = 400;
const warmupFrames = 24;
const sampleFrames = 60;
const dt = 1 / 60;

// The texture export folder has a trailing space in its name.
const assets = import.meta.glob<string>('../../glyf-demo-textures /100_textures/*.{glyf,png}', {
    eager: true, import: 'default', query: '?url&no-inline',
});
const pairs = Array.from({ length: counts[counts.length - 1] }, (_, i) => {
    const path = `../../glyf-demo-textures /100_textures/${i + 1}`;
    return { glyf: assets[`${path}.glyf`], png: assets[`${path}.png`] };
});

async function main() {
    const missing = pairs.findIndex(pair => !pair.glyf || !pair.png);
    if (missing !== -1) throw new Error(`Missing GLYF or PNG for texture ${missing + 1} in 100_textures.`);

    await initWebGPU([1280, 720], true);
    setupLoaders();

    // Only the tank walls and floor are needed behind the school of fish.
    const scene = new Scene();
    await scene.loadGltf('./scenes/demo/aquarium.gltf', 'image', undefined, textureSize, ['aquarium1', 'sand1', 'walls2']);
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });
    const previewMaterial = await Material.fromImage('./scenes/demo/starfish_yellow.png', sampler);
    const fish = await loadFishMesh('./scenes/aquarium/fish/orange_fish.gltf', previewMaterial);
    const boids = new Boids(fishCount, [-10, -1, -7], [-3, 5, 7], seededRandom(9281));
    const camera = new Camera(false);
    camera.onFrame(0);
    const renderer = new ClusteredDeferredRenderer(new Stage(scene, camera, new Stats()), undefined, boids, fish, false);
    renderer.draw({ dt: 0 });
    await device.queue.onSubmittedWorkDone();

    run.disabled = false;
    status.textContent = device.features.has('timestamp-query') ? 'Ready.' : 'Ready. GPU timestamps are unavailable.';
    run.addEventListener('click', async () => {
        run.disabled = download.disabled = true;
        const timer = createGpuTimer(device, sampleFrames, 5);
        const rows: (string | number)[][] = [['mode', 'textures', 'fish', 'texture_resolution', 'asset_bytes',
            'download_ms', 'parse_or_decode_ms', 'generate_or_upload_ms', 'textures_ready_ms', 'resident_texture_bytes',
            'cpu_frame_p50_ms', 'cpu_frame_p95_ms', 'boids_gpu_p50_ms', 'boids_gpu_p95_ms',
            'geometry_gpu_p50_ms', 'geometry_gpu_p95_ms', 'lighting_gpu_p50_ms', 'lighting_gpu_p95_ms',
            'frame_gpu_p50_ms', 'frame_gpu_p95_ms', 'gpu_samples']];

        try {
            for (const count of counts) {
                for (const mode of ['glyf', 'png'] as const) {
                    status.textContent = `Loading ${count} ${mode.toUpperCase()} textures…`;
                    const batch = await loadTextures(mode, pairs.slice(0, count).map(pair => pair[mode]), sampler);
                    try {
                        status.textContent = `Measuring ${count} ${mode.toUpperCase()} textures on ${fishCount} fish…`;
                        boids.reset();
                        const cpuTimes: number[] = [];
                        for (let i = -warmupFrames; i < sampleFrames; i++) {
                            await new Promise(requestAnimationFrame);
                            const start = performance.now();
                            renderer.draw({ dt, fishMaterials: batch.materials,
                                timing: timer && i >= 0 ? { timer, sample: i } : undefined });
                            if (i >= 0) cpuTimes.push(performance.now() - start);
                            if ((i + warmupFrames + 1) % 4 === 0) await device.queue.onSubmittedWorkDone();
                        }
                        const [beginBoids, endBoids, endGeometry, endFrame] = await timer?.read() ?? [[], [], [], []];
                        rows.push([mode, count, fishCount, textureSize, ...batch.stats, ...percentiles(cpuTimes),
                            ...percentiles(endBoids.map((end, i) => end - beginBoids[i])),
                            ...percentiles(endGeometry.map((end, i) => end - endBoids[i])),
                            ...percentiles(endFrame.map((end, i) => end - endGeometry[i])),
                            ...percentiles(endFrame), endFrame.length]);
                    } finally {
                        batch.destroy();
                    }
                }
            }
            download.onclick = () => downloadCsv('glyf-fish-stress.csv', rows);
            download.disabled = false;
            status.textContent = `Finished ${counts.length * 2} cases.${timer ? '' : ' GPU timestamps are unavailable.'}`;
        } catch (error) {
            status.textContent = `Benchmark failed. ${error}`;
        } finally {
            timer?.destroy();
            run.disabled = false;
        }
    });
}

await main().catch(error => status.textContent = String(error));
