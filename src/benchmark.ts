export function createGpuTimer(device: GPUDevice, samples: number, marksPerSample: number) {
    if (!device.features.has("timestamp-query")) return undefined;

    const querySet = device.createQuerySet({ type: "timestamp", count: samples * marksPerSample });
    const size = querySet.count * BigUint64Array.BYTES_PER_ELEMENT;
    const resolved = device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    const readback = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });

    return {
        mark(encoder: GPUCommandEncoder, index: number) {
            encoder.beginComputePass({ timestampWrites: { querySet, endOfPassWriteIndex: index } }).end();
        },
        endPass(index: number) {
            return { querySet, endOfPassWriteIndex: index };
        },
        async read() {
            const encoder = device.createCommandEncoder();
            encoder.resolveQuerySet(querySet, 0, querySet.count, resolved, 0);
            encoder.copyBufferToBuffer(resolved, 0, readback, 0, size);
            device.queue.submit([encoder.finish()]);
            await readback.mapAsync(GPUMapMode.READ);

            const timestamps = new BigUint64Array(readback.getMappedRange());
            const times: number[][] = Array.from({ length: marksPerSample - 1 }, () => []);
            for (let i = 0; i < timestamps.length; i += marksPerSample) {
                const marks = timestamps.subarray(i, i + marksPerSample);
                if (marks[0] === 0n || marks.some((mark, j) => j > 0 && mark < marks[j - 1])) continue;

                for (let j = 1; j < marksPerSample; j++) {
                    times[j - 1].push(Number(marks[j] - marks[0]) / 1e6);
                }
            }
            readback.unmap();
            return times;
        },
        destroy() {
            querySet.destroy();
            resolved.destroy();
            readback.destroy();
        },
    };
}

export type GpuTimer = NonNullable<ReturnType<typeof createGpuTimer>>;

export function percentiles(samples: number[]) {
    const sorted = [...samples].sort((a, b) => a - b);
    return [0.5, 0.95].map(p => sorted[Math.ceil(sorted.length * p) - 1]?.toFixed(4) ?? '');
}

export function downloadCsv(filename: string, rows: (string | number)[][]) {
    const csv = rows.map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function seededRandom(seed: number) {
    return () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 0x100000000;
    };
}
