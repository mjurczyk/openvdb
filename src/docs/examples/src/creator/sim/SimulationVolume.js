import { Box3, Mesh, MeshStandardMaterial } from 'three';
import { FrameVolume } from 'three-openvdb';
import { colliderMatrix, createColliderGeometry } from './colliderShape';
import { FluidSolver } from './FluidSolver';
import { resolveGraph } from './graph';

const PLAYBACK_FPS = 60;
export const MIN_PLAYBACK_SPEED = 0.05;
export const MAX_PLAYBACK_SPEED = 2;
const MAX_PLAYBACK_STEPS = 4;
const SEEK_STEPS = 8;
const PREVIEW_SIZE = 64;

const PLACEMENT_KEYS = ['position', 'inverseRotation', 'rotation', 'axis'];

export class SimulationVolume {
  colliderMaterial = new MeshStandardMaterial({ color: 0x8a8f99, roughness: 0.8 });
  colliderGeometries = [];
  colliderMeshes = [];
  accumulator = 0;
  reading = false;
  dirty = false;
  disposed = false;

  constructor(graph, { look, presetVoxelCount = false } = {}) {
    const config = resolveGraph(graph, { presetVoxelCount });
    const previewScale = Math.min(1, PREVIEW_SIZE / Math.max(...config.voxelCount));

    this.presetVoxelCount = presetVoxelCount;
    this.solver = new FluidSolver({ ...config, upscaling: previewScale, upscalingDetail: 0 });
    this.voxelCount = config.voxelCount;
    this.bbox = new Box3(
      config.domainMin.clone(),
      config.domainMin.clone().add(this.solver.domainSize),
    );
    this.hasFlames = config.combustion !== null;

    this.object = new FrameVolume(new Uint8Array(this.solver.outputCount), {
      emissiveGrid: new Uint8Array(this.solver.outputCount),
      dimensions: this.solver.outputDimensions,
      bbox: this.bbox,
      mipmaps: false,
    });
    this.setLook(look);

    config.colliders
      .filter((collider) => collider.show)
      .forEach((collider) =>
        collider.shapes.forEach((shape) => this.object.add(this.createColliderMesh(shape))),
      );

    this.state = {
      frame: 0,
      frameCount: config.playback.frameCount,
      time: 0,
      playing: false,
      seekTarget: null,
      playbackSpeed: 1,
    };
  }

  get outputDimensions() {
    return this.solver.outputDimensions;
  }

  get emissiveChannel() {
    const { emissiveGrid } = this.look;

    return emissiveGrid === 'temperature' || (emissiveGrid === 'flames' && this.hasFlames)
      ? emissiveGrid
      : null;
  }

  setLook(look) {
    const previousChannel = this.look ? this.emissiveChannel : null;
    const volume = this.object;

    this.look = { ...look };
    volume.baseColor.set(look.baseColor);
    volume.absorbance = look.absorbance;
    volume.densityScale = look.densityScale;
    volume.opacity = look.opacity;
    volume.extinction = look.extinction;
    volume.angstromExponent = look.angstromExponent;
    volume.phase = look.phase;
    volume.phaseG = look.phaseG;
    volume.phaseBackG = look.phaseBackG;
    volume.phaseBackWeight = look.phaseBackWeight;
    volume.phaseGExponent = look.phaseGExponent;
    volume.shadowSteps = look.shadowSteps;
    volume.emissiveIntensity = look.emissiveIntensity;
    volume.temperatureRange.set(look.temperatureMin, look.temperatureMax);
    volume.emissionSpectrum = look.emissionSpectrum;

    if (volume.normalizeDensity !== look.normalizeDensity) {
      volume.normalizeDensity = look.normalizeDensity;
      this.dirty = true;
    }

    if (this.emissiveChannel !== previousChannel) {
      const texture = volume.volumes[0].emissiveMap3D;

      texture.image.data = new Uint8Array(this.solver.outputCount);
      texture.needsUpdate = true;
      this.dirty = true;
    }
  }

  play() {
    if (this.state.frame >= this.state.frameCount) this.seek(0);
    this.state.playing = true;
  }

  pause() {
    this.state.playing = false;
  }

  seek(frame) {
    const target = Math.round(Math.min(Math.max(frame, 0), this.state.frameCount));
    this.state.seekTarget = target === this.solver.frame ? null : target;
  }

  setTransforms(graph) {
    const next = resolveGraph(graph, { presetVoxelCount: this.presetVoxelCount });
    const { config } = this.solver;
    const copyPlacement = (to, from) => PLACEMENT_KEYS.forEach((key) => to[key]?.copy(from[key]));
    const copyAll = (to, from) => to.forEach((item, index) => copyPlacement(item, from[index]));

    config.emitters.forEach((emitter, index) => {
      copyAll(emitter.shapes, next.emitters[index].shapes);
      copyAll(emitter.forces, next.emitters[index].forces);
    });
    copyAll(config.forces, next.forces);
    config.colliders.forEach((collider, index) => {
      copyAll(collider.shapes, next.colliders[index].shapes);
      if (collider.collides !== next.colliders[index].collides) {
        this.solver.setCollision(index, next.colliders[index].collides);
      }
    });

    this.colliderMeshes.forEach(({ mesh, shape }) =>
      colliderMatrix(shape).decompose(mesh.position, mesh.quaternion, mesh.scale),
    );
    if (config.colliders.length > 0) this.solver.updateColliders();
  }

  setPlaybackSpeed(speed) {
    this.state.playbackSpeed = Math.min(Math.max(speed, MIN_PLAYBACK_SPEED), MAX_PLAYBACK_SPEED);
  }

  runSteps(renderer, delta) {
    const { state, solver } = this;
    const { stepsPerFrame } = solver.config;

    if (state.seekTarget !== null) {
      if (state.seekTarget < solver.frame) solver.reset(renderer);
      const frames = Math.min(
        state.seekTarget - solver.frame,
        Math.max(1, Math.round(SEEK_STEPS / stepsPerFrame)),
      );
      for (let i = 0; i < frames; i++) solver.step(renderer);
      if (solver.frame === state.seekTarget) state.seekTarget = null;
      this.accumulator = 0;
      return true;
    }

    if (!state.playing) return false;

    const frame = 1 / (PLAYBACK_FPS * state.playbackSpeed);
    const maxFrames = Math.max(1, Math.floor(MAX_PLAYBACK_STEPS / stepsPerFrame));
    this.accumulator = Math.min(this.accumulator + delta, frame * maxFrames);
    let stepped = false;
    while (this.accumulator >= frame) {
      this.accumulator -= frame;
      if (solver.frame >= state.frameCount) {
        if (!solver.config.playback.loop) {
          state.playing = false;
          break;
        }
        solver.reset(renderer);
      }
      solver.step(renderer);
      stepped = true;
    }
    return stepped;
  }

  updateMipmaps() {
    const { playing, seekTarget, frame, frameCount } = this.state;
    const advancing = seekTarget !== null || (playing && frame < frameCount);

    this.object.mipmaps = !advancing;
  }

  async readGrids(renderer) {
    const channel = this.emissiveChannel;
    const density = await this.solver.readDensity(renderer);
    const emissive = channel ? await this.solver.readChannel(renderer, channel) : null;
    return { density, emissive };
  }

  updateDensityStats(density) {
    let sum = 0;
    let count = 0;

    for (let i = 0; i < density.length; i++) {
      if (density[i] > 0) {
        sum += density[i];
        count++;
      }
    }

    this.object.volumes[0].densityStats = { sum: sum / 255, count };
    this.object.updateMeanDensity();
  }

  update(renderer, delta) {
    if (this.runSteps(renderer, delta)) this.dirty = true;
    this.state.frame = this.solver.frame;
    this.state.time = this.solver.elapsed;
    this.updateMipmaps();
    if (!this.dirty || this.reading) return;

    this.dirty = false;
    this.reading = true;
    this.readGrids(renderer)
      .then(({ density, emissive }) => {
        if (this.disposed) return;
        const [volume] = this.object.volumes;
        volume.densityMap3D.image.data = density;
        volume.densityMap3D.needsUpdate = true;
        if (this.object.normalizeDensity) this.updateDensityStats(density);

        if (emissive && this.emissiveChannel) {
          volume.emissiveMap3D.image.data = emissive;
          volume.emissiveMap3D.needsUpdate = true;
        }
      })
      .catch((error) => {
        if (!this.disposed)
          console.error('SimulationVolume: could not read the output grid', error);
      })
      .finally(() => {
        this.reading = false;
      });
  }

  createColliderMesh(shape) {
    const geometry = createColliderGeometry(shape);
    this.colliderGeometries.push(geometry);
    const mesh = new Mesh(geometry, this.colliderMaterial);
    colliderMatrix(shape).decompose(mesh.position, mesh.quaternion, mesh.scale);
    this.colliderMeshes.push({ mesh, shape });
    return mesh;
  }

  dispose() {
    this.disposed = true;
    this.colliderGeometries.forEach((geometry) => geometry.dispose());
    this.colliderMaterial.dispose();
    this.solver.dispose();
    this.object.dispose();
  }
}
