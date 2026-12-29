import type { Rect } from "../shared/layout";

// One quad per active preview. Only the changing highlight is sent to this
// surface. The original preview pixels and browser frames never cross to WebGPU.
const shader = /* wgsl */ `
struct Clock {
  size: vec2f,
  head: f32,
  shine: f32,
}
@group(0) @binding(0) var<uniform> clock: Clock;

struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) local: vec2f,
  @location(1) extent: vec2f,
}

@vertex fn vsMain(@builtin(vertex_index) index: u32, @location(0) tile: vec4f) -> Vertex {
  let corner = vec2f(f32(index & 1u), f32(index >> 1u));
  let local = mix(vec2f(-10.0), tile.zw + 10.0, corner);
  let clip = (tile.xy + local) / clock.size * 2.0 - 1.0;
  return Vertex(vec4f(clip.x, -clip.y, 0.0, 1.0), local, tile.zw);
}

@fragment fn fsMain(v: Vertex) -> @location(0) vec4f {
  let p = v.local;
  let size = v.extent;
  let edges = abs(p - size * 0.5) - size * 0.5;
  let border = max(edges.x, edges.y);
  if (border < 0.0) {
    let band = (p.x + 0.176327 * (p.y - size.y * 0.5)) / size.x;
    let t = abs(band - clock.shine) / 0.3;
    let a = select(0.125 * (1.0 - t), 0.18 - 0.4 * t, t < 0.2);
    return vec4f(1.0, 1.0, 1.0, 1.0) * max(0.0, a);
  }
  let side = size + 8.0;
  let q = clamp(p + 4.0, vec2f(0.0), side);
  let halfLap = side.x + side.y;
  let atY = select(halfLap + side.x - q.x, q.x, p.y < size.y * 0.5);
  let atX = select(2.0 * halfLap - q.y, side.x + q.y, p.x < size.x * 0.5);
  let lap = select(atY, atX, edges.x > edges.y) / (2.0 * halfLap);
  let behind = fract(clock.head + 0.03 - lap);
  let strength = select(select(select(0.0, 0.22, behind < 0.20), 0.55, behind < 0.09), 1.0, behind < 0.03);
  let d = abs(border - 4.0);
  let rail = 0.22 * clamp(1.0 - d, 0.0, 1.0);
  let stroke = strength * (clamp(1.25 - d, 0.0, 1.0) + 0.3 * exp(-0.25 * d * d));
  let alpha = min(1.0, rail + stroke);
  return vec4f(vec3f(0.9294 * alpha), alpha);
}`;

export async function createGpuTraces(canvas: HTMLCanvasElement, rects: Rect[], size: { w: number; h: number },
  signal: AbortSignal, fail: () => void) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: "low-power" });
  if (!adapter || adapter.info?.isFallbackAdapter || signal.aborted) return;
  const device = await adapter.requestDevice();
  if (signal.aborted) { device.destroy(); return; }
  const context = canvas.getContext("webgpu") as GPUCanvasContext | null;
  if (!context) { device.destroy(); return; }
  const stop = () => { context.unconfigure(); device.destroy(); };
  signal.addEventListener("abort", stop, { once: true });
  device.addEventListener("uncapturederror", fail);
  void device.lost.then(() => { if (!signal.aborted) fail(); });
  const module = device.createShaderModule({ code: shader });
  const format = navigator.gpu.getPreferredCanvasFormat();
  const blend = { srcFactor: "one", dstFactor: "one-minus-src-alpha" } as const;
  const pipeline = await device.createRenderPipelineAsync({
    layout: "auto",
    vertex: { module, entryPoint: "vsMain", buffers: [
      { arrayStride: 16, stepMode: "instance", attributes: [{ shaderLocation: 0, offset: 0, format: "float32x4" }] },
    ] },
    fragment: { module, entryPoint: "fsMain", targets: [{ format, blend: { color: blend, alpha: blend } }] },
    primitive: { topology: "triangle-strip" },
  });
  if (signal.aborted) return;
  context.configure({ device, format, alphaMode: "premultiplied" });
  const { GPUBufferUsage: usage } = globalThis as typeof globalThis & {
    GPUBufferUsage: { COPY_DST: number; VERTEX: number; UNIFORM: number };
  };
  const boxes = device.createBuffer({ size: rects.length * 16, usage: usage.VERTEX, mappedAtCreation: true });
  const data = new Float32Array(boxes.getMappedRange());
  rects.forEach(({ x, y, w, h }, i) => data.set([x, y, w, h], 4 * i));
  boxes.unmap();
  const clock = device.createBuffer({ size: 16, usage: usage.UNIFORM | usage.COPY_DST });
  const parameters = new Float32Array([size.w, size.h, 0, 0]);
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: clock } }] });
  return (phase: number, shine: number) => {
    parameters[2] = phase;
    parameters[3] = shine;
    device.queue.writeBuffer(clock, 0, parameters);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{
      view: context.getCurrentTexture().createView(), loadOp: "clear", clearValue: [0, 0, 0, 0], storeOp: "store",
    }] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.setVertexBuffer(0, boxes);
    pass.draw(4, rects.length);
    pass.end();
    device.queue.submit([encoder.finish()]);
  };
}
