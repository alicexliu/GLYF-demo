import { GlyfManager, GlyfOutput, parseGlyf } from 'glyf';
import { device } from '../renderer';
import { Material, createTexture } from '../stage/scene';

export const textureSize = 1024;

export async function loadTextures(mode: 'glyf' | 'png', urls: string[], sampler: GPUSampler) {
    const size = { width: textureSize, height: textureSize };
    const manager = mode === 'glyf' ? new GlyfManager(device, [size]) : undefined;
    const textures: GPUTexture[] = [];
    const materials: Material[] = [];
    const requests = new AbortController();
    const start = performance.now();
    let decodeMs = 0;
    let prepareMs = 0;

    function destroy() {
        for (const texture of textures) texture.destroy();
        for (const material of materials) material.pbrBuffer.destroy();
    }

    try {
        // Let the browser schedule both formats the same way before measuring texture preparation.
        const downloads = await Promise.all(urls.map(async url => {
            const response = await fetch(url, { cache: 'no-store', signal: requests.signal });
            if (!response.ok) throw new Error(`Texture request failed (${response.status}).`);
            return response.arrayBuffer();
        }));
        const downloadMs = performance.now() - start;
        const assetBytes = downloads.reduce((sum, bytes) => sum + bytes.byteLength, 0);

        for (const bytes of downloads) {
            const decodeStart = performance.now();
            const graph = mode === 'glyf' ? parseGlyf(bytes) : undefined;
            const bitmap = mode === 'png' ? await createImageBitmap(new Blob([bytes], { type: 'image/png' })) : undefined;
            decodeMs += performance.now() - decodeStart;

            const prepareStart = performance.now();
            let texture: GPUTexture;
            if (graph && manager) {
                const material = await manager.load(graph);
                try {
                    const albedo = material.getTexture(GlyfOutput.Albedo);
                    if (!albedo) throw new Error('GLYF did not generate an albedo texture.');

                    // Keep only the albedo sampled by the fish shader and free the graph's other outputs.
                    texture = device.createTexture({ size, format: albedo.format,
                        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
                    textures.push(texture);
                    const encoder = device.createCommandEncoder();
                    encoder.copyTextureToTexture({ texture: albedo }, { texture }, size);
                    device.queue.submit([encoder.finish()]);
                    await device.queue.onSubmittedWorkDone();
                } finally {
                    material.destroy();
                }
            } else {
                try {
                    if (!bitmap || bitmap.width !== textureSize || bitmap.height !== textureSize) {
                        throw new Error(`Expected a ${textureSize} × ${textureSize} PNG.`);
                    }
                    texture = createTexture(bitmap);
                    textures.push(texture);
                    await device.queue.onSubmittedWorkDone();
                } finally {
                    bitmap?.close();
                }
            }
            prepareMs += performance.now() - prepareStart;
            materials.push(new Material(texture.createView(), sampler));
        }

        const residentBytes = textures.reduce((bytes, texture) =>
            bytes + texture.width * texture.height * (texture.format === 'rgba16float' ? 8 : 4), 0);
        return { materials, destroy, stats: [assetBytes, downloadMs.toFixed(3), decodeMs.toFixed(3), prepareMs.toFixed(3),
            (performance.now() - start).toFixed(3), residentBytes] };
    } catch (error) {
        requests.abort();
        destroy();
        throw error;
    } finally {
        manager?.destroy();
    }
}
