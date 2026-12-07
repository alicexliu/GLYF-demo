import { GlyfManager } from 'glyf';
import * as renderer from '../renderer';
import * as shaders from '../shaders/shaders';
import { Stage } from '../stage/stage';
import { Boids } from '../stage/boids';
import { Material, Primitive } from '../stage/scene';
import type { GpuTimer } from '../benchmark';

export class ClusteredDeferredRenderer extends renderer.Renderer {
    sceneUniformsBindGroupLayout: GPUBindGroupLayout;
    sceneUniformsBindGroup: GPUBindGroup;

    gBufferTexturesBindGroupLayout: GPUBindGroupLayout;
    gBufferTexturesBindGroup: GPUBindGroup;

    depthTexture: GPUTexture;
    depthTextureView: GPUTextureView;

    albedoTexture: GPUTexture;
    albedoTextureView: GPUTextureView;

    normalTexture: GPUTexture;
    normalTextureView: GPUTextureView;
    
    gBufferPipeline: GPURenderPipeline;
    fullscreenPipeline: GPURenderPipeline;

    // for boids 
    gBoidsPipeline: GPURenderPipeline;
    boids: Boids;
    fish: Primitive[][]; // [species][part]
    mode: 'demo' | 'stress';

    glyfManager?: GlyfManager;

    lastTime: number | undefined;

    constructor(stage: Stage, glyfManager: GlyfManager | undefined, boids: Boids, fish: Primitive[][], mode: 'demo' | 'stress' = 'demo', animate = true) {
        const gBufferSize: GPUExtent3D = [renderer.canvas.width, renderer.canvas.height];

        super(stage, animate);
        this.glyfManager = glyfManager;
        this.boids = boids;
        this.fish = fish;
        this.mode = mode;

        this.sceneUniformsBindGroupLayout = renderer.device.createBindGroupLayout({
            label: "scene uniforms bind group layout",
            entries: [
                { // camera uniforms
                    binding: 0,
                    visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
                    buffer: {}
                }
            ]
        });
        
        this.sceneUniformsBindGroup = renderer.device.createBindGroup({
            label: "scene uniforms bind group",
            layout: this.sceneUniformsBindGroupLayout,
            entries: [
                {
                    binding: 0,
                    resource: { buffer: this.camera.uniformsBuffer }
                }
            ]
        });

        // textures
        this.depthTexture = renderer.device.createTexture({
            size: [renderer.canvas.width, renderer.canvas.height],
            format: "depth24plus",
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
        });
        this.depthTextureView = this.depthTexture.createView();

        this.albedoTexture = renderer.device.createTexture({
            size: gBufferSize,
            format: "rgba8unorm",
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
        });
        this.albedoTextureView = this.albedoTexture.createView();

        this.normalTexture = renderer.device.createTexture({
            size: gBufferSize,
            format: "rgba16float",
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
        });
        this.normalTextureView = this.normalTexture.createView();

        this.gBufferTexturesBindGroupLayout = renderer.device.createBindGroupLayout({
            label: "gBuffer textures bind group layout",
            entries: [
                { 
                    binding: 0,
                    visibility: GPUShaderStage.FRAGMENT,
                    texture: { sampleType: "float" } 
                },
                { 
                    binding: 1,
                    visibility: GPUShaderStage.FRAGMENT,
                    texture: { sampleType: "float" }
                },
                { 
                    binding: 2,
                    visibility: GPUShaderStage.FRAGMENT,
                    texture: { sampleType: "depth" } 
                }
            ]
        });

        this.gBufferTexturesBindGroup = renderer.device.createBindGroup({
            layout: this.gBufferTexturesBindGroupLayout,
            entries: [
                { 
                    binding: 0,
                    resource: this.albedoTextureView 
                },
                { 
                    binding: 1, 
                    resource: this.normalTextureView 
                },
                { 
                    binding: 2, 
                    resource: this.depthTextureView 
                }
            ]
        });


        this.gBufferPipeline = renderer.device.createRenderPipeline({
            layout: renderer.device.createPipelineLayout({
                label: "clustered deferred g buffer pipeline layout",
                bindGroupLayouts: [
                    this.sceneUniformsBindGroupLayout,
                    renderer.modelBindGroupLayout,
                    renderer.materialBindGroupLayout
                ]
            }),
            depthStencil: {
                depthWriteEnabled: true,
                depthCompare: "less",
                format: "depth24plus"
            },
            vertex: {
                module: renderer.device.createShaderModule({ 
                    label: "naive vert shader",
                    code: shaders.naiveVertSrc 
                }),
                buffers: [renderer.vertexBufferLayout]
            },
            fragment: {
                module: renderer.device.createShaderModule({ 
                    label: "clustered deferred g buffer frag shader",
                    code: shaders.deferredGbufferFragSrc 
                }),
                targets: [
                    { 
                        format: "rgba8unorm" // albedo
                    }, 
                    { 
                        format: "rgba16float" // normal
                    }
                ]
            }
        });

        this.gBoidsPipeline = renderer.device.createRenderPipeline({
            layout: renderer.device.createPipelineLayout({
                label: "clustered deferred g boids pipeline layout",
                bindGroupLayouts: [
                    this.sceneUniformsBindGroupLayout,
                    this.boids.renderLayout, 
                    renderer.materialBindGroupLayout, 
                ]
            }),
            depthStencil: {
                depthWriteEnabled: true,
                depthCompare: "less",
                format: "depth24plus"
            },
            vertex: {
                module: renderer.device.createShaderModule({ 
                    code: shaders.instancedBoidsVertSrc,
                }),
                buffers: [renderer.vertexBufferLayout]
            },
            fragment: {
                module: renderer.device.createShaderModule({ 
                    code: shaders.deferredGbufferFragSrc, 
                }),
                targets: [
                    { 
                        format: "rgba8unorm" // albedo
                    }, 
                    { 
                        format: "rgba16float" // normal
                    }
                ]
            }
        });

        this.fullscreenPipeline = renderer.device.createRenderPipeline({
            layout: renderer.device.createPipelineLayout({
                label: "clustered deferred fullscreen pipeline layout",
                bindGroupLayouts: [
                    this.sceneUniformsBindGroupLayout,
                    this.gBufferTexturesBindGroupLayout
                ]
            }),
            vertex: {
                module: renderer.device.createShaderModule({ 
                    label: "clustered deferred fullscreen vert shader",
                    code: shaders.displayTriVertSrc 
                }),
                buffers: []
            },
            fragment: {
                module: renderer.device.createShaderModule({ 
                    label: "clustered deferred fullscreen frag shader",
                    code: shaders.deferredFullscreenFragSrc 
                }),
                targets: [{ 
                    format: renderer.canvasFormat 
                }]
            }
        });
    }

    override draw(frame?: { dt: number; time?: number; fishMaterials?: readonly Material[];
        timing?: { timer: GpuTimer; sample: number } }) {
        const encoder = renderer.device.createCommandEncoder();
        const timer = frame?.timing?.timer;
        const query = 5 * (frame?.timing?.sample ?? 0);
        timer?.mark(encoder, query);

        // update glyfs
        const pos = this.camera.cameraPos;
        const now = performance.now();
        if (!frame || frame.time !== undefined) {
            this.glyfManager?.update(frame?.time ?? now * 0.001, frame ? undefined : [pos[0], pos[1], pos[2]], encoder);
        }
        timer?.mark(encoder, query + 1);

        // boids step
        const dt = frame?.dt ?? Math.min((now - (this.lastTime ?? now)) / 1000, 0.05);
        this.lastTime = now;
        this.boids.step(encoder, dt, timer?.endPass(query + 2));
        
        // g-buffer pass
        const gBufferRenderPass = encoder.beginRenderPass({
            label: "clustered deferred g buffer pass",
            timestampWrites: timer?.endPass(query + 3),
            colorAttachments: [
                {
                    view: this.albedoTextureView,
                    clearValue: [0, 0, 0, 0],
                    loadOp: "clear",
                    storeOp: "store"
                },
                {
                    view: this.normalTextureView,
                    clearValue: [0, 0, 0, 0],
                    loadOp: "clear",
                    storeOp: "store"
                }
            ],
            depthStencilAttachment: {
                view: this.depthTextureView,
                depthClearValue: 1.0,
                depthLoadOp: "clear",
                depthStoreOp: "store"
            }
        });

        // sponza 
        gBufferRenderPass.setPipeline(this.gBufferPipeline);
        gBufferRenderPass.setBindGroup(shaders.constants.bindGroup_scene, this.sceneUniformsBindGroup);

        this.scene.iterate(node => {
            gBufferRenderPass.setBindGroup(shaders.constants.bindGroup_model, node.modelBindGroup);
        }, material => {
            gBufferRenderPass.setBindGroup(shaders.constants.bindGroup_material, material.materialBindGroup);
        }, primitive => {
            gBufferRenderPass.setVertexBuffer(0, primitive.vertexBuffer);
            gBufferRenderPass.setIndexBuffer(primitive.indexBuffer, 'uint32');
            gBufferRenderPass.drawIndexed(primitive.numIndices);
        });


        // fish render
        gBufferRenderPass.setPipeline(this.gBoidsPipeline);
        gBufferRenderPass.setBindGroup(0, this.sceneUniformsBindGroup);
        gBufferRenderPass.setBindGroup(1, this.boids.renderBindGroup);
        if (this.mode === 'stress') {
            const stressFish = this.fish[0][0];
            gBufferRenderPass.setVertexBuffer(0, stressFish.vertexBuffer);
            gBufferRenderPass.setIndexBuffer(stressFish.indexBuffer, "uint32");
            const fishMaterials = frame?.fishMaterials ?? [stressFish.material];
            let firstInstance = 0;
            for (const [index, material] of fishMaterials.entries()) {
                const end = Math.floor((index + 1) * this.boids.count / fishMaterials.length);
                gBufferRenderPass.setBindGroup(2, material.materialBindGroup);
                gBufferRenderPass.drawIndexed(stressFish.numIndices, end - firstInstance, 0, 0, firstInstance);
                firstInstance = end;
            }
        } else {
            // each species
            const numSpecies = this.fish.length;
            const fishPerSpecies = Math.floor(this.boids.count / numSpecies);

            for (let s = 0; s < numSpecies; s++) {
                const firstBoid = s * fishPerSpecies;

                for (let p = 0; p < this.fish[s].length; p++) {
                    const part = this.fish[s][p]; // head, body, tail

                    gBufferRenderPass.setBindGroup(2, part.material.materialBindGroup);
                    gBufferRenderPass.setVertexBuffer(0, part.vertexBuffer);
                    gBufferRenderPass.setIndexBuffer(part.indexBuffer, "uint32");
                    gBufferRenderPass.drawIndexed(part.numIndices, fishPerSpecies, 0, 0, firstBoid);
                }
            }
        }

        gBufferRenderPass.end();

        // fullscreen pass
        const canvasTextureView = renderer.context.getCurrentTexture().createView();

        const fullscreenRenderPass = encoder.beginRenderPass({
            label: "clustered deferred fullscreen render pass",
            timestampWrites: timer?.endPass(query + 4),
            colorAttachments: [
                {
                    view: canvasTextureView,
                    clearValue: [0, 0, 0, 0],
                    loadOp: "clear",
                    storeOp: "store"
                }
            ]
        });

        fullscreenRenderPass.setPipeline(this.fullscreenPipeline);
        fullscreenRenderPass.setBindGroup(shaders.constants.bindGroup_scene, this.sceneUniformsBindGroup);
        fullscreenRenderPass.setBindGroup(shaders.constants.bindGroup_gBuffer, this.gBufferTexturesBindGroup);
        fullscreenRenderPass.draw(3);

        fullscreenRenderPass.end();

        renderer.device.queue.submit([encoder.finish()]);
    }
}
