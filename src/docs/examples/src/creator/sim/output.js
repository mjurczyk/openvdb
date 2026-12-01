import { Vector3 } from 'three';
import {
  Fn,
  If,
  Loop,
  clamp,
  float,
  instanceIndex,
  instancedArray,
  ivec3,
  max,
  min,
  mix,
  mx_fractal_noise_vec3,
  select,
  smoothstep,
  uint,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
import { createGrid } from './grid';
import * as tsl from 'three/tsl';

const DETAIL_PERIOD = 40;
const DETAIL_FREQUENCY = 0.35;
const DETAIL_OCTAVES = 3;
const DETAIL_DENSITY = 0.3;
export const TEMPERATURE_OUTPUT_RANGE = 2000;

export const createOutput = (config, physics) => {
  const { grid, count, backOf } = physics;
  const { scalars } = physics.buffers;
  const { cellOf, clampedIndex } = grid;
  const { atmosphere, voxelSize } = config;
  const detail = config.upscalingDetail;

  const dimensions = config.voxelCount.map((n) => Math.max(1, Math.round(n * config.upscaling)));
  const outputStep = new Vector3(...config.voxelCount).divide(new Vector3(...dimensions));
  const output = createGrid(tsl, ...dimensions);
  const outputCount = output.count;
  const packedCount = Math.ceil(outputCount / 4);
  const packedDensity = instancedArray(packedCount, 'uint');

  const coordA = instancedArray(count, 'vec4');
  const coordB = instancedArray(count, 'vec4');
  const coordTempA = instancedArray(count, 'vec4');
  const coordTempB = instancedArray(count, 'vec4');
  const occupancy = instancedArray(count, 'float');
  const resetA = uniform(0);
  const resetB = uniform(0);
  const weightA = uniform(0);
  const sliceMin = uniform(new Vector3());
  const sliceMax = uniform(new Vector3());

  const setSlice = (low, high) => {
    const size = new Vector3(...dimensions);
    sliceMin.value.copy(low).multiply(size).round();
    sliceMax.value.copy(high).multiply(size).round();
  };
  setSlice(config.output.sliceMin, config.output.sliceMax);

  const setSubstep = (n) => {
    resetA.value = n % DETAIL_PERIOD === 0 ? 1 : 0;
    resetB.value = (n + Math.floor(DETAIL_PERIOD / 2)) % DETAIL_PERIOD === 0 ? 1 : 0;
    const phase = ((n + 1) % DETAIL_PERIOD) / DETAIL_PERIOD;
    weightA.value = 1 - Math.abs(2 * phase - 1);
  };

  const advectCoordinates = Fn(() => {
    const back = backOf(cellOf(instanceIndex));
    coordTempA.element(instanceIndex).assign(grid.sampleVec4(coordA, back));
    coordTempB.element(instanceIndex).assign(grid.sampleVec4(coordB, back));
  })().compute(count);

  const commitCoordinates = Fn(() => {
    const position = vec4(vec3(cellOf(instanceIndex)), 0);
    coordA
      .element(instanceIndex)
      .assign(select(resetA.greaterThan(0.5), position, coordTempA.element(instanceIndex)));
    coordB
      .element(instanceIndex)
      .assign(select(resetB.greaterThan(0.5), position, coordTempB.element(instanceIndex)));
  })().compute(count);

  const resetCoordinates = Fn(() => {
    const position = vec4(vec3(cellOf(instanceIndex)), 0);
    coordA.element(instanceIndex).assign(position);
    coordB.element(instanceIndex).assign(position);
  })().compute(count);

  const outputOf = (channel, value) => {
    switch (channel) {
      case 'density':
        return atmosphere ? value.w.div(atmosphere.cloudWaterRange) : value.x;
      case 'temperature':
        return value.y.div(TEMPERATURE_OUTPUT_RANGE);
      case 'fuel':
        return value.z;
      case 'flames':
        return value.w;
    }
  };

  const { blendMargins } = config.output;
  const outputVoxelSize = vec3(outputStep.x, outputStep.y, outputStep.z).mul(voxelSize);
  const blendWeight = (cell) => {
    const low = cell.add(0.5).sub(sliceMin).mul(outputVoxelSize);
    const high = vec3(sliceMax).sub(cell.add(0.5)).mul(outputVoxelSize);
    const fade = (margin, distance) => (margin > 0 ? smoothstep(0, margin, distance) : float(1));
    return fade(blendMargins.sides, min(min(low.x, high.x), min(low.z, high.z)))
      .mul(fade(blendMargins.bottom, low.y))
      .mul(fade(blendMargins.top, high.y));
  };

  const createPackNodes = (channel) => {
    const computeOccupancy = Fn(() => {
      const cell = cellOf(instanceIndex);
      const highest = float(0).toVar();
      for (let k = 0; k < 27; k++) {
        const offset = ivec3((k % 3) - 1, (Math.floor(k / 3) % 3) - 1, Math.floor(k / 9) - 1);
        highest.assign(
          max(highest, outputOf(channel, scalars.element(clampedIndex(cell.add(offset))))),
        );
      }
      occupancy.element(instanceIndex).assign(highest);
    })().compute(count);

    const pack = Fn(() => {
      const first = instanceIndex.mul(4);
      const packed = uint(0).toVar();
      Loop(4, ({ i }) => {
        const outputIndex = first.add(uint(i));
        const outputCell = output.cellOf(outputIndex);
        const position = vec3(outputCell)
          .add(0.5)
          .mul(vec3(outputStep.x, outputStep.y, outputStep.z))
          .sub(0.5);
        const value = float(0).toVar();

        if (detail > 0) {
          const occupied = occupancy
            .element(clampedIndex(ivec3(position.add(0.5))))
            .greaterThan(0);
          If(occupied, () => {
            const noiseA = mx_fractal_noise_vec3(
              grid.sampleVec4(coordA, position).xyz.mul(DETAIL_FREQUENCY),
              DETAIL_OCTAVES,
            );
            const noiseB = mx_fractal_noise_vec3(
              grid.sampleVec4(coordB, position).xyz.mul(DETAIL_FREQUENCY),
              DETAIL_OCTAVES,
            );
            const noise = mix(noiseB, noiseA, weightA);
            const displaced = outputOf(
              channel,
              grid.sampleVec4(scalars, position.add(noise.mul(detail))),
            );
            value.assign(displaced.mul(max(noise.x.mul(DETAIL_DENSITY * detail).add(1), 0)));
          });
        } else {
          value.assign(outputOf(channel, grid.sampleVec4(scalars, position)));
        }

        const cell = vec3(outputCell);
        const inside = cell
          .greaterThanEqual(sliceMin)
          .all()
          .and(cell.lessThan(sliceMax).all())
          .and(outputIndex.lessThan(uint(outputCount)));
        const byte = uint(
          clamp(select(inside, value.mul(blendWeight(cell)), float(0)), 0, 1)
            .mul(255)
            .round(),
        );
        packed.assign(packed.bitOr(byte.shiftLeft(uint(i).mul(8))));
      });
      packedDensity.element(instanceIndex).assign(packed);
    })().compute(packedCount);
    return detail > 0 ? [computeOccupancy, pack] : [pack];
  };

  return {
    dimensions,
    outputCount,
    packedDensity,
    setSlice,
    setSubstep,
    createPackNodes,
    kernels: {
      reset: [resetCoordinates],
      advect: detail > 0 ? [advectCoordinates, commitCoordinates] : [],
    },
    buffers: [packedDensity, coordA, coordB, coordTempA, coordTempB, occupancy],
  };
};
