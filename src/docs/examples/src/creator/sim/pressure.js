import { createGrid } from './grid';

const SMOOTH_WEIGHT = 6 / 7;
const SMOOTH_PAIRS = 1;
const COARSEST_SIZE = 4;
const SOLID_CHILDREN = 4;

export const createPressureSolver = (
  tsl,
  fine,
  pressure,
  pressureTemp,
  divergence,
  solid,
  options,
) => {
  const { Fn, float, instanceIndex, instancedArray, ivec3, max, mix, select, vec3 } = tsl;
  const buffers = [];
  const levels = [
    { grid: fine, pressure, temp: pressureTemp, rhs: divergence, solid, spacing2: 1 },
  ];

  if (options.multigridCycles > 0) {
    for (;;) {
      const { grid, spacing2 } = levels[levels.length - 1];
      if (Math.min(grid.nx, grid.ny, grid.nz) <= COARSEST_SIZE) break;
      if (grid.nx % 2 || grid.ny % 2 || grid.nz % 2) break;
      const coarse = createGrid(
        tsl,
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
    const center = buffer.element(level.grid.indexOf(cell));
    const closed = options.isClosedFace(x, y, z);
    const outside = closed ? center : center.negate();
    const inside = level.grid.isInside(next);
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
