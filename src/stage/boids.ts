import { device } from '../renderer';
import boidsRaw from '../shaders/boids.cs.wgsl?raw';

export class Boids {
    private numBoids: number;
    private readonly initialPositions: Float32Array<ArrayBuffer>;

    // buffers
    posBuffer: GPUBuffer;
    velBuffer0: GPUBuffer;
    velBuffer1: GPUBuffer;
    simBuffer: GPUBuffer;

    private updateVelPipeline: GPUComputePipeline;
    private updatePosPipeline: GPUComputePipeline;
    private bindGroups: [GPUBindGroup, GPUBindGroup];

    // for rendering
    renderLayout: GPUBindGroupLayout;
    private renderBindGroups: [GPUBindGroup, GPUBindGroup]; 


    // ping pong 
    private current: 0 | 1 = 0;

    constructor(numBoids: number, boundsMin: [number, number, number], boundsMax: [number, number, number], random = Math.random) {
        this.numBoids = numBoids;

        const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.VERTEX;
        
        const boidsSize = 4 * 4 * numBoids; // vec4 floats 
        // make buffers 
        this.posBuffer = device.createBuffer({
            size: boidsSize,
            usage,
        });
        this.velBuffer0 = device.createBuffer({
            size: boidsSize,
            usage,
        });
        this.velBuffer1 = device.createBuffer({
            size: boidsSize,
            usage,
        });

        // initialize with random positions 
        const positions = new Float32Array(numBoids * 4);
            for (let i = 0; i < numBoids; i++) {
                positions[i * 4 + 0] = boundsMin[0] + random() * (boundsMax[0] - boundsMin[0]);
                positions[i * 4 + 1] = boundsMin[1] + random() * (boundsMax[1] - boundsMin[1]);
                positions[i * 4 + 2] = boundsMin[2] + random() * (boundsMax[2] - boundsMin[2]);
                positions[i * 4 + 3] = 1;
            }
        this.initialPositions = positions;
        device.queue.writeBuffer(this.posBuffer, 0, this.initialPositions);

        
        // const velocities = new Float32Array(numBoids * 4);
        // for (let i = 0; i < numBoids; i++) {
        //     velocities[i * 4 + 0] = Math.random() * 2 - 1;
        //     velocities[i * 4 + 1] = Math.random() * 2 - 1;
        //     velocities[i * 4 + 2] = Math.random() * 2 - 1;
        // }
        // device.queue.writeBuffer(this.velBuffer0, 0, velocities);

        this.simBuffer = device.createBuffer({
            size: 48,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(this.simBuffer, 16, new Float32Array([...boundsMin, 0, ...boundsMax, 0]));


        // make compute pipelines
        const layout = device.createBindGroupLayout({
            entries: [
                { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } }, // sim
                { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }, // pos
                { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } }, // vel1
                { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }, // vel2
            ],
        });

        const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

        this.updateVelPipeline = device.createComputePipeline({
            layout: pipelineLayout,
            compute: {
                module: device.createShaderModule({ code: boidsRaw }),
                entryPoint: 'updateVelocity',
            },
        });

        this.updatePosPipeline = device.createComputePipeline({
            layout: pipelineLayout,
            compute: {
                module: device.createShaderModule({ code: boidsRaw }),
                entryPoint: 'updatePosition',
            },
        });

        // bind groups 
        const bindGroups = (read: GPUBuffer, write: GPUBuffer) => device.createBindGroup({
            layout,
            entries: [
                { binding: 0, resource: { buffer: this.simBuffer } },
                { binding: 1, resource: { buffer: this.posBuffer } },
                { binding: 2, resource: { buffer: read } },
                { binding: 3, resource: { buffer: write } },
            ],
        });

        this.bindGroups = [bindGroups(this.velBuffer0, this.velBuffer1), bindGroups(this.velBuffer1, this.velBuffer0)];

        // rendering 
        this.renderLayout = device.createBindGroupLayout({
            entries: [
                { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } }, // pos
                { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } }, // vel
            ],
        });
        this.renderBindGroups = [
            device.createBindGroup({
                layout: this.renderLayout,
                entries: [
                    { binding: 0, resource: { buffer: this.posBuffer } },
                    { binding: 1, resource: { buffer: this.velBuffer0 } },
                ],
            }),
            device.createBindGroup({
                layout: this.renderLayout,
                entries: [
                    { binding: 0, resource: { buffer: this.posBuffer } },
                    { binding: 1, resource: { buffer: this.velBuffer1 } },
                ],
            }),
        ];
    } // end of constructor

    get renderBindGroup() { return this.renderBindGroups[this.current]; }
    get count() { return this.numBoids; }

    // Start every benchmark case from the same simulation state.
    reset() {
        const velocities = new Float32Array(this.initialPositions.length);
        device.queue.writeBuffer(this.posBuffer, 0, this.initialPositions);
        device.queue.writeBuffer(this.velBuffer0, 0, velocities);
        device.queue.writeBuffer(this.velBuffer1, 0, velocities);
        this.current = 0;
    }
    


    // step simulation 
    step(commandEncoder: GPUCommandEncoder, dt: number, timestampWrites?: GPUComputePassTimestampWrites) {
        // sim info 
        const params = new ArrayBuffer(8);
        new Float32Array(params, 0, 1)[0] = dt;
        new Uint32Array(params, 4, 1)[0] = this.numBoids;
        device.queue.writeBuffer(this.simBuffer, 0, params);

        const workgroups = Math.ceil(this.numBoids / 128);
        
        const pass = commandEncoder.beginComputePass({ label: "boids step", timestampWrites });
        pass.setBindGroup(0, this.bindGroups[this.current]);
        pass.setPipeline(this.updateVelPipeline);
        pass.dispatchWorkgroups(workgroups);

        pass.setPipeline(this.updatePosPipeline);
        pass.dispatchWorkgroups(workgroups);

        pass.end();
        this.current = this.current === 0 ? 1 : 0;

    }
}
