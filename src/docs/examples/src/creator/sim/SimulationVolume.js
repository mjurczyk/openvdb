import { Box3, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { FrameVolume } from 'three-openvdb';
import { cloudWaterExtinction } from './atmosphere';
import { colliderMatrix, createColliderGeometry } from './colliderShape';
import { FluidSolver } from './FluidSolver';
import { resolveGraph } from './graph';

// NOTE Playback shows frames at this rate at speed 1, as in EmberGen
const PLAYBACK_FPS = 60;
export const MIN_PLAYBACK_SPEED = 0.05;
export const MAX_PLAYBACK_SPEED = 2;
// NOTE Solver steps in one render frame: at most this many during playback (no spiral on slow frames),
// NOTE about this many while seeking
const MAX_PLAYBACK_STEPS = 4;
const SEEK_STEPS = 8;
// NOTE Output voxels on the longest side of the preview grid. The simulation keeps its full voxel count.
const PREVIEW_SIZE = 64;
// NOTE Optical depth of grid value 1.0 across the longest domain side. An atmosphere uses the cloud water extinction.
const SMOKE_EXTINCTION = 1000;
// NOTE Flames grid value 0 to 1 as temperature, with the emission values of the Rendering Frame explosion
export const FLAME_PROPS = { temperatureRange: [600, 7000], emissiveIntensity: 25 };
// NOTE Values of a resolved shape or force that come from the node transforms
const PLACEMENT_KEYS = ['position', 'inverseRotation', 'rotation', 'axis'];

// NOTE Runs a graph document on the GPU and shows a low resolution output grid as a FrameVolume.
// NOTE With combustion, the flames grid is the emission.
export class SimulationVolume {
  colliderMaterial = new MeshStandardMaterial({ color: 0x8a8f99, roughness: 0.8 });
  colliderGeometries = [];
  // NOTE { mesh, shape } of each collider shape. The mesh follows the shape when it moves.
  colliderMeshes = [];
  accumulator = 0;
  reading = false;
  // NOTE The grid changed after the last readback started
  dirty = false;
  disposed = false;

  constructor(graph) {
    const config = resolveGraph(graph);

    // NOTE The preview output has no upscaling and no upscaling detail. Rendering stays cheap.
    const previewScale = Math.min(1, PREVIEW_SIZE / Math.max(...config.voxelCount));
    this.solver = new FluidSolver({ ...config, upscaling: previewScale, upscalingDetail: 0 });
    this.voxelCount = config.voxelCount;
    this.bbox = new Box3(
      config.domainMin.clone(),
      config.domainMin.clone().add(this.solver.domainSize),
    );
    this.hasFlames = config.combustion !== null;

    // NOTE Cloud water extinction comes from the droplet size, at the domain center altitude
    const { atmosphere } = config;
    const size = this.bbox.getSize(new Vector3());
    const extinction = atmosphere
      ? cloudWaterExtinction(
          atmosphere,
          atmosphere.cloudWaterRange,
          this.bbox.getCenter(new Vector3()).y,
        ) * Math.max(size.x, size.y, size.z)
      : SMOKE_EXTINCTION;

    // NOTE Grid values are absolute amounts, so the mean density must not rescale them.
    // NOTE No mipmaps: the CPU would build them again for each new grid.
    this.object = new FrameVolume(new Uint8Array(this.solver.outputCount), {
      ...(this.hasFlames
        ? { ...FLAME_PROPS, emissiveGrid: new Uint8Array(this.solver.outputCount) }
        : {}),
      extinction,
      dimensions: this.solver.outputDimensions,
      bbox: this.bbox,
      normalizeDensity: false,
      mipmaps: false,
    });

    // NOTE Collider shapes as meshes, in the same space as the grid. The volume stops at their depth.
    config.colliders
      .filter((collider) => collider.show)
      .forEach((collider) =>
        collider.shapes.forEach((shape) => this.object.add(this.createColliderMesh(shape))),
      );

    this.state = {
      frame: 0,
      frameCount: config.playback.frameCount,
      // NOTE Simulated seconds of the current frame
      time: 0,
      playing: !config.freeze,
      // NOTE Frame that a seek moves to, or null
      seekTarget: null,
      // NOTE Playback rate multiplier. Display only: the frames are the same at every speed.
      playbackSpeed: 1,
    };
  }

  get outputDimensions() {
    return this.solver.outputDimensions;
  }

  play() {
    // NOTE Play at the last frame starts again from frame 0
    if (this.state.frame >= this.state.frameCount) this.seek(0);
    this.state.playing = true;
  }

  pause() {
    this.state.playing = false;
  }

  // NOTE Forward: steps on. Backward: reset and simulate again (the solver is deterministic).
  seek(frame) {
    const target = Math.round(Math.min(Math.max(frame, 0), this.state.frameCount));
    this.state.seekTarget = target === this.solver.frame ? null : target;
  }

  // NOTE The same nodes with new transforms or collider collision. The solver uniforms change, the simulation goes on.
  setTransforms(graph) {
    const next = resolveGraph(graph);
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

  // NOTE All channels use one GPU buffer, so the flames are read after the density
  async readGrids(renderer) {
    const density = await this.solver.readDensity(renderer);
    const flames = this.hasFlames ? await this.solver.readChannel(renderer, 'flames') : null;
    return { density, flames };
  }

  // NOTE One readback at a time. The textures show the newest finished readback.
  update(renderer, delta) {
    if (this.runSteps(renderer, delta)) this.dirty = true;
    this.state.frame = this.solver.frame;
    this.state.time = this.solver.elapsed;
    if (!this.dirty || this.reading) return;

    this.dirty = false;
    this.reading = true;
    this.readGrids(renderer)
      .then(({ density, flames }) => {
        if (this.disposed) return;
        const [volume] = this.object.volumes;
        volume.densityMap3D.image.data = density;
        volume.densityMap3D.needsUpdate = true;
        if (flames) {
          volume.emissiveMap3D.image.data = flames;
          volume.emissiveMap3D.needsUpdate = true;
        }
      })
      .catch((error) => {
        // NOTE dispose stops the readback of the solver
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
