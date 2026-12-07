import { createGpuTimer, downloadCsv, percentiles } from '../benchmark';
import { canvas, device } from '../renderer';
import { Camera } from '../stage/camera';
import { Scene } from '../stage/scene';
import { ClusteredDeferredRenderer } from './texture_render';

export const benchmarkModes = ['image', 'fixed', 'animated', 'lod', 'cached'] as const;
type BenchmarkMode = typeof benchmarkModes[number];

const warmupFrames = 24;
const sampleFrames = 60;
const dt = 1 / 60;
const cameraStops = [20, 8, 0];

export async function benchmarkAquarium(renderer: ClusteredDeferredRenderer, camera: Camera, scene: Scene, mode: BenchmarkMode) {
    const panel = document.createElement('section');
    panel.style.cssText = 'position: fixed; top: 1rem; left: 1rem; padding: .75rem; background: white';
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    panel.append(status);
    document.body.append(panel);

    const timer = createGpuTimer(device, sampleFrames, 5);
    const manager = renderer.glyfManager;
    const animateTextures = mode !== 'image' && mode !== 'fixed';
    const rows: (string | number)[][] = [['mode', 'camera_x', 'canvas_width', 'canvas_height',
        'texture_gpu_p50_ms', 'texture_gpu_p95_ms', 'frame_gpu_p50_ms', 'frame_gpu_p95_ms',
        'gpu_samples', 'png_texture_bytes', 'glyf_texture_bytes', 'lod_ready_ms']];
    let frame = 0;

    try {
        // GLYF queues cache changes after loading materials and swapping LODs.
        await manager?.['cacheWork'];
        await device.queue.onSubmittedWorkDone();

        for (const x of cameraStops) {
            status.textContent = `Measuring ${mode} at camera x = ${x}…`;
            camera.cameraPos.set([x, 0, 0]);
            camera.onFrame(0);

            let lodReadyMs: number | string = '';
            if ((mode === 'lod' || mode === 'cached') && manager) {
                const start = performance.now();
                await manager.updateLods([x, 0, 0]);
                await manager['cacheWork'];
                await device.queue.onSubmittedWorkDone();
                lodReadyMs = (performance.now() - start).toFixed(3);
            }

            for (let i = -warmupFrames; i < sampleFrames; i++) {
                await new Promise(requestAnimationFrame);
                renderer.draw({
                    dt, time: animateTextures ? frame * dt : undefined,
                    timing: timer && i >= 0 ? { timer, sample: i } : undefined,
                });
                frame++;
                if ((i + warmupFrames + 1) % 4 === 0) await device.queue.onSubmittedWorkDone();
            }
            const [textureTimes, , , frameTimes] = await timer?.read() ?? [[], [], [], []];
            const textureStats = animateTextures ? percentiles(textureTimes) : ['', ''];
            rows.push([mode, x, canvas.width, canvas.height, ...textureStats, ...percentiles(frameTimes),
                frameTimes.length, scene.imageBytes, manager?.getStats().allocatedImageBytes ?? 0, lodReadyMs]);
        }

        status.textContent = `Finished ${mode}.${timer ? '' : ' GPU timestamps are unavailable.'} `;
        const download = document.createElement('button');
        download.textContent = 'Download CSV';
        download.onclick = () => downloadCsv(`glyf-aquarium-${mode}.csv`, rows);
        panel.append(download);
    } catch (error) {
        status.textContent = `Benchmark failed. ${error}`;
    } finally {
        timer?.destroy();
    }
}
