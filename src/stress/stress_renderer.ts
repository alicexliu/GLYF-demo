import * as renderer from '../renderer';

export class StressRenderer extends renderer.Renderer {
    override draw() {
        const encoder = renderer.device.createCommandEncoder();
        const pass = encoder.beginRenderPass({
            colorAttachments: [{
                view: renderer.context.getCurrentTexture().createView(),
                clearValue: [0.02, 0.05, 0.08, 1],
                loadOp: "clear",
                storeOp: "store"
            }]
        });
        pass.end();
        renderer.device.queue.submit([encoder.finish()]);
    }
}
