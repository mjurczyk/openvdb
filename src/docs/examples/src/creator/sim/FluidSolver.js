import { Vector3, Vector4 } from 'three';
import {
  Fn,
  If,
  Loop,
  clamp,
  cross,
  dot,
  exp,
  float,
  floor,
  instanceIndex,
  instancedArray,
  int,
  ivec3,
  length,
  max,
  min,
  mix,
  mod,
  mx_fractal_noise_vec3,
  pow,
  select,
  smoothstep,
  uint,
  uniform,
  uniformArray,
  vec3,
  vec4,
} from 'three/tsl';
import {
  EPSILON,
  LATENT_HEAT,
  REFERENCE_PRESSURE,
  SPECIFIC_HEAT,
  VAPOR_GAS_CONSTANT,
  VIRTUAL_FACTOR,
  environmentTable,
} from './atmosphere';
import { AMBIENT_TEMPERATURE } from './graph';
import { createGrid } from './grid';
import { createPressureSolver } from './pressure';

// NOTE Solver steps between resets of one set of detail texture coordinates. The two sets are half a period apart.
const DETAIL_PERIOD = 40;
// NOTE Detail noise: frequency in simulation voxels, octaves
const DETAIL_FREQUENCY = 0.35;
const DETAIL_OCTAVES = 3;
// NOTE Damping layer under the open top: fraction of the domain height, relaxation time in seconds
const SPONGE_DEPTH = 0.2;
const SPONGE_TIME = 60;
// NOTE Density variation of the detail, relative to the displacement
const DETAIL_DENSITY = 0.3;
// NOTE Kelvin above ambient that maps to 1.0 in the temperature output grid
export const TEMPERATURE_OUTPUT_RANGE = 2000;
// NOTE Stencil reach of the large vorticity curl, in voxels
const LARGE_VORTICITY_REACH = 4;

// NOTE Saturation mixing ratio (Bolton 1980), kg/kg
const saturationMixingRatio = (temperature, pressure) => {
  const celsius = temperature.sub(273.15);
  const vaporPressure = exp(celsius.mul(17.67).div(celsius.add(243.5))).mul(611.2);
  return vaporPressure.mul(EPSILON).div(max(pressure.sub(vaporPressure), 1));
};

// NOTE Stable fluids solver in TSL compute (Stam 1999, Fedkiw et al. 2001) with MacCormack velocity advection
// NOTE (Selle et al. 2008), multigrid pressure, moist thermodynamics (Harris et al. 2003) and an upscaled output
// NOTE grid with flow-advected detail (after Kim et al. 2008). Velocity is in voxels per second here.
export class FluidSolver {
  config;
  voxelCount;
  domainSize;
  // NOTE Output grid: voxelCount * upscaling
  outputDimensions;
  outputCount;

  // NOTE Output grid as 8-bit values, 4 voxels in each uint. Holds the channel of the last read.
  packedDensity;

  stepNodes;
  // NOTE Occupancy and pack kernels of each output channel, made on the first read
  packNodes = new Map();
  createPackNodes;
  // NOTE Collider mask and coarse collider masks
  solidNodes;
  // NOTE Collision uniform of each collider: 1 blocks the flow, 0 does not
  colliderCollision;
  // NOTE Collider masks, then the start state
  resetNodes;
  // NOTE Storage buffers. Their GPU memory is freed only by an explicit dispose.
  buffers;
  // NOTE Slicing mask in output voxels: min inclusive, max exclusive. Uniforms, so a change needs no new shaders.
  sliceMinCell = uniform(new Vector3());
  sliceMaxCell = uniform(new Vector3());
  // NOTE Detail texture coordinates: reset flags of set A and B for the next step, blend weight of set A
  resetA = uniform(0);
  resetB = uniform(0);
  weightA = uniform(0);
  // NOTE Simulated seconds of the current step, for animated noise
  time = uniform(0);
  // NOTE One activity uniform for each emitter, set on the CPU from the burst timing
  emitterActivity;
  stepCount = 0;
  substepCount = 0;
  // NOTE New buffers are zero. The first step sets the detail texture coordinates first.
  needsReset = true;
  // NOTE A collider moved. The next step builds the collider masks again.
  needsSolid = false;

  constructor(config) {
    const [nx, ny, nz] = config.voxelCount;
    this.config = config;
    const grid = createGrid(nx, ny, nz);
    const count = grid.count;
    this.voxelCount = count;
    this.domainSize = new Vector3(nx, ny, nz).multiplyScalar(config.voxelSize);

    // NOTE Output voxels on each axis. An upscaling below 1 gives a coarser output grid than the simulation.
    this.outputDimensions = config.voxelCount.map((n) =>
      Math.max(1, Math.round(n * config.upscaling)),
    );
    // NOTE Simulation voxels in one output voxel, on each axis
    const outputStep = new Vector3(...config.voxelCount).divide(
      new Vector3(...this.outputDimensions),
    );
    const output = createGrid(...this.outputDimensions);
    this.outputCount = output.count;

    const voxelSize = config.voxelSize;
    // NOTE Seconds of one solver step
    const dt = 1 / (config.timestep * config.stepsPerFrame);
    const { atmosphere } = config;
    const detail = config.upscalingDetail;

    const velocity = instancedArray(count, 'vec4');
    const velocityForward = instancedArray(count, 'vec4');
    const velocityAdvected = instancedArray(count, 'vec4');
    // NOTE x: smoke, y: potential temperature above ambient, z: vapor above ambient, w: cloud water
    const scalars = instancedArray(count, 'vec4');
    const scalarsAdvected = instancedArray(count, 'vec4');
    const curl = instancedArray(count, 'vec4');
    // NOTE Curl of the wide stencil. Only with large vorticity.
    const curlLarge = config.largeVorticity > 0 ? instancedArray(count, 'vec4') : null;
    // NOTE Curl before the step, moved with the flow. The difference to the new curl is the swirl that advection lost.
    const anyVorticityBuffers = config.vorticity > 0 || config.largeVorticity > 0;
    const curlAdvected = anyVorticityBuffers ? instancedArray(count, 'vec4') : null;
    const curlLargeAdvected = curlLarge ? instancedArray(count, 'vec4') : null;
    const divergence = instancedArray(count, 'float');
    const pressure = instancedArray(count, 'float');
    const pressureTemp = instancedArray(count, 'float');
    // NOTE Two staggered sets of texture coordinates for the upscaler detail, carried by the flow
    const coordA = instancedArray(count, 'vec4');
    const coordB = instancedArray(count, 'vec4');
    const coordTempA = instancedArray(count, 'vec4');
    const coordTempB = instancedArray(count, 'vec4');
    // NOTE 1 where the output value is above 0 within one voxel. The upscaler skips the noise elsewhere.
    const occupancy = instancedArray(count, 'float');
    // NOTE 1 inside Collider shapes, 0 in fluid. Built at reset, and again after a collider moves.
    const solid = instancedArray(count, 'float');
    // NOTE 4 bytes in each uint. The last uint is padded when the output count is not a multiple of 4.
    const packedCount = Math.ceil(this.outputCount / 4);
    this.packedDensity = instancedArray(packedCount, 'uint');

    const pressureSolver = createPressureSolver(grid, pressure, pressureTemp, divergence, solid, {
      isClosedFace: (x, y, z) =>
        (x < 0 && config.walls.negativeX) ||
        (x > 0 && config.walls.positiveX) ||
        (z < 0 && config.walls.negativeZ) ||
        (z > 0 && config.walls.positiveZ) ||
        (y < 0 && config.solidGround) ||
        (y > 0 && config.walls.ceiling),
      multigridCycles: config.multigridCycles,
      solveIterations: config.solveIterations,
    });

    // NOTE Ambient air of each voxel layer, read with linear interpolation in y
    const environment = atmosphere
      ? instancedArray(environmentTable(atmosphere, ny, config.domainMin.y, voxelSize), 'vec4')
      : null;

    this.buffers = [
      velocity,
      velocityForward,
      velocityAdvected,
      scalars,
      scalarsAdvected,
      curl,
      divergence,
      pressure,
      pressureTemp,
      coordA,
      coordB,
      coordTempA,
      coordTempB,
      occupancy,
      solid,
      this.packedDensity,
      ...pressureSolver.buffers,
      ...(environment ? [environment] : []),
      ...(curlLarge ? [curlLarge] : []),
      ...(curlAdvected ? [curlAdvected] : []),
      ...(curlLargeAdvected ? [curlLargeAdvected] : []),
    ];

    this.emitterActivity = config.emitters.map((emitter) => ({
      emitter,
      value: uniform(emitter.activity),
    }));

    const { cellOf, clampedIndex, maxCell } = grid;
    const neighbor = (buffer, cell, x, y, z) =>
      buffer.element(clampedIndex(cell.add(ivec3(x, y, z))));

    const domainMin = vec3(config.domainMin.x, config.domainMin.y, config.domainMin.z);
    const worldOf = (position) => position.add(0.5).mul(voxelSize).add(domainMin);

    // NOTE vec4(potential temperature, Exner function, pressure, vapor) at a voxel y coordinate
    const environmentAt = (y) => {
      if (!environment) return vec4(AMBIENT_TEMPERATURE, 1, REFERENCE_PRESSURE, 0);
      const layer = clamp(y, 0, ny - 1);
      const below = floor(layer);
      const above = min(below.add(1), ny - 1);
      return mix(
        environment.element(int(below)),
        environment.element(int(above)),
        layer.sub(below),
      );
    };
    // NOTE Potential temperature and vapor move with the air. Their perturbations change with the ambient profile.
    const environmentShift = (fromY, toY) => {
      if (!environment) return vec4(0);
      const from = environmentAt(fromY);
      const to = environmentAt(toY);
      return vec4(0, from.x.sub(to.x), from.w.sub(to.w), 0);
    };

    // NOTE 1 inside the shape, 0 outside, with one voxel of soft edge against aliasing
    const shapeDistance = (shape, local) => {
      switch (shape.type) {
        case 'cylinder':
          return max(length(local.xz).sub(shape.radius), local.y.abs().sub(shape.height / 2));
        case 'sphere':
          return length(local).sub(shape.radius);
        case 'box': {
          // NOTE Exact distance of a box (Quilez)
          const q = local.abs().sub(vec3(shape.size.x, shape.size.y, shape.size.z).mul(0.5));
          return length(max(q, vec3(0))).add(min(max(q.x, max(q.y, q.z)), 0));
        }
        case 'ellipsoid': {
          // NOTE Distance bound of an ellipsoid (Quilez). Exact enough for a soft emitter edge.
          const radius = vec3(shape.radius.x, shape.radius.y, shape.radius.z);
          const k0 = length(local.div(radius));
          const k1 = length(local.div(radius.mul(radius)));
          return k0.mul(k0.sub(1)).div(max(k1, 1e-9));
        }
        case 'burst': {
          // NOTE Union of the spheres that grow at this time. Far voxels skip the loop.
          const { spheres, period } = shape.burst;
          if (spheres.length === 0) return float(1e9);
          const centers = uniformArray(
            spheres.map((sphere) => new Vector4(...sphere.center.toArray(), sphere.start)),
            'vec4',
          );
          const sizes = uniformArray(
            spheres.map(
              (sphere) => new Vector4(sphere.radius, sphere.endRadius, sphere.duration, 0),
            ),
            'vec4',
          );
          const time = period > 0 ? mod(this.time, period) : this.time;
          const bound = Math.max(
            ...spheres.map(
              (sphere) => sphere.center.length() + Math.max(sphere.radius, sphere.endRadius),
            ),
          );
          const nearest = float(1e9).toVar();
          If(length(local).lessThan(bound + voxelSize), () => {
            Loop(spheres.length, ({ i }) => {
              const sphere = centers.element(i);
              const size = sizes.element(i);
              const progress = time.sub(sphere.w).div(size.z);
              const radius = mix(size.x, size.y, clamp(progress, 0, 1));
              const alive = progress.greaterThanEqual(0).and(progress.lessThanEqual(1));
              const distance = length(local.sub(sphere.xyz)).sub(radius);
              nearest.assign(select(alive, min(nearest, distance), nearest));
            });
          });
          return nearest;
        }
      }
    };
    const shapeMask = (shape, world) => {
      const local = uniform(shape.inverseRotation).mul(world.sub(uniform(shape.position)));
      return smoothstep(voxelSize, -voxelSize, shapeDistance(shape, local));
    };

    // NOTE Acceleration of a Force: Line in m/s². The line goes through position along axis.
    const lineForce = (force, world) => {
      const axis = uniform(force.axis);
      const offset = world.sub(uniform(force.position));
      const radial = offset.sub(axis.mul(dot(offset, axis)));
      const distance = length(radial);
      const outward = radial.div(max(distance, 1e-5));
      const acceleration = axis
        .mul(force.push)
        .add(cross(axis, outward).mul(force.twist))
        .add(outward.mul(force.repel));
      const falloff =
        force.falloff.mode === 'linear'
          ? clamp(float(1).sub(distance.div(force.falloff.distance)), 0, 1)
          : float(1);
      return acceleration.mul(falloff.mul(force.activity));
    };

    // NOTE Acceleration of a Force: Noise in m/s². Fractal noise in node space, or its curl (divergence-free swirl).
    // NOTE The node rotation turns the result back to world space.
    const noiseForce = (force, world) => {
      const seed = vec3(force.seed * 17.31, force.seed * -9.13, force.seed * 5.71);
      const local = uniform(force.inverseRotation).mul(world.sub(uniform(force.position)));
      const position = local
        .div(force.scale)
        .add(seed)
        .add(vec3(this.time.mul(force.animationSpeed)));
      const field = (offset) =>
        mx_fractal_noise_vec3(position.add(offset), force.octaves, force.lacunarity, force.gain);
      let value;
      if (force.curl) {
        const e = 0.05;
        const dx = field(vec3(e, 0, 0)).sub(field(vec3(-e, 0, 0)));
        const dy = field(vec3(0, e, 0)).sub(field(vec3(0, -e, 0)));
        const dz = field(vec3(0, 0, e)).sub(field(vec3(0, 0, -e)));
        value = vec3(dy.z.sub(dz.y), dz.x.sub(dx.z), dx.y.sub(dy.x)).div(2 * e);
      } else {
        value = field(vec3(0));
      }
      return uniform(force.rotation).mul(
        value.add(force.bias).mul(force.amplitude * force.activity),
      );
    };

    // NOTE Acceleration of a Force: Point in m/s², away from the point
    const pointForce = (force, world) => {
      const offset = world.sub(uniform(force.position));
      const distance = length(offset);
      const outward = offset.div(max(distance, 1e-5));
      const { falloff } = force;
      let weight = float(1);
      if (falloff) {
        const width = Math.max(falloff.distance - falloff.innerBound, 1e-5);
        const t = clamp(distance.sub(falloff.innerBound).div(width), 0, 1);
        // NOTE pow needs a positive base
        const fade = pow(max(float(1).sub(t), 1e-6), falloff.exponent);
        weight = mix(float(falloff.floor), float(1), falloff.inverse ? float(1).sub(fade) : fade);
      }
      return outward.mul(weight.mul(force.repel * force.activity));
    };

    const forceAcceleration = (force, world) =>
      force.type === 'noise'
        ? noiseForce(force, world)
        : force.type === 'point'
          ? pointForce(force, world)
          : lineForce(force, world);

    // NOTE rate is per second for "add" modes. limit is the target of "addClamped" and "replace".
    const emit = (mode, current, mask, rate, limit) => {
      switch (mode) {
        case 'add':
          return current.add(rate.mul(mask).mul(dt));
        case 'addClamped':
          return max(current, min(current.add(rate.mul(mask).mul(dt)), limit));
        case 'replace':
          return mix(current, limit, mask);
        default:
          return current;
      }
    };

    const { combustion } = config;
    // NOTE 1 at edge and above, 0 at edge × (1 - spread) and below. Spread 0 is a step.
    const rampUp = (value, edge, spread) =>
      spread > 0
        ? clamp(
            value
              .sub(edge)
              .div(spread * edge)
              .add(1),
            0,
            1,
          )
        : select(value.greaterThanEqual(edge), float(1), float(0));

    // NOTE Emitters, condensation, combustion, buoyancy and forces. Each voxel changes only itself.
    const emitAndForce = Fn(() => {
      const cell = cellOf(instanceIndex);
      const world = worldOf(vec3(cell));
      const ambient = environmentAt(float(cell.y));
      const ambientTheta = ambient.x;
      const exner = ambient.y;
      const ambientVapor = ambient.w;
      const v = velocity.element(instanceIndex);
      const s = scalars.element(instanceIndex);
      const vel = v.xyz.toVar();
      const smoke = s.x.toVar();
      const theta = s.y.toVar();
      const vapor = s.z.toVar();
      const cloud = s.w.toVar();
      // NOTE Combustion mode: z is fuel, w is flames
      const fuel = vapor;
      const flames = cloud;
      const acceleration = vec3(0).toVar();

      this.emitterActivity.forEach(({ emitter, value: activity }) => {
        const union = emitter.shapes
          .map((shape) => shapeMask(shape, world))
          .reduce((a, b) => max(a, b));
        const mask = union.mul(activity).toVar();

        const smokeMax = float(emitter.smoke.max);
        smoke.assign(emit(emitter.smoke.mode, smoke, mask, float(emitter.smoke.rate), smokeMax));
        if (emitter.fuel.mode !== 'none') {
          fuel.assign(emit(emitter.fuel.mode, fuel, mask, float(emitter.fuel.rate), float(1)));
        }

        // NOTE Absolute targets become perturbations of the ambient air at this altitude
        const thetaTarget = float(emitter.temperature.target).div(exner).sub(ambientTheta);
        theta.assign(emit(emitter.temperature.mode, theta, mask, thetaTarget, thetaTarget));
        const vaporTarget = float(emitter.vapor.target).sub(ambientVapor);
        vapor.assign(emit(emitter.vapor.mode, vapor, mask, vaporTarget, vaporTarget));

        emitter.forces.forEach((force) => {
          acceleration.addAssign(forceAcceleration(force, world).mul(union));
        });
      });

      config.forces.forEach((force) => {
        acceleration.addAssign(forceAcceleration(force, world));
      });

      if (combustion) {
        // NOTE Fuel burns with an equal part of oxygen: premixed oxygen, and air that fuel and flames do not fill
        const air = clamp(
          float(1)
            .sub(fuel)
            .sub(flames.mul(1 - combustion.oxygenInFlames)),
          0,
          1,
        );
        const burnable = min(fuel, fuel.mul(combustion.oxygenInFuel).add(air));
        const ignition = rampUp(
          theta.add(AMBIENT_TEMPERATURE),
          combustion.ignitionTemperature,
          combustion.progressiveIgnition,
        );
        // NOTE Gains are for each unit of fuel that burns in one frame
        const burned = burnable.mul(ignition).div(config.stepsPerFrame).toVar();
        fuel.assign(max(fuel.sub(burned.mul(combustion.fuelLoss)), 0));
        theta.addAssign(burned.mul(combustion.temperatureGain));
        flames.addAssign(burned.mul(combustion.flamesGain));
        smoke.addAssign(burned.mul(combustion.smokeGain));

        // NOTE Flames below the extinction temperature become smoke
        const cold = float(1).sub(
          rampUp(
            theta.add(AMBIENT_TEMPERATURE),
            combustion.extinctionTemperature,
            combustion.progressiveExtinction,
          ),
        );
        const lost = flames
          .mul(cold)
          .mul(Math.min(combustion.extinctionFlamesLoss / config.stepsPerFrame, 1))
          .toVar();
        flames.subAssign(lost);
        smoke.addAssign(lost.mul(combustion.extinctionSmokeGain));

        acceleration.y.subAssign(fuel.mul(config.fuelWeight));
        // NOTE Released gas in voxel volumes each second. computeDivergence takes it from the divergence.
        const isFluid = solid.element(instanceIndex).lessThan(0.5);
        divergence
          .element(instanceIndex)
          .assign(select(isFluid, burned.mul(combustion.gasRelease / dt), float(0)));
      }

      if (atmosphere) {
        // NOTE Saturation adjustment: vapor above saturation condenses, cloud water below it evaporates.
        // NOTE The latent heat term in gamma keeps the result at saturation in one step.
        const temperature = ambientTheta.add(theta).mul(exner);
        const saturation = saturationMixingRatio(temperature, ambient.z);
        const gamma = float(1).add(
          saturation
            .mul((LATENT_HEAT * LATENT_HEAT) / (SPECIFIC_HEAT * VAPOR_GAS_CONSTANT))
            .div(temperature.mul(temperature)),
        );
        const condensed = max(ambientVapor.add(vapor).sub(saturation).div(gamma), cloud.negate());
        vapor.subAssign(condensed);
        cloud.addAssign(condensed);
        theta.addAssign(condensed.mul(LATENT_HEAT / SPECIFIC_HEAT).div(exner));

        // NOTE Buoyancy from virtual potential temperature, minus the weight of cloud water
        const virtualTheta = ambientTheta
          .add(theta)
          .mul(ambientVapor.add(vapor).mul(VIRTUAL_FACTOR).add(1));
        const ambientVirtualTheta = ambientTheta.mul(ambientVapor.mul(VIRTUAL_FACTOR).add(1));
        acceleration.y.addAssign(
          virtualTheta
            .sub(ambientVirtualTheta)
            .div(ambientVirtualTheta)
            .sub(cloud)
            .mul(config.gravity)
            .sub(smoke.mul(config.smokeWeight)),
        );
      } else {
        // NOTE Hot gas rises, smoke weight sinks
        acceleration.y.addAssign(theta.mul(config.buoyancy).sub(smoke.mul(config.smokeWeight)));
      }

      vel.addAssign(acceleration.div(voxelSize).mul(dt));
      // NOTE Inside colliders: no flow, no smoke, ambient air
      const isFluid = solid.element(instanceIndex).lessThan(0.5);
      velocity.element(instanceIndex).assign(select(isFluid, vec4(vel, 0), vec4(0)));
      scalars
        .element(instanceIndex)
        .assign(select(isFluid, vec4(smoke, theta, vapor, cloud), vec4(0)));
    })().compute(count);

    // NOTE Curl in 1/s, central differences over reach voxels
    const curlOf = (field, cell, reach) => {
      const right = neighbor(field, cell, reach, 0, 0).xyz;
      const left = neighbor(field, cell, -reach, 0, 0).xyz;
      const up = neighbor(field, cell, 0, reach, 0).xyz;
      const down = neighbor(field, cell, 0, -reach, 0).xyz;
      const front = neighbor(field, cell, 0, 0, reach).xyz;
      const back = neighbor(field, cell, 0, 0, -reach).xyz;
      const omega = vec3(
        up.z.sub(down.z).sub(front.y.sub(back.y)),
        front.x.sub(back.x).sub(right.z.sub(left.z)),
        right.y.sub(left.y).sub(up.x.sub(down.x)),
      ).mul(0.5 / reach);
      return vec4(omega, length(omega));
    };

    const createCurl = (field) =>
      Fn(() => {
        const cell = cellOf(instanceIndex);
        curl.element(instanceIndex).assign(curlOf(field, cell, 1));
        curlLarge?.element(instanceIndex).assign(curlOf(field, cell, LARGE_VORTICITY_REACH));
      })().compute(count);
    // NOTE Curl of the velocity before and after advection
    const computeCurl = createCurl(velocity);
    const computeCurlAdvected = createCurl(velocityAdvected);

    const mask = config.vorticityMask;
    // NOTE Confinement force of one curl field. The ramp lowers it where the curl is weak.
    // NOTE The force puts back only the swirl that advection lost, so it cannot grow the swirl without limit.
    const confinement = (buffer, advected, cell, reach, intensity) => {
      const gradient = vec3(
        neighbor(buffer, cell, reach, 0, 0).w.sub(neighbor(buffer, cell, -reach, 0, 0).w),
        neighbor(buffer, cell, 0, reach, 0).w.sub(neighbor(buffer, cell, 0, -reach, 0).w),
        neighbor(buffer, cell, 0, 0, reach).w.sub(neighbor(buffer, cell, 0, 0, -reach).w),
      ).mul(0.5 / reach);
      // NOTE Where the gradient is weak relative to the vorticity (symmetry axes), the force fades instead of pointing at random
      const vorticity = buffer.element(instanceIndex);
      const direction = gradient.div(max(length(gradient), vorticity.w.mul(0.1 / reach).add(1e-6)));
      const ramp = mask.ramp > 0 ? pow(vorticity.w.div(vorticity.w.add(1)), mask.ramp) : float(1);
      const lost = max(advected.element(instanceIndex).w.sub(vorticity.w), 0);
      const axis = vorticity.xyz.div(max(vorticity.w, 1e-6));
      return cross(direction, axis).mul(lost.mul(ramp).mul(intensity));
    };

    // NOTE Vorticity confinement puts back the small swirls that advection smooths out.
    // NOTE The mask weight is 0 to 1, so the stability limit of the intensities stays valid.
    const confineVorticity = Fn(() => {
      const cell = cellOf(instanceIndex);
      let force = confinement(curl, curlAdvected, cell, 1, config.vorticity);
      if (curlLarge && curlLargeAdvected) {
        force = force.add(
          confinement(
            curlLarge,
            curlLargeAdvected,
            cell,
            LARGE_VORTICITY_REACH,
            config.largeVorticity,
          ),
        );
      }
      const v = velocityAdvected.element(instanceIndex);
      const masked =
        mask.constant !== 1 || mask.velocity !== 0 || mask.temperature !== 0 || mask.smoke !== 0;
      if (masked) {
        const s = scalars.element(instanceIndex);
        const ambient = environmentAt(float(cell.y));
        // NOTE Speed in m/s, at most 1. Absolute temperature and smoke map their ranges to 0 to 1.
        const speed = min(length(v.xyz).mul(voxelSize), 1);
        const ramp = (value, [low, high]) =>
          clamp(value.sub(low).div(Math.max(high - low, 1e-6)), 0, 1);
        const temperature = ramp(ambient.x.add(s.y).mul(ambient.y), mask.temperatureRange);
        const smoke = ramp(s.x, mask.smokeRange);
        const weight = clamp(
          speed
            .mul(mask.velocity)
            .add(temperature.mul(mask.temperature))
            .add(smoke.mul(mask.smoke))
            .add(mask.constant),
          0,
          1,
        );
        force = force.mul(weight);
      }
      v.assign(vec4(v.xyz.add(force.mul(dt)), 0));
    })().compute(count);

    // NOTE Dissipation values are per second. pow keeps them correct for any timestep.
    const velocityKeep = Math.pow(config.velocityKeep, dt);
    const scalarKeep = vec4(
      Math.pow(config.smokeKeep, dt),
      Math.pow(config.temperatureKeep, dt),
      Math.pow(config.fuelKeep, dt),
      Math.pow(config.flamesKeep, dt),
    );
    // NOTE Subtractive dissipation of smoke, fuel and flames. Only channels with a loss are clamped at 0.
    const subtract = [config.smokeSubtract, 0, config.fuelSubtract, config.flamesSubtract];
    const dissipate = (value) =>
      subtract.some((loss) => loss > 0)
        ? max(
            value.mul(scalarKeep).sub(vec4(...subtract.map((loss) => loss * dt))),
            vec4(...subtract.map((loss) => (loss > 0 ? 0 : -1e30))),
          )
        : value.mul(scalarKeep);

    const backOf = (cell) => vec3(cell).sub(velocity.element(instanceIndex).xyz.mul(dt));
    const forwardOf = (cell) => vec3(cell).add(velocity.element(instanceIndex).xyz.mul(dt));
    // NOTE A back-trace from outside the domain brings in ambient air, so gas can leave through open sides
    const isTraceInside = (position) => {
      const lowest = config.solidGround ? vec3(-0.5, -1e9, -0.5) : vec3(-0.5);
      return position
        .greaterThanEqual(lowest)
        .all()
        .and(position.lessThanEqual(vec3(maxCell).add(0.5)).all());
    };

    const velocityMacCormack = config.velocityAdvection === 'maccormack';

    // NOTE Fraction that stays for one step in the damping layer under the open top. 1 below the layer,
    // NOTE and 1 everywhere with a solid ceiling.
    const spongeKeep = (cell) =>
      config.walls.ceiling
        ? float(1)
        : mix(
            float(1),
            float(Math.exp(-dt / SPONGE_TIME)),
            smoothstep(ny * (1 - SPONGE_DEPTH), ny - 1, float(cell.y)),
          );

    // NOTE Semi-Lagrangian step. With MacCormack it is the forward prediction.
    const advectVelocityForward = Fn(() => {
      const value = grid.sampleVec4(velocity, backOf(cellOf(instanceIndex)));
      if (velocityMacCormack) velocityForward.element(instanceIndex).assign(value);
      else velocityAdvected.element(instanceIndex).assign(value.mul(velocityKeep));
    })().compute(count);

    // NOTE MacCormack: half the error of a backward trace of the prediction corrects it.
    // NOTE The result stays inside the values that the forward trace read, so it cannot overshoot.
    const advectVelocityCorrect = Fn(() => {
      const cell = cellOf(instanceIndex);
      const backward = grid.sampleVec4(velocityForward, forwardOf(cell));
      const corrected = velocityForward
        .element(instanceIndex)
        .add(velocity.element(instanceIndex).sub(backward).mul(0.5));
      const values = grid.cornersVec4(velocity, backOf(cell)).values;
      const low = values.reduce((a, b) => min(a, b));
      const high = values.reduce((a, b) => max(a, b));
      velocityAdvected.element(instanceIndex).assign(clamp(corrected, low, high).mul(velocityKeep));
    })().compute(count);

    const advectScalars = Fn(() => {
      const cell = cellOf(instanceIndex);
      const back = backOf(cell);
      const value = grid
        .sampleVec4(scalars, back)
        .add(environmentShift(clamp(back.y, 0, ny - 1), float(cell.y)));
      const traced = select(isTraceInside(back), value, vec4(0));
      // NOTE advectFuel off: fuel stays where it is
      const moved =
        combustion && !combustion.advectFuel
          ? vec4(traced.x, traced.y, scalars.element(instanceIndex).z, traced.w)
          : traced;
      scalarsAdvected.element(instanceIndex).assign(dissipate(moved));
    })().compute(count);

    // NOTE Detail texture coordinates move with the flow, semi-Lagrangian
    const advectCoordinates = Fn(() => {
      const back = backOf(cellOf(instanceIndex));
      coordTempA.element(instanceIndex).assign(grid.sampleVec4(coordA, back));
      coordTempB.element(instanceIndex).assign(grid.sampleVec4(coordB, back));
    })().compute(count);

    // NOTE Divergence of the advected velocity. Also copies the advected scalars back.
    const computeDivergence = Fn(() => {
      const cell = cellOf(instanceIndex);
      // NOTE Collider voxels have no velocity, so no flow goes into them
      const flow = (x, y, z) => {
        const next = cell.add(ivec3(x, y, z));
        return select(
          solid.element(clampedIndex(next)).greaterThan(0.5),
          vec4(0),
          neighbor(velocityAdvected, cell, x, y, z),
        );
      };
      const value = flow(1, 0, 0)
        .x.sub(flow(-1, 0, 0).x)
        .add(flow(0, 1, 0).y.sub(flow(0, -1, 0).y))
        .add(flow(0, 0, 1).z.sub(flow(0, 0, -1).z))
        .mul(0.5);
      // NOTE Combustion: emitAndForce left the released gas in the buffer
      divergence
        .element(instanceIndex)
        .assign(combustion ? value.sub(divergence.element(instanceIndex)) : value);
      // NOTE The damping layer also fades smoke and temperature toward ambient, so they leave and do not pile up
      scalars
        .element(instanceIndex)
        .assign(scalarsAdvected.element(instanceIndex).mul(spongeKeep(cell)));
    })().compute(count);

    // NOTE Copies the advected coordinates back. A set that is reset starts again at the voxel positions.
    // NOTE A kernel of its own: WebGPU allows 8 storage buffers in one compute stage.
    const commitCoordinates = Fn(() => {
      const position = vec4(vec3(cellOf(instanceIndex)), 0);
      coordA
        .element(instanceIndex)
        .assign(select(this.resetA.greaterThan(0.5), position, coordTempA.element(instanceIndex)));
      coordB
        .element(instanceIndex)
        .assign(select(this.resetB.greaterThan(0.5), position, coordTempB.element(instanceIndex)));
    })().compute(count);

    const { pressureAt } = pressureSolver;
    const project = Fn(() => {
      const cell = cellOf(instanceIndex);
      const gradient = vec3(
        pressureAt(pressure, cell, 1, 0, 0).sub(pressureAt(pressure, cell, -1, 0, 0)),
        pressureAt(pressure, cell, 0, 1, 0).sub(pressureAt(pressure, cell, 0, -1, 0)),
        pressureAt(pressure, cell, 0, 0, 1).sub(pressureAt(pressure, cell, 0, 0, -1)),
      ).mul(0.5);
      const vel = velocityAdvected.element(instanceIndex).xyz.sub(gradient).toVar();
      vel.assign(select(solid.element(instanceIndex).greaterThan(0.5), vec3(0), vel));

      // NOTE Solid faces: nothing flows through them, so rising air is replaced by sinking air inside the box.
      // NOTE Open side faces only let gas out: inflow there feeds back through the pressure solve and grows.
      const { walls } = config;
      const face = (closed, at, value, outward) =>
        select(at, closed ? float(0) : outward === 'min' ? min(value, 0) : max(value, 0), value);
      vel.x.assign(face(walls.negativeX, cell.x.equal(0), vel.x, 'min'));
      vel.x.assign(face(walls.positiveX, cell.x.equal(nx - 1), vel.x, 'max'));
      vel.z.assign(face(walls.negativeZ, cell.z.equal(0), vel.z, 'min'));
      vel.z.assign(face(walls.positiveZ, cell.z.equal(nz - 1), vel.z, 'max'));
      vel.y.assign(select(cell.y.equal(0), config.solidGround ? float(0) : min(vel.y, 0), vel.y));
      if (walls.ceiling) {
        vel.y.assign(select(cell.y.equal(ny - 1), float(0), vel.y));
      } else {
        // NOTE Damping layer under the open top: flow there fades, so inflow at the top cannot feed back and grow
        vel.mulAssign(spongeKeep(cell));
      }

      velocity.element(instanceIndex).assign(vec4(vel, 0));
    })().compute(count);

    // NOTE Output value of one simulation voxel. Density: cloud water with an atmosphere, smoke without.
    // NOTE Temperature: Kelvin above ambient over TEMPERATURE_OUTPUT_RANGE.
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

    this.setSlice(config.output.sliceMin, config.output.sliceMax);
    const sliceMin = this.sliceMinCell;
    const sliceMax = this.sliceMaxCell;
    const weightA = this.weightA;

    // NOTE Smooth fade to 0 near the faces of the slicing box. A margin of 0 adds no fade.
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

    this.createPackNodes = (channel) => {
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

      // NOTE Upscaled output. Each output voxel samples the simulation smoothly, then moves the sample by noise
      // NOTE on the advected texture coordinates. In uniform regions the move changes nothing, at edges it makes billows.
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
            .and(outputIndex.lessThan(uint(this.outputCount)));
          const byte = uint(
            clamp(select(inside, value.mul(blendWeight(cell)), float(0)), 0, 1)
              .mul(255)
              .round(),
          );
          packed.assign(packed.bitOr(byte.shiftLeft(uint(i).mul(8))));
        });
        this.packedDensity.element(instanceIndex).assign(packed);
      })().compute(packedCount);
      return detail > 0 ? [computeOccupancy, pack] : [pack];
    };

    // NOTE setCollision changes the collision of a collider without new shaders
    const collision = config.colliders.map((collider) =>
      uniform(collider.collides ? 1 : 0, 'float'),
    );
    this.colliderCollision = collision;
    const computeSolid = Fn(() => {
      const world = worldOf(vec3(cellOf(instanceIndex)));
      const mask = config.colliders
        .flatMap((collider, index) =>
          collider.shapes.map((shape) => shapeMask(shape, world).mul(collision[index])),
        )
        .reduce((a, b) => max(a, b), float(0));
      solid.element(instanceIndex).assign(select(mask.greaterThan(0.5), float(1), float(0)));
    })().compute(count);

    const resetState = Fn(() => {
      const position = vec4(vec3(cellOf(instanceIndex)), 0);
      velocity.element(instanceIndex).assign(vec4(0));
      scalars.element(instanceIndex).assign(vec4(0));
      pressure.element(instanceIndex).assign(0);
      pressureTemp.element(instanceIndex).assign(0);
      coordA.element(instanceIndex).assign(position);
      coordB.element(instanceIndex).assign(position);
    })().compute(count);
    this.solidNodes = [computeSolid, ...pressureSolver.setupNodes];
    this.resetNodes = [...this.solidNodes, resetState];

    // NOTE A Burst collider changes in time: its solid mask is built again before each step
    const movingSolid = config.colliders.some((collider) =>
      collider.shapes.some((shape) => shape.type === 'burst'),
    );
    // NOTE The old curl moves with the flow like the velocity, and dissipates like it
    const advectCurl = Fn(() => {
      const back = backOf(cellOf(instanceIndex));
      const keep = vec4(vec3(velocityKeep), velocityKeep);
      curlAdvected?.element(instanceIndex).assign(grid.sampleVec4(curl, back).mul(keep));
      curlLargeAdvected
        ?.element(instanceIndex)
        .assign(grid.sampleVec4(curlLarge ?? curl, back).mul(keep));
    })().compute(count);

    const anyVorticity = config.vorticity > 0 || config.largeVorticity > 0;
    this.stepNodes = [
      ...(movingSolid ? [computeSolid, ...pressureSolver.setupNodes] : []),
      emitAndForce,
      ...(anyVorticity ? [computeCurl] : []),
      advectVelocityForward,
      ...(velocityMacCormack ? [advectVelocityCorrect] : []),
      // NOTE Confinement after advection: it compares the moved old curl with the new curl
      ...(anyVorticity ? [advectCurl, computeCurlAdvected, confineVorticity] : []),
      advectScalars,
      ...(detail > 0 ? [advectCoordinates, commitCoordinates] : []),
      computeDivergence,
      ...pressureSolver.nodes,
      project,
    ];
  }

  // NOTE Fractions of the domain. The cut snaps to output voxel layers, so a cut face is flat.
  setSlice(min, max) {
    const size = new Vector3(...this.outputDimensions);
    this.sliceMinCell.value.copy(min).multiply(size).round();
    this.sliceMaxCell.value.copy(max).multiply(size).round();
  }

  // NOTE Number of finished frames. Frame 0 is the empty start state.
  get frame() {
    return this.stepCount;
  }

  // NOTE Simulated seconds
  get elapsed() {
    return this.stepCount / this.config.timestep;
  }

  // NOTE Burst timing: emit for burstDuration, then wait burstInterval. Interval 0 is continuous.
  updateEmitterActivity(time) {
    this.emitterActivity.forEach(({ emitter, value }) => {
      const { burstDuration, burstInterval, activity } = emitter;
      const period = burstDuration + burstInterval;
      const active = burstInterval <= 0 || time % period < burstDuration;
      value.value = active ? activity : 0;
    });
  }

  // NOTE Set A resets at the start of each period, set B half a period later. Each set has weight 0 when it resets.
  updateDetailPhase() {
    const n = this.substepCount;
    const period = DETAIL_PERIOD;
    this.resetA.value = n % period === 0 ? 1 : 0;
    this.resetB.value = (n + Math.floor(period / 2)) % period === 0 ? 1 : 0;
    const phase = ((n + 1) % period) / period;
    this.weightA.value = 1 - Math.abs(2 * phase - 1);
  }

  // NOTE Call after the collider shapes move
  updateColliders() {
    this.needsSolid = true;
  }

  // NOTE Turns the collision of a collider on or off. The simulation goes on.
  setCollision(index, collides) {
    this.colliderCollision[index].value = collides ? 1 : 0;
    this.config.colliders[index].collides = collides;
    this.needsSolid = true;
  }

  // NOTE One frame: stepsPerFrame solver steps
  step(renderer) {
    if (this.needsReset) this.reset(renderer);
    if (this.needsSolid) {
      renderer.compute(this.solidNodes);
      this.needsSolid = false;
    }
    const { stepsPerFrame, timestep } = this.config;
    for (let i = 0; i < stepsPerFrame; i++) {
      const time = this.elapsed + i / (timestep * stepsPerFrame);
      this.updateEmitterActivity(time);
      this.time.value = time;
      this.updateDetailPhase();
      renderer.compute(this.stepNodes);
      this.substepCount++;
    }
    this.stepCount++;
  }

  reset(renderer) {
    renderer.compute(this.resetNodes);
    this.stepCount = 0;
    this.substepCount = 0;
    this.needsReset = false;
    this.needsSolid = false;
  }

  // NOTE 8-bit output grid of each voxel, x fastest. Same layout as FrameVolume raw data.
  readDensity(renderer) {
    return this.readChannel(renderer, 'density');
  }

  // NOTE All channels use packedDensity, so read one channel at a time
  async readChannel(renderer, channel) {
    let nodes = this.packNodes.get(channel);
    if (!nodes) {
      nodes = this.createPackNodes(channel);
      this.packNodes.set(channel, nodes);
    }
    renderer.compute(nodes);
    const buffer = await renderer.getArrayBufferAsync(this.packedDensity.value);
    return new Uint8Array(buffer, 0, this.outputCount);
  }

  dispose() {
    [...this.stepNodes, ...[...this.packNodes.values()].flat(), ...this.resetNodes].forEach(
      (node) => node.dispose(),
    );
    this.buffers.forEach((buffer) => buffer.value.dispose());
  }
}
