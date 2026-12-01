import { Box3 } from 'three';
import { FluidSolver } from './sim/FluidSolver';
import { resolveGraph } from './sim/graph';
import { encodeWVDB } from './wvdb';

const EXPORT_STEPS = 8;
const MAX_EXPORT_RESOLUTION = 256;

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));

export const exportSimulation = async (
  graph,
  frame,
  renderer,
  { onProgress, signal, presetVoxelCount = false },
) => {
  const config = resolveGraph(graph, { presetVoxelCount });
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
      resolution: Math.min(Math.max(...outputDimensions), MAX_EXPORT_RESOLUTION),
      frame,
    });
  } finally {
    solver.dispose();
  }
};
