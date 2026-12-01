import { createServer } from 'vite';

const [scene = 'Smoke Plume', frames = '300', every = '10', overrides = '{}', voxelCount] =
  process.argv.slice(2);

const server = await createServer({
  configFile: false,
  root: new URL('..', import.meta.url).pathname,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom',
});

try {
  const { scenes } = await server.ssrLoadModule('/src/creator/scenes.js');
  const { simulate } = await server.ssrLoadModule('/src/creator/sim/cpu/simulate.js');
  const fixed = (n, digits = 2) => n.toFixed(digits).padStart(8);
  console.log(
  'frame    peak   cell          maxDiv  meanDiv   smoke  thetaMax  pressure   cloud cloudMax top',
);
  simulate(scenes[scene].composition, {
    frames: Number(frames),
    every: Number(every),
    voxelCount: voxelCount && Number(voxelCount),
    overrides: JSON.parse(overrides),
    onFrame: (m, physics) => {
      console.log(
        String(m.frame).padStart(5),
        fixed(m.peak),
        `[${m.peakCell.join(',')}]`.padEnd(13),
        fixed(m.peakDivergence, 3),
        fixed(m.meanDivergence, 4),
        fixed(m.smoke, 0),
        fixed(m.thetaMax, 1),
        fixed(m.pressureMax, 1),
        fixed(m.cloud, 3),
        fixed(m.cloudPeak, 5),
        String(m.cloudTop).padStart(4),
      );
      if (process.env.PROFILE) {
        const { grid, dt, buffers } = physics;
        const { nx, ny } = grid;
        const [x, z] = [Math.floor(nx / 2), Math.floor(grid.nz / 2)];
        for (let y = ny - Number(process.env.PROFILE); y < ny; y++) {
          const i = x + nx * (y + ny * z);
          const v = buffers.velocity.array;
          console.log(
            '      y',
            String(y).padStart(3),
            'vy',
            fixed(v[i * 4 + 1] * dt, 3),
            'vx',
            fixed(v[i * 4] * dt, 3),
            'p',
            fixed(buffers.pressure.array[i], 2),
            'div',
            fixed(buffers.divergence.array[i], 3),
            'theta',
            fixed(buffers.scalars.array[i * 4 + 1], 1),
          );
        }
      }
    },
  });
} finally {
  await server.close();
}
