/*
Note that this glTF loader assumes a lot of things are always defined (textures, samplers, vertex/index info, etc.),
so you may run into issues loading files outside of the Sponza scene.

In particular, it is known to not work if there is a mesh with no material.
*/

import { registerLoaders, load } from '@loaders.gl/core';
import { GLTFLoader, GLTFWithBuffers, GLTFMesh, GLTFMeshPrimitive, GLTFMaterial, GLTFSampler } from '@loaders.gl/gltf';
import { ImageLoader } from '@loaders.gl/images';
import { Mat4, mat4, vec3 } from 'wgpu-matrix';
import { device, materialBindGroupLayout, modelBindGroupLayout } from '../renderer';
import { GlyfManager, GlyfMaterial, GlyfOutput } from 'glyf';

// These materials have matching GLYF and PNG exports in the aquarium assets.
const benchmarkMaterials = new Set([
    'clam', 'coral_blue', 'coral_green', 'coral_pink', 'coral_purple', 'coral_yellow',
    'floor', 'orange_coral', 'starfish_pink', 'starfish_yellow',
]);

export function setupLoaders() {
    registerLoaders([GLTFLoader, ImageLoader]);
}

function getFloatArray(gltfWithBuffers: GLTFWithBuffers, attribute: number) {
    const gltf = gltfWithBuffers.json;
    const accessor = gltf.accessors![attribute];
    const bufferView = gltf.bufferViews![accessor.bufferView!];
    const buffer = gltfWithBuffers.buffers[bufferView.buffer];
    const byteOffset = (accessor.byteOffset ?? 0) + (bufferView.byteOffset ?? 0) + buffer.byteOffset;
    return new Float32Array(buffer.arrayBuffer, byteOffset, bufferView.byteLength / 4);
}

class Texture {
    image: GPUTexture;
    sampler: GPUSampler;

    constructor(image: GPUTexture, sampler: GPUSampler) {
        this.image = image;
        this.sampler = sampler;
    }
}

export class Material {
    private static nextId = 0;
    readonly id: number;

    materialBindGroup!: GPUBindGroup;
    glyfMaterial?: GlyfMaterial;
    pbrBuffer: GPUBuffer;
    imageBytes = 0;

    constructor(view: GPUTextureView, sampler: GPUSampler, gltfMaterial?: GLTFMaterial) {
        this.id = Material.nextId++;
        const roughness = gltfMaterial?.pbrMetallicRoughness?.roughnessFactor ?? 0.5;
        const metallic = gltfMaterial?.pbrMetallicRoughness?.metallicFactor ?? 0.0;
        this.pbrBuffer = device.createBuffer({
            label: "material pbr",
            size: 16,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(this.pbrBuffer, 0, new Float32Array([roughness, metallic, 0, 0]));
        this.setView(view, sampler);
    }

    setView(view: GPUTextureView, sampler: GPUSampler) {
        this.materialBindGroup = device.createBindGroup({
            label: "material bind group",
            layout: materialBindGroupLayout,
            entries: [
                { binding: 0, resource: view },
                { binding: 1, resource: sampler },
                { binding: 2, resource: { buffer: this.pbrBuffer } },
            ],
        });
    }

    // gltf image path
    static fromGltf(gltfMaterial: GLTFMaterial, textures: Texture[]) {
        const diffuseTexture = textures[gltfMaterial.pbrMetallicRoughness!.baseColorTexture!.index];
        return new Material(diffuseTexture.image.createView(), diffuseTexture.sampler, gltfMaterial);
    }

    static async fromImage(path: string, sampler: GPUSampler) {
        const response = await fetch(path);
        if (!response.ok) throw new Error(`Could not load ${path} (${response.status})`);
        const bitmap = await createImageBitmap(await response.blob());
        try {
            const material = new Material(createTexture(bitmap).createView(), sampler);
            material.imageBytes = bitmap.width * bitmap.height * 4;
            return material;
        } finally {
            bitmap.close();
        }
    }

    // glyf 
    static fromGlyf(glyfMat: GlyfMaterial, sampler: GPUSampler, gltfMaterial?: GLTFMaterial) {
        const mat = new Material(glyfMat.getView(GlyfOutput.Albedo)!, sampler, gltfMaterial);
        mat.glyfMaterial = glyfMat;

        // rebuild when LOD changes
        glyfMat.onChange(() => {
            const nextView = glyfMat.getView(GlyfOutput.Albedo);
            if (nextView) {
                mat.setView(nextView, sampler);
            }
        });

        return mat;
    }
}

// for loading fish and dont add to node etc. 
export async function loadFishMesh(path: string, material: Material): Promise<Primitive> {
    const gltfWithBuffers = await load(path, GLTFLoader, { gltf: { loadImages: false } }) as GLTFWithBuffers;
    const gltfPrim = gltfWithBuffers.json.meshes![0].primitives[0];
    return new Primitive(gltfPrim, gltfWithBuffers, material);  
}

export async function loadFish(path: string, mode: "image" | "glyf", glyfManager?: GlyfManager, scene?: Scene): Promise<Primitive[]> {
    const gltfWithBuffers = await load(path, GLTFLoader, { gltf: { loadImages: mode === "image" } }) as GLTFWithBuffers;
    const gltf = gltfWithBuffers.json;

    const sampler = createSampler();
    const textures = mode === "image" ? loadGltfTextures(gltfWithBuffers) : [];
    if (scene) {
        for (const image of gltfWithBuffers.images ?? []) {
            const bitmap = image as ImageBitmap;
            scene.imageBytes += bitmap.width * bitmap.height * 4;
        }
    }
    const materials = await Promise.all(
        (gltf.materials ?? []).map(m => makeMaterial(m, mode, textures, sampler, glyfManager))
    );

    return gltf.meshes![0].primitives.map(p => new Primitive(p, gltfWithBuffers, materials[p.material!]));
}

function loadGltfTextures(gltfWithBuffers: GLTFWithBuffers): Texture[] {
    const gltf = gltfWithBuffers.json;
    const images = (gltfWithBuffers.images ?? []).map(img => createTexture(img as ImageBitmap));
    const samplers = (gltf.samplers ?? []).map(s => createSampler(s));

    return (gltf.textures ?? []).map(t => new Texture(
        images[t.source!],
        t.sampler !== undefined ? samplers[t.sampler] : createSampler()
    ));
}

async function makeMaterial(gltfMaterial: GLTFMaterial, mode: "image" | "glyf", textures: Texture[],
                            sampler: GPUSampler, glyfManager?: GlyfManager): Promise<Material> {
    if (mode === "glyf" && glyfManager) {
        const glyfUrl = (gltfMaterial.extras as any)?.glyf ?? `./materials/${gltfMaterial.name}.glyf`;

        let glyfMat: GlyfMaterial;
        try {
            glyfMat = await glyfManager.load(glyfUrl);
        } catch {
            console.warn(`Could not load ${glyfUrl}; falling back to demo.glyf`);
            glyfMat = await glyfManager.load("./materials/demo.glyf");
        }
        return Material.fromGlyf(glyfMat, sampler, gltfMaterial);
    }
    return Material.fromGltf(gltfMaterial, textures);
}


export class Primitive {
    vertexBuffer: GPUBuffer;
    indexBuffer: GPUBuffer;
    numIndices = -1;
    center: [number, number, number];

    material: Material;

    constructor(gltfPrim: GLTFMeshPrimitive, gltfWithBuffers: GLTFWithBuffers, material: Material) {
        this.material = material;

        const gltf = gltfWithBuffers.json;

        const indicesAccessor = gltf.accessors![gltfPrim.indices!];
        const indicesBufferView = gltf.bufferViews![indicesAccessor.bufferView!];
        const indicesDataType = indicesAccessor.componentType;
        const indicesBuffer = gltfWithBuffers.buffers[indicesBufferView.buffer];
        const indicesByteOffset = (indicesAccessor.byteOffset ?? 0)
            + (indicesBufferView.byteOffset ?? 0)
            + indicesBuffer.byteOffset;
        let indicesArray: Uint32Array;
        // hardcoding webgl constants, very silly
        switch (indicesDataType) {
            case 0x1403: // UNSIGNED_SHORT
                indicesArray = Uint32Array.from(
                    new Uint16Array(indicesBuffer.arrayBuffer, indicesByteOffset, indicesAccessor.count));
                break;
            case 0x1405: // UNSIGNED_INT (untested)
                indicesArray = new Uint32Array(indicesBuffer.arrayBuffer, indicesByteOffset, indicesAccessor.count);
                break;
            default:
                throw new Error(`unsupported index buffer element component type: 0x${indicesDataType.toString(16)}`);
        }

        const positionsArray = getFloatArray(gltfWithBuffers, gltfPrim.attributes.POSITION);
        const normalsArray = getFloatArray(gltfWithBuffers, gltfPrim.attributes.NORMAL);
        const uvsArray = getFloatArray(gltfWithBuffers, gltfPrim.attributes.TEXCOORD_0);

        const numFloatsPerVert = 8;
        const numVerts = positionsArray.length / 3;
        const vertsArray = new Float32Array(numVerts * numFloatsPerVert);

        const min: [number, number, number] = [
            Infinity, Infinity, Infinity
        ];

        const max: [number, number, number] = [
            -Infinity, -Infinity, -Infinity
        ];
        for (let vertIdx = 0; vertIdx < numVerts; ++vertIdx) {
            const vertStartIdx = vertIdx * numFloatsPerVert;
            vertsArray[vertStartIdx] = positionsArray[vertIdx * 3];
            vertsArray[vertStartIdx + 1] = positionsArray[vertIdx * 3 + 1];
            vertsArray[vertStartIdx + 2] = positionsArray[vertIdx * 3 + 2];
            vertsArray[vertStartIdx + 3] = normalsArray[vertIdx * 3];
            vertsArray[vertStartIdx + 4] = normalsArray[vertIdx * 3 + 1];
            vertsArray[vertStartIdx + 5] = normalsArray[vertIdx * 3 + 2];
            vertsArray[vertStartIdx + 6] = uvsArray[vertIdx * 2];
            vertsArray[vertStartIdx + 7] = uvsArray[vertIdx * 2 + 1];

            // find x, y, and z pos of vertices
            const pos_x = positionsArray[vertIdx * 3];
            const pos_y = positionsArray[vertIdx * 3 + 1];
            const pos_z = positionsArray[vertIdx * 3 + 2];

            min[0] = Math.min(min[0], pos_x);
            min[1] = Math.min(min[1], pos_y);
            min[2] = Math.min(min[2], pos_z);

            max[0] = Math.max(max[0], pos_x);
            max[1] = Math.max(max[1], pos_y);
            max[2] = Math.max(max[2], pos_z);
        }
        // calculate center for LOD
        this.center = [
            (min[0] + max[0]) / 2,
            (min[1] + max[1]) / 2,
            (min[2] + max[2]) / 2
        ];

        this.indexBuffer = device.createBuffer({
            label: "index buffer",
            size: indicesArray.byteLength,
            usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(this.indexBuffer, 0, indicesArray);

        this.vertexBuffer = device.createBuffer({
            label: "vertex buffer",
            size: vertsArray.byteLength,
            usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(this.vertexBuffer, 0, vertsArray);

        this.numIndices = indicesArray.length;
    }
}

export class Mesh {
    primitives: Primitive[] = [];

    constructor(gltfMesh: GLTFMesh, gltfWithBuffers: GLTFWithBuffers, sceneMaterials: Material[]) {
        gltfMesh.primitives.forEach((gltfPrim: GLTFMeshPrimitive) => {
            this.primitives.push(new Primitive(gltfPrim, gltfWithBuffers, sceneMaterials[gltfPrim.material!]));
        });

        this.primitives.sort((primA: Primitive, primB: Primitive) => {
            return primA.material.id - primB.material.id;
        });
    }
}

export class Node {
    name: String = "node";

    parent: Node | undefined;
    children: Set<Node> = new Set<Node>();

    transform: Mat4 = mat4.identity();
    modelMatUniformBuffer!: GPUBuffer;
    modelBindGroup!: GPUBindGroup;
    mesh: Mesh | undefined;

    setName(newName: string) {
        this.name = newName;
    }

    setParent(newParent: Node) {
        if (this.parent != undefined) {
            this.parent.children.delete(this);
        }

        this.parent = newParent;
        newParent.children.add(this);
    }

    propagateTransformations() {
        if (this.parent != undefined) {
            this.transform = mat4.mul(this.parent.transform, this.transform);
        }

        if (this.mesh != undefined) {
            this.modelMatUniformBuffer = device.createBuffer({
                label: "model mat uniform",
                size: 16 * 4,
                usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
            });

            device.queue.writeBuffer(this.modelMatUniformBuffer, 0, this.transform);

            this.modelBindGroup = device.createBindGroup({
                label: "model bind group",
                layout: modelBindGroupLayout,
                entries: [
                    {
                        binding: 0,
                        resource: { buffer: this.modelMatUniformBuffer }
                    }
                ]
            });
        }

        for (let child of this.children) {
            child.propagateTransformations();
        }
    }
}

export function createTexture(imageBitmap: ImageBitmap): GPUTexture {
    let texture = device.createTexture({
        size: [imageBitmap.width, imageBitmap.height],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT
    });

    device.queue.copyExternalImageToTexture(
        { source: imageBitmap },
        { texture: texture },
        { width: imageBitmap.width, height: imageBitmap.height }
    );

    return texture;
}

function convertWrapModeEnum(wrapMode: number): GPUAddressMode {
    switch (wrapMode) {
        case undefined:
        case 0x2901: // REPEAT
            return 'repeat';
        case 0x812F: // CLAMP_TO_EDGE
            return 'clamp-to-edge';
        case 0x8370: // MIRRORED_REPEAT
            return 'mirror-repeat';
        default:
            throw new Error(`unsupported wrap mode: 0x${wrapMode.toString(16)}`);
    }
}

function createSampler(gltfSampler?: GLTFSampler): GPUSampler {
    const samplerDescriptor: GPUSamplerDescriptor = {
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'repeat',
        addressModeV: 'repeat',
    };

    if (!gltfSampler) {
        return device.createSampler(samplerDescriptor);
    }

    if (gltfSampler.magFilter === 0x2600) samplerDescriptor.magFilter = 'nearest';

    switch (gltfSampler.magFilter) {
        case undefined:
        case 0x2600: // NEAREST
            samplerDescriptor.magFilter = 'nearest';
            break;
        case 0x2601: // LINEAR
            samplerDescriptor.magFilter = 'linear';
            break;
        default:
            throw new Error(`unsupported magFilter: 0x${gltfSampler.magFilter!.toString(16)}`);
    }

    switch (gltfSampler.minFilter) {
        case undefined:
        case 0x2600: // NEAREST
            samplerDescriptor.minFilter = 'nearest';
            break;
        case 0x2601: // LINEAR
            samplerDescriptor.minFilter = 'linear';
            break;
        case 0x2700: // NEAREST_MIPMAP_NEAREST
            samplerDescriptor.minFilter = 'nearest';
            samplerDescriptor.mipmapFilter = 'nearest';
            break;
        case 0x2701: // LINEAR_MIPMAP_NEAREST
            samplerDescriptor.minFilter = 'linear';
            samplerDescriptor.mipmapFilter = 'nearest';
            break;
        case 0x2702: // NEAREST_MIPMAP_LINEAR
            samplerDescriptor.minFilter = 'nearest';
            samplerDescriptor.mipmapFilter = 'linear';
            break;
        case 0x2703: // LINEAR_MIPMAP_LINEAR
            samplerDescriptor.minFilter = 'linear';
            samplerDescriptor.mipmapFilter = 'linear';
            break;
        default:
            throw new Error(`unsupported minFilter: 0x${gltfSampler.minFilter!.toString(16)}`);
    }

    samplerDescriptor.addressModeU = convertWrapModeEnum(gltfSampler.wrapS!);
    samplerDescriptor.addressModeV = convertWrapModeEnum(gltfSampler.wrapT!);

    return device.createSampler(samplerDescriptor);
}

export class Scene {
    private root: Node = new Node();
    imageBytes = 0;

    constructor() {
        this.root.setName("root");
    }

    // load glyf can be in image or glyf mode
    // need to export as 'glTF Separate' to keep textures as external files 
    async loadGltf(
        filePath: string, mode: "image" | "glyf", glyfManager?: GlyfManager,
        benchmarkSize?: number, nodeNames?: readonly string[],
    ) {
        if (mode === "glyf" && !glyfManager) {
            throw new Error("GlyfManager is required in glyf mode");
        }

        // Keep the same PNGs in both benchmark modes for materials without a matched export.
        const useGlyf = (material: GLTFMaterial) => mode === 'glyf' &&
            (benchmarkSize === undefined || benchmarkMaterials.has(material.name ?? ''));
        const shouldLoadImages = mode === 'image' || benchmarkSize !== undefined;
        const options = {
            gltf: {
                loadImages: shouldLoadImages,
            },
        };
        const gltfWithBuffers = await load(filePath, GLTFLoader, options) as GLTFWithBuffers;

        const gltf = gltfWithBuffers.json;
        const meshIds = nodeNames && new Set(gltf.nodes?.filter(node => nodeNames.includes(node.name ?? '')).map(node => node.mesh));
        const materialIds = new Set(gltf.meshes?.flatMap((mesh, index) =>
            meshIds?.has(index) ? mesh.primitives.map(primitive => primitive.material) : []));
        const usesMaterial = (index: number) => !meshIds || materialIds.has(index);

        const defaultSampler = device.createSampler({
            magFilter: "linear",
            minFilter: "linear",
            addressModeU: "repeat",
            addressModeV: "repeat",
        });

        let sceneTextures: Texture[] = [];
        this.imageBytes = 0;
        if (shouldLoadImages) {
            let sceneImages: GPUTexture[] = [];
            const imageTextureIds = new Set((gltf.materials ?? [])
                .filter((material, index) => usesMaterial(index) && !useGlyf(material))
                .map(material => material.pbrMetallicRoughness!.baseColorTexture!.index));

            let sceneSamplers: GPUSampler[] = [];
            for (let gltfSampler of gltf.samplers!) {
                sceneSamplers.push(createSampler(gltfSampler));
            }

            for (const [index, gltfTexture] of (gltf.textures ?? []).entries()) {
                if (!imageTextureIds.has(index)) continue;

                const source = gltfTexture.source!;
                if (!sceneImages[source]) {
                    const image = gltfWithBuffers.images![source] as ImageBitmap;
                    const resized = benchmarkSize !== undefined && (image.width !== benchmarkSize || image.height !== benchmarkSize)
                        ? await createImageBitmap(image, { resizeWidth: benchmarkSize, resizeHeight: benchmarkSize, resizeQuality: 'high' })
                        : image;
                    try {
                        sceneImages[source] = createTexture(resized);
                        this.imageBytes += resized.width * resized.height * 4;
                    } finally {
                        if (resized !== image) resized.close();
                    }
                }
                const sampler = gltfTexture.sampler !== undefined
                    ? sceneSamplers[gltfTexture.sampler]
                    : createSampler();

                sceneTextures[index] = new Texture(sceneImages[source], sampler);
            }
        }

        let fallbackGlyfPromise: Promise<GlyfMaterial> | undefined;
        const getFallbackGlyf = () => {
            if (!fallbackGlyfPromise) {
                fallbackGlyfPromise = glyfManager!.load("./materials/demo.glyf");
            }
            return fallbackGlyfPromise;
        };
        
        let sceneMaterials: Material[] = [];
        await Promise.all(
            (gltf.materials ?? []).map(async (gltfMaterial, index) => {
                if (!usesMaterial(index)) return;
                if (useGlyf(gltfMaterial) && glyfManager) {
                    const glyfUrl =
                        (gltfMaterial.extras as any)?.glyf ??
                        `./materials/${gltfMaterial.name}.glyf`;

                    let glyfMat: GlyfMaterial;
                    if (glyfUrl) {
                        try {
                            glyfMat = await glyfManager.load(glyfUrl);
                        } catch (error) {
                            if (benchmarkSize !== undefined) throw error;
                            console.warn(`Could not load ${glyfUrl}; falling back to test.glyf`);
                            glyfMat = await getFallbackGlyf();
                        }
                    } else {
                        glyfMat = await getFallbackGlyf();
                    }

                    const imageTexture = gltf.textures?.[gltfMaterial.pbrMetallicRoughness?.baseColorTexture?.index ?? -1];
                    const sampler = benchmarkSize === undefined ? defaultSampler : createSampler(gltf.samplers?.[imageTexture?.sampler ?? -1]);
                    sceneMaterials[index] = Material.fromGlyf(glyfMat, sampler, gltfMaterial);
                } else {
                    sceneMaterials[index] = Material.fromGltf(gltfMaterial, sceneTextures);
                }
            })
        );

        let sceneMeshes: Mesh[] = [];
        for (const [index, gltfMesh] of gltf.meshes!.entries()) {
            if (!meshIds || meshIds.has(index)) {
                sceneMeshes[index] = new Mesh(gltfMesh, gltfWithBuffers, sceneMaterials);
            }
        }

        let sceneRoot: Node = new Node();
        sceneRoot.setName("scene root");
        sceneRoot.setParent(this.root);

        let sceneNodes: Node[] = [];
        for (let gltfNode of gltf.nodes!) {
            let newNode = new Node();
            newNode.setName(gltfNode.name);
            newNode.setParent(sceneRoot);

            if (gltfNode.mesh != undefined && (!nodeNames || nodeNames.includes(gltfNode.name ?? ''))) {
                newNode.mesh = sceneMeshes[gltfNode.mesh];
            }

            if (gltfNode.matrix != undefined) {
                newNode.transform = new Float32Array(gltfNode.matrix);
            } else {
                if (gltfNode.translation != undefined) {
                    newNode.transform = mat4.mul(newNode.transform, mat4.translation(gltfNode.translation));
                }

                if (gltfNode.rotation != undefined) {
                    newNode.transform = mat4.mul(newNode.transform, mat4.fromQuat(gltfNode.rotation));
                }

                if (gltfNode.scale != undefined) {
                    newNode.transform = mat4.mul(newNode.transform, mat4.scaling(gltfNode.scale));
                }
            }

            sceneNodes.push(newNode);
        }

        for (let nodeIdx in gltf.nodes!) {
            const gltfNode = gltf.nodes[nodeIdx];

            if (gltfNode.children == undefined) {
                continue;
            }

            for (let childNodeIdx of gltfNode.children) {
                sceneNodes[childNodeIdx].setParent(sceneNodes[nodeIdx]);
            }
        }

        sceneRoot.propagateTransformations();

        // register obj locations into glyfManager for LOD
        if (mode == "glyf" && glyfManager) {
            this.iterate(
                (node) => {
                    for (const prim of node.mesh!.primitives) {
                        if (prim.material.glyfMaterial) {
                            // prim.center is obj local space, node.transform is world matrix
                            // multiply to get world pos 
                            const w = vec3.transformMat4(prim.center, node.transform);
                            glyfManager.register(prim.material.glyfMaterial, [w[0], w[1], w[2]]);
                        }
                    }
                },
                () => {},
                () => {}
            );
        }
    }

    iterate(nodeFunction: (node: Node) => void, materialFunction: (material: Material) => void,
        primFunction: (primitive: Primitive) => void) {
        let nodes = [this.root];

        let lastMaterialId: number | undefined = undefined;

        while (nodes.length > 0) {
            let node = nodes.pop() as Node;
            if (node.mesh != undefined) {
                nodeFunction(node);

                for (let primitive of node.mesh.primitives) {
                    if (primitive.material.id != lastMaterialId) {
                        materialFunction(primitive.material);
                        lastMaterialId = primitive.material.id;
                    }

                    primFunction(primitive);
                }
            }

            for (let childNode of node.children) {
                nodes.push(childNode);
            }
        }
    }


}
