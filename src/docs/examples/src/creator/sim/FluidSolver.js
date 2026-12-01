import { Vector3 } from 'three';
import * as tsl from 'three/tsl';
import { createOutput } from './output';
import { createPhysics } from './physics';

export { TEMPERATURE_OUTPUT_RANGE } from './output';

export class FluidSolver {
  packNodes = new Map();
  stepCount = 0;
  substepCount = 0;
  needsReset = true;
  needsSolid = false;

  constructor(config) {
    this.config = config;
    this.physics = createPhysics(tsl, config);
    this.output = createOutput(config, this.physics);
    this.domainSize = new Vector3(...config.voxelCount).multiplyScalar(config.voxelSize);
    this.outputDimensions = this.output.dimensions;
    this.outputCount = this.output.outputCount;

    const physics = this.physics.kernels;
    const output = this.output.kernels;
    this.solidNodes = physics.solid;
    this.resetNodes = [...physics.reset, ...output.reset];
    this.stepNodes = [...physics.advect, ...output.advect, ...physics.project];
  }

  setSlice(min, max) {
    this.output.setSlice(min, max);
  }

  get frame() {
    return this.stepCount;
  }

  get elapsed() {
    return this.stepCount / this.config.timestep;
  }

  updateColliders() {
    this.needsSolid = true;
  }

  setCollision(index, collides) {
    this.physics.setCollision(index, collides);
    this.config.colliders[index].collides = collides;
    this.needsSolid = true;
  }

  step(renderer) {
    if (this.needsReset) this.reset(renderer);
    if (this.needsSolid) {
      renderer.compute(this.solidNodes);
      this.needsSolid = false;
    }
    this.physics.substepTimes(this.stepCount).forEach((time) => {
      this.physics.setTime(time);
      this.output.setSubstep(this.substepCount);
      renderer.compute(this.stepNodes);
      this.substepCount++;
    });
    this.stepCount++;
  }

  reset(renderer) {
    renderer.compute(this.resetNodes);
    this.stepCount = 0;
    this.substepCount = 0;
    this.needsReset = false;
    this.needsSolid = false;
  }

  readDensity(renderer) {
    return this.readChannel(renderer, 'density');
  }

  async readChannel(renderer, channel) {
    let nodes = this.packNodes.get(channel);
    if (!nodes) {
      nodes = this.output.createPackNodes(channel);
      this.packNodes.set(channel, nodes);
    }
    renderer.compute(nodes);
    const buffer = await renderer.getArrayBufferAsync(this.output.packedDensity.value);
    return new Uint8Array(buffer, 0, this.outputCount);
  }

  dispose() {
    const nodes = [...this.stepNodes, ...this.resetNodes, ...[...this.packNodes.values()].flat()];
    new Set(nodes).forEach((node) => node.dispose());
    const { levels, ...buffers } = this.physics.buffers;
    [...Object.values(buffers), ...levels, ...this.output.buffers]
      .filter(Boolean)
      .forEach((buffer) => buffer.value.dispose());
  }
}
