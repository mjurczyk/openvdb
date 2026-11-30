import { Box3 } from 'three';
import { FluidSolver } from './sim/FluidSolver';
import { resolveGraph } from './sim/graph';
import { encodeWVDB } from './wvdb';

// NOTE Solver steps in one render frame of the export. The same budget as a seek of the preview.
const EXPORT_STEPS = 8;
// NOTE Largest WVDB texel count on the longest box side. Larger grids are too slow to bake in the browser.
const MAX_EXPORT_RESOLUTION = 256;

// NOTE Waits for the next render frame and lets the browser paint it
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));

// NOTE Simulates from frame 0 again, with upscaling and upscaling detail as set. Returns WVDB bytes: density, and flames with combustion.
export const exportSimulation = async (graph, frame, renderer, { onProgress, signal }) => {
  const config = resolveGraph(graph);
  const solver = new FluidSolver(config);
  const channels = config.combustion ? ['density', 'flames'] : ['density'];
  const framesPerChunk = Math.max(1, Math.round(EXPORT_STEPS / config.stepsPerFrame));

  try {
    solver.reset(renderer);

    while (solver.frame < frame) {
      signal.throwIfAborted();
      const end = Math.min(frame, solver.frame + framesPerChunk);
      while (solver.frame < end) solver.step(renderer);
      onProgress(solver.frame / frame);
      await nextFrame();
    }

    onProgress(1);
    const grids = [];
    for (const channel of channels) {
      grids.push({ name: channel, data: await solver.readChannel(renderer, channel) });
    }
    // NOTE The encode blocks the main thread. The progress shows first.
    await nextFrame();
    signal.throwIfAborted();

    const { outputDimensions } = solver;
    const bbox = new Box3(
      config.domainMin.clone(),
      config.domainMin.clone().add(solver.domainSize),
    );

    return await encodeWVDB(grids, {
      dimensions: outputDimensions,
      bbox,
      // NOTE One texel for each output voxel, up to the limit
      resolution: Math.min(Math.max(...outputDimensions), MAX_EXPORT_RESOLUTION),
      frame,
    });
  } finally {
    solver.dispose();
  }
};
