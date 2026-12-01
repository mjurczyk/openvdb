import { compose, simulationGraphOf } from '../../composition';
import { resolveGraph } from '../graph';
import { createPhysics } from '../physics';
import * as tsl from './tsl';

const run = (kernels) => kernels.forEach((kernel) => kernel.run());

const measure = (physics, frame) => {
  const { grid, dt, buffers } = physics;
  const { nx, ny, nz } = grid;
  const v = buffers.velocity.array;
  const s = buffers.scalars.array;
  const p = buffers.pressure.array;
  const solid = buffers.solid.array;
  const index = (x, y, z) => x + nx * (y + ny * z);
  let peak = 0;
  let peakCell = [0, 0, 0];
  let peakDivergence = 0;
  let divergenceSum = 0;
  let smoke = 0;
  let thetaMax = 0;
  let pressureMax = 0;
  let fluid = 0;
  let cloud = 0;
  let cloudTop = -1;
  let cloudPeak = 0;
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const i = index(x, y, z);
        if (solid[i] > 0.5) continue;
        fluid++;
        const speed = Math.hypot(v[i * 4], v[i * 4 + 1], v[i * 4 + 2]) * dt;
        if (speed > peak) {
          peak = speed;
          peakCell = [x, y, z];
        }
        const at = (dx, dy, dz, c) => {
          const cx = Math.min(Math.max(x + dx, 0), nx - 1);
          const cy = Math.min(Math.max(y + dy, 0), ny - 1);
          const cz = Math.min(Math.max(z + dz, 0), nz - 1);
          const j = index(cx, cy, cz);
          return solid[j] > 0.5 ? 0 : v[j * 4 + c];
        };
        const divergence =
          0.5 *
          (at(1, 0, 0, 0) -
            at(-1, 0, 0, 0) +
            at(0, 1, 0, 1) -
            at(0, -1, 0, 1) +
            at(0, 0, 1, 2) -
            at(0, 0, -1, 2));
        peakDivergence = Math.max(peakDivergence, Math.abs(divergence));
        divergenceSum += Math.abs(divergence);
        smoke += s[i * 4];
        cloud += s[i * 4 + 3];
        cloudPeak = Math.max(cloudPeak, s[i * 4 + 3]);
        if (s[i * 4 + 3] > 1e-4) cloudTop = Math.max(cloudTop, y);
        thetaMax = Math.max(thetaMax, s[i * 4 + 1]);
        pressureMax = Math.max(pressureMax, Math.abs(p[i]));
      }
    }
  }
  return {
    frame,
    peak,
    peakCell,
    peakDivergence,
    meanDivergence: divergenceSum / fluid,
    smoke,
    cloud,
    cloudPeak,
    cloudTop,
    thetaMax,
    pressureMax,
  };
};

export const simulate = (
  composition,
  { frames = 300, every = 10, voxelCount, overrides = {}, onFrame },
) => {
  const graph = simulationGraphOf(compose(composition));
  const config = { ...resolveGraph(graph, { presetVoxelCount: true }), ...overrides };
  if (voxelCount) {
    const scale = voxelCount / Math.max(...config.voxelCount);
    config.voxelCount = config.voxelCount.map((n) => Math.max(1, Math.round(n * scale)));
    config.voxelSize /= scale;
  }
  const physics = createPhysics(tsl, config);
  const { kernels } = physics;
  run(kernels.reset);
  for (let frame = 1; frame <= frames; frame++) {
    physics.substepTimes(frame - 1).forEach((time) => {
      physics.setTime(time);
      run(kernels.advect);
      run(kernels.project);
    });
    if (frame % every === 0 || frame === frames) onFrame(measure(physics, frame), physics);
  }
  return physics;
};
