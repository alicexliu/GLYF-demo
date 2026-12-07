import { GlyfManager, GlyfOutput, parseGlyf } from 'glyf';
import { device } from '../renderer';
import { Material, createTexture } from '../stage/scene';

export const textureSize = 1024;

export async function loadTextures(mode: 'glyf' | 'png', urls: string[], sampler: GPUSampler) {
    const size = { width: textureSize, height: textureSize };
    const manager = mode === 'glyf' ? new GlyfManager(device, [size]) : undefined;
    const textures: GPUTexture[] = [];
    const materials: Material[] = [];
    const bitmaps: (ImageBitmap | undefined)[] = [];
    const requests = new AbortController();
    const start = performance.now();

    function destroy() {
        for (const texture of textures) texture.destroy();
        for (const material of materials) material.pbrBuffer.destroy();
    }

    try {
        // 1. Concurrent network download
        const downloads = await Promise.all(urls.map(async url => {
            const response = await fetch(url, { cache: 'no-store', signal: requests.signal });
            if (!response.ok) throw new Error(`Texture request failed (${response.status}).`);
            return response.arrayBuffer();
        }));
        const downloadMs = performance.now() - start;
        const assetBytes = downloads.reduce((sum, bytes) => sum + bytes.byteLength, 0);

        // 2. Concurrent PNG worker decode vs. GLYF binary parse
        const decodeStart = performance.now();
        const graphs = mode === 'glyf'
            ? downloads.map(bytes => parseGlyf(bytes))
            : [];
        if (mode === 'png') {
            await Promise.all(downloads.map(async (bytes, i) => {
                bitmaps[i] = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
            }));
        }
        const decodeMs = performance.now() - decodeStart;

        // 3. GPU generation / upload + single synchronization barrier
        const prepareStart = performance.now();
        if (mode === 'glyf' && manager) {
            for (const graph of graphs) {
                const material = await manager.load(graph);
                try {
                    const albedo = material.getTexture(GlyfOutput.Albedo);
                    if (!albedo) throw new Error('GLYF did not generate an albedo texture.');

                    const texture = device.createTexture({
                        size,
                        format: albedo.format,
                        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
                    });
                    textures.push(texture);
                    const encoder = device.createCommandEncoder();
                    encoder.copyTextureToTexture({ texture: albedo }, { texture }, size);
                    device.queue.submit([encoder.finish()]);
                    materials.push(new Material(texture.createView(), sampler));
                } finally {
                    material.destroy();
                }
            }
        } else {
            for (const bitmap of bitmaps) {
                if (!bitmap || bitmap.width !== textureSize || bitmap.height !== textureSize) {
                    throw new Error(`Expected a ${textureSize} × ${textureSize} PNG.`);
                }
                const texture = createTexture(bitmap);
                textures.push(texture);
                materials.push(new Material(texture.createView(), sampler));
                bitmap.close();
            }
        }
        await device.queue.onSubmittedWorkDone();
        const prepareMs = performance.now() - prepareStart;

        const residentBytes = textures.reduce((bytes, texture) =>
            bytes + texture.width * texture.height * (texture.format === 'rgba16float' ? 8 : 4), 0);
        return {
            materials,
            destroy,
            stats: [
                assetBytes,
                downloadMs.toFixed(3),
                decodeMs.toFixed(3),
                prepareMs.toFixed(3),
                (performance.now() - start).toFixed(3),
                residentBytes,
            ],
        };
    } catch (error) {
        requests.abort();
        destroy();
        throw error;
    } finally {
        for (const bitmap of bitmaps) bitmap?.close();
        manager?.destroy();
    }
}