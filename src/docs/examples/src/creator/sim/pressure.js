import { Fn, float, instanceIndex, instancedArray, ivec3, max, mix, select, vec3 } from 'three/tsl';
import { createGrid } from './grid';

// NOTE Weighted Jacobi smoother of the 7-point Laplacian. 6/7 damps the high frequencies best in 3D.
const SMOOTH_WEIGHT = 6 / 7;
// NOTE Smoothing sweeps before and after each coarse correction (one Jacobi pair)
const SMOOTH_PAIRS = 1;
// NOTE The coarsest level is at most this size on its smallest side
const COARSEST_SIZE = 4;
// NOTE A coarse voxel is solid when more than this many of its 8 children are solid
const SOLID_CHILDREN = 4;

// NOTE Solves laplacian(p) = divergence in the fluid voxels. Solid walls, solid ground and collider voxels are closed,
// NOTE open faces have p = 0.
export const createPressureSolver = (fine, pressure, pressureTemp, divergence, solid, options) => {
  const buffers = [];
  const levels = [
    { grid: fine, pressure, temp: pressureTemp, rhs: divergence, solid, spacing2: 1 },
  ];

  if (options.multigridCycles > 0) {
    for (;;) {
      const { grid, spacing2 } = levels[levels.length - 1];
      if (Math.min(grid.nx, grid.ny, grid.nz) <= COARSEST_SIZE) break;
      // NOTE An odd side moves the coarse boundary by half a voxel, and the cycle diverges. Stop there.
      if (grid.nx % 2 || grid.ny % 2 || grid.nz % 2) break;
      const coarse = createGrid(
        Math.ceil(grid.nx / 2),
        Math.ceil(grid.ny / 2),
        Math.ceil(grid.nz / 2),
      );
      const level = {
        grid: coarse,
        pressure: instancedArray(coarse.count, 'float'),
        temp: instancedArray(coarse.count, 'float'),
        rhs: instancedArray(coarse.count, 'float'),
        solid: instancedArray(coarse.count, 'float'),
        spacing2: spacing2 * 4,
      };
      buffers.push(level.pressure, level.temp, level.rhs, level.solid);
      levels.push(level);
    }
  }

  const isSolid = (level, cell) =>
    level.solid.element(level.grid.clampedIndex(cell)).greaterThan(0.5);

  const pressureAt = (level, buffer, cell, x, y, z) => {
    const next = cell.add(ivec3(x, y, z));
    // NOTE Closed faces (solid walls, solid ground): the ghost is this voxel, no pressure change across the face.
    // NOTE Open faces (top, open walls, open bottom): the ghost is the negative of this voxel, so p = 0 is exactly on the face on
    // NOTE every multigrid level. A ghost of 0 puts the boundary at different places on each level and the cycle diverges.
    const center = buffer.element(level.grid.indexOf(cell));
    const closed = options.isClosedFace(x, y, z);
    const outside = closed ? center : center.negate();
    const inside = level.grid.isInside(next);
    // NOTE A collider neighbor is closed too
    const neighbor = select(
      isSolid(level, next),
      center,
      buffer.element(level.grid.clampedIndex(next)),
    );
    return select(inside, neighbor, outside);
  };

  const neighborSum = (level, buffer, cell) =>
    pressureAt(level, buffer, cell, 1, 0, 0)
      .add(pressureAt(level, buffer, cell, -1, 0, 0))
      .add(pressureAt(level, buffer, cell, 0, 1, 0))
      .add(pressureAt(level, buffer, cell, 0, -1, 0))
      .add(pressureAt(level, buffer, cell, 0, 0, 1))
      .add(pressureAt(level, buffer, cell, 0, 0, -1));

  // NOTE Collider voxels keep their value. Their neighbors never read it.
  const createJacobi = (level, source, target, weight) =>
    Fn(() => {
      const cell = level.grid.cellOf(instanceIndex);
      const value = source.element(instanceIndex);
      const jacobi = neighborSum(level, source, cell)
        .sub(level.rhs.element(instanceIndex).mul(level.spacing2))
        .div(6);
      target
        .element(instanceIndex)
        .assign(select(isSolid(level, cell), value, mix(value, jacobi, weight)));
    })().compute(level.grid.count);

  // NOTE Pairs end in level.pressure
  const jacobiPairs = (level, pairs, weight) => {
    const forward = createJacobi(level, level.pressure, level.temp, weight);
    const backward = createJacobi(level, level.temp, level.pressure, weight);
    return Array.from({ length: pairs }, () => [forward, backward]).flat();
  };

  const finePressureAt = (buffer, cell, x, y, z) => pressureAt(levels[0], buffer, cell, x, y, z);

  if (options.multigridCycles === 0) {
    return {
      nodes: jacobiPairs(levels[0], options.solveIterations / 2, 1),
      setupNodes: [],
      buffers,
      pressureAt: finePressureAt,
    };
  }

  // NOTE Coarse collider masks, by majority of the 8 children. Run once after the fine mask changes.
  const createSolidRestrict = (fineLevel, coarseLevel) =>
    Fn(() => {
      const coarseCell = coarseLevel.grid.cellOf(instanceIndex);
      const count = float(0).toVar();
      for (let k = 0; k < 8; k++) {
        const child = coarseCell.mul(2).add(ivec3(k & 1, (k >> 1) & 1, (k >> 2) & 1));
        count.addAssign(
          select(fineLevel.grid.isInside(child).and(isSolid(fineLevel, child)), float(1), float(0)),
        );
      }
      coarseLevel.solid
        .element(instanceIndex)
        .assign(select(count.greaterThan(SOLID_CHILDREN), float(1), float(0)));
    })().compute(coarseLevel.grid.count);

  // NOTE Residual of the 8 fine children, averaged over the fluid children. The coarse correction starts at 0.
  const createRestrict = (fineLevel, coarseLevel) =>
    Fn(() => {
      const coarseCell = coarseLevel.grid.cellOf(instanceIndex);
      const sum = float(0).toVar();
      const children = float(0).toVar();
      for (let k = 0; k < 8; k++) {
        const child = coarseCell.mul(2).add(ivec3(k & 1, (k >> 1) & 1, (k >> 2) & 1));
        const index = fineLevel.grid.clampedIndex(child);
        const center = fineLevel.pressure.element(index);
        const laplacian = neighborSum(fineLevel, fineLevel.pressure, child)
          .sub(center.mul(6))
          .div(fineLevel.spacing2);
        const residual = fineLevel.rhs.element(index).sub(laplacian);
        const valid = fineLevel.grid.isInside(child).and(isSolid(fineLevel, child).not());
        sum.addAssign(select(valid, residual, float(0)));
        children.addAssign(select(valid, float(1), float(0)));
      }
      coarseLevel.rhs.element(instanceIndex).assign(sum.div(max(children, 1)));
      coarseLevel.pressure.element(instanceIndex).assign(0);
    })().compute(coarseLevel.grid.count);

  // NOTE Adds the trilinear coarse correction to the fine level
  const createProlong = (fineLevel, coarseLevel) =>
    Fn(() => {
      const cell = fineLevel.grid.cellOf(instanceIndex);
      const coarsePosition = vec3(cell).add(0.5).mul(0.5).sub(0.5);
      const correction = coarseLevel.grid.sampleFloat(coarseLevel.pressure, coarsePosition);
      const p = fineLevel.pressure.element(instanceIndex);
      p.assign(p.add(correction));
    })().compute(fineLevel.grid.count);

  const solidRestricts = levels
    .slice(1)
    .map((coarse, index) => createSolidRestrict(levels[index], coarse));
  const restricts = levels.slice(1).map((coarse, index) => createRestrict(levels[index], coarse));
  const prolongs = levels.slice(1).map((coarse, index) => createProlong(levels[index], coarse));
  const smooths = levels.map((level) => jacobiPairs(level, SMOOTH_PAIRS, SMOOTH_WEIGHT));
  const coarsest = levels[levels.length - 1];
  const coarseSolve = jacobiPairs(coarsest, options.solveIterations / 2, SMOOTH_WEIGHT);

  // NOTE One V-cycle: smooth and restrict down, solve the coarsest level, prolong and smooth up
  const cycle = [];
  for (let l = 0; l < levels.length - 1; l++) cycle.push(...smooths[l], restricts[l]);
  cycle.push(...coarseSolve);
  for (let l = levels.length - 2; l >= 0; l--) cycle.push(prolongs[l], ...smooths[l]);

  return {
    nodes: Array.from({ length: options.multigridCycles }, () => cycle).flat(),
    setupNodes: solidRestricts,
    buffers,
    pressureAt: finePressureAt,
  };
};
