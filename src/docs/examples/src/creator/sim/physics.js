import { Vector3, Vector4 } from 'three';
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

const SPONGE_DEPTH = 0.2;
const SPONGE_TIME = 60;
const LARGE_VORTICITY_REACH = 4;

export const createPhysics = (tsl, config) => {
  const {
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
    uniform,
    uniformArray,
    vec3,
    vec4,
  } = tsl;
  const [nx, ny, nz] = config.voxelCount;
  const grid = createGrid(tsl, nx, ny, nz);
  const count = grid.count;
  const time = uniform(0);

  const saturationMixingRatio = (temperature, pressure) => {
    const celsius = temperature.sub(273.15);
    const vaporPressure = exp(celsius.mul(17.67).div(celsius.add(243.5))).mul(611.2);
    return vaporPressure.mul(EPSILON).div(max(pressure.sub(vaporPressure), 1));
  };

  const voxelSize = config.voxelSize;
  const dt = 1 / (config.timestep * config.stepsPerFrame);
  const { atmosphere } = config;
  const velocity = instancedArray(count, 'vec4');
  const velocityForward = instancedArray(count, 'vec4');
  const velocityAdvected = instancedArray(count, 'vec4');
  const scalars = instancedArray(count, 'vec4');
  const scalarsAdvected = instancedArray(count, 'vec4');
  const curl = instancedArray(count, 'vec4');
  const curlLarge = config.largeVorticity > 0 ? instancedArray(count, 'vec4') : null;
  const anyVorticityBuffers = config.vorticity > 0 || config.largeVorticity > 0;
  const curlAdvected = anyVorticityBuffers ? instancedArray(count, 'vec4') : null;
  const curlLargeAdvected = curlLarge ? instancedArray(count, 'vec4') : null;
  const divergence = instancedArray(count, 'float');
  const pressure = instancedArray(count, 'float');
  const pressureTemp = instancedArray(count, 'float');
  const solid = instancedArray(count, 'float');

  const pressureSolver = createPressureSolver(
    tsl,
    grid,
    pressure,
    pressureTemp,
    divergence,
    solid,
    {
      isClosedFace: (x, y, z) =>
        (x < 0 && config.walls.negativeX) ||
        (x > 0 && config.walls.positiveX) ||
        (z < 0 && config.walls.negativeZ) ||
        (z > 0 && config.walls.positiveZ) ||
        (y < 0 && config.solidGround) ||
        (y > 0 && config.walls.ceiling),
      multigridCycles: config.multigridCycles,
      solveIterations: config.solveIterations,
    },
  );

  const environment = atmosphere
    ? instancedArray(environmentTable(atmosphere, ny, config.domainMin.y, voxelSize), 'vec4')
    : null;

  const emitterActivity = config.emitters.map((emitter) => ({
    emitter,
    value: uniform(emitter.activity),
  }));

  const { cellOf, clampedIndex, maxCell } = grid;
  const neighbor = (buffer, cell, x, y, z) =>
    buffer.element(clampedIndex(cell.add(ivec3(x, y, z))));

  const domainMin = vec3(config.domainMin.x, config.domainMin.y, config.domainMin.z);
  const worldOf = (position) => position.add(0.5).mul(voxelSize).add(domainMin);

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
  const environmentShift = (fromY, toY) => {
    if (!environment) return vec4(0);
    const from = environmentAt(fromY);
    const to = environmentAt(toY);
    return vec4(0, from.x.sub(to.x), from.w.sub(to.w), 0);
  };

  const shapeDistance = (shape, local) => {
    switch (shape.type) {
      case 'cylinder':
        return max(length(local.xz).sub(shape.radius), local.y.abs().sub(shape.height / 2));
      case 'sphere':
        return length(local).sub(shape.radius);
      case 'box': {
        const q = local.abs().sub(vec3(shape.size.x, shape.size.y, shape.size.z).mul(0.5));
        return length(max(q, vec3(0))).add(min(max(q.x, max(q.y, q.z)), 0));
      }
      case 'ellipsoid': {
        const radius = vec3(shape.radius.x, shape.radius.y, shape.radius.z);
        const k0 = length(local.div(radius));
        const k1 = length(local.div(radius.mul(radius)));
        return k0.mul(k0.sub(1)).div(max(k1, 1e-9));
      }
      case 'burst': {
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
        const phase = period > 0 ? mod(time, period) : time;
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
            const progress = phase.sub(sphere.w).div(size.z);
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

  const noiseForce = (force, world) => {
    const seed = vec3(force.seed * 17.31, force.seed * -9.13, force.seed * 5.71);
    const local = uniform(force.inverseRotation).mul(world.sub(uniform(force.position)));
    const position = local
      .div(force.scale)
      .add(seed)
      .add(vec3(time.mul(force.animationSpeed)));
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

  const pointForce = (force, world) => {
    const offset = world.sub(uniform(force.position));
    const distance = length(offset);
    const outward = offset.div(max(distance, 1e-5));
    const { falloff } = force;
    let weight = float(1);
    if (falloff) {
      const width = Math.max(falloff.distance - falloff.innerBound, 1e-5);
      const t = clamp(distance.sub(falloff.innerBound).div(width), 0, 1);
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
    const fuel = vapor;
    const flames = cloud;
    const acceleration = vec3(0).toVar();

    emitterActivity.forEach(({ emitter, value: activity }) => {
      const union = emitter.shapes
        .map((shape) => shapeMask(shape, world))
        .reduce((a, b) => max(a, b));
      const mask = union.mul(activity).toVar();

      const smokeMax = float(emitter.smoke.max);
      smoke.assign(emit(emitter.smoke.mode, smoke, mask, float(emitter.smoke.rate), smokeMax));
      if (emitter.fuel.mode !== 'none') {
        fuel.assign(emit(emitter.fuel.mode, fuel, mask, float(emitter.fuel.rate), float(1)));
      }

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
      const burned = burnable.mul(ignition).div(config.stepsPerFrame).toVar();
      fuel.assign(max(fuel.sub(burned.mul(combustion.fuelLoss)), 0));
      theta.addAssign(burned.mul(combustion.temperatureGain));
      flames.addAssign(burned.mul(combustion.flamesGain));
      smoke.addAssign(burned.mul(combustion.smokeGain));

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
      const isFluid = solid.element(instanceIndex).lessThan(0.5);
      divergence
        .element(instanceIndex)
        .assign(select(isFluid, burned.mul(combustion.gasRelease / dt), float(0)));
    }

    if (atmosphere) {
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
      acceleration.y.addAssign(theta.mul(config.buoyancy).sub(smoke.mul(config.smokeWeight)));
    }

    vel.addAssign(acceleration.div(voxelSize).mul(dt));
    const isFluid = solid.element(instanceIndex).lessThan(0.5);
    velocity.element(instanceIndex).assign(select(isFluid, vec4(vel, 0), vec4(0)));
    scalars
      .element(instanceIndex)
      .assign(select(isFluid, vec4(smoke, theta, vapor, cloud), vec4(0)));
  })().compute(count);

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
  const computeCurl = createCurl(velocity);
  const computeCurlAdvected = createCurl(velocityAdvected);

  const mask = config.vorticityMask;
  const confinement = (buffer, advected, cell, reach, intensity) => {
    const gradient = vec3(
      neighbor(buffer, cell, reach, 0, 0).w.sub(neighbor(buffer, cell, -reach, 0, 0).w),
      neighbor(buffer, cell, 0, reach, 0).w.sub(neighbor(buffer, cell, 0, -reach, 0).w),
      neighbor(buffer, cell, 0, 0, reach).w.sub(neighbor(buffer, cell, 0, 0, -reach).w),
    ).mul(0.5 / reach);
    const vorticity = buffer.element(instanceIndex);
    const direction = gradient.div(max(length(gradient), vorticity.w.mul(0.1 / reach).add(1e-6)));
    const ramp = mask.ramp > 0 ? pow(vorticity.w.div(vorticity.w.add(1)), mask.ramp) : float(1);
    const lost = max(advected.element(instanceIndex).w.sub(vorticity.w), 0);
    const axis = vorticity.xyz.div(max(vorticity.w, 1e-6));
    return cross(direction, axis).mul(lost.mul(ramp).mul(intensity));
  };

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

  const velocityKeep = Math.pow(config.velocityKeep, dt);
  const scalarKeep = vec4(
    Math.pow(config.smokeKeep, dt),
    Math.pow(config.temperatureKeep, dt),
    Math.pow(config.fuelKeep, dt),
    Math.pow(config.flamesKeep, dt),
  );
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
  const isTraceInside = (position) => {
    const lowest = config.solidGround ? vec3(-0.5, -1e9, -0.5) : vec3(-0.5);
    return position
      .greaterThanEqual(lowest)
      .all()
      .and(position.lessThanEqual(vec3(maxCell).add(0.5)).all());
  };

  const sampleInside = (buffer, position) =>
    select(isTraceInside(position), grid.sampleVec4(buffer, position), vec4(0));

  const velocityMacCormack = config.velocityAdvection === 'maccormack';

  const spongeKeep = (cell) =>
    config.walls.ceiling
      ? float(1)
      : mix(
          float(1),
          float(Math.exp(-dt / SPONGE_TIME)),
          smoothstep(ny * (1 - SPONGE_DEPTH), ny - 1, float(cell.y)),
        );

  const advectVelocityForward = Fn(() => {
    const value = sampleInside(velocity, backOf(cellOf(instanceIndex)));
    if (velocityMacCormack) velocityForward.element(instanceIndex).assign(value);
    else velocityAdvected.element(instanceIndex).assign(value.mul(velocityKeep));
  })().compute(count);

  const advectVelocityCorrect = Fn(() => {
    const cell = cellOf(instanceIndex);
    const backward = sampleInside(velocityForward, forwardOf(cell));
    const corrected = velocityForward
      .element(instanceIndex)
      .add(velocity.element(instanceIndex).sub(backward).mul(0.5));
    const back = backOf(cell);
    const values = grid.cornersVec4(velocity, back).values;
    const low = values.reduce((a, b) => min(a, b));
    const high = values.reduce((a, b) => max(a, b));
    const limited = select(isTraceInside(back), clamp(corrected, low, high), vec4(0));
    velocityAdvected.element(instanceIndex).assign(limited.mul(velocityKeep));
  })().compute(count);

  const shiftTo = (position, cell) => environmentShift(clamp(position.y, 0, ny - 1), float(cell.y));
  const keepFuel = (value) =>
    combustion && !combustion.advectFuel
      ? vec4(value.x, value.y, scalars.element(instanceIndex).z, value.w)
      : value;

  const advectScalars = Fn(() => {
    const cell = cellOf(instanceIndex);
    const back = backOf(cell);
    const value = grid.sampleVec4(scalars, back).add(shiftTo(back, cell));
    const traced = select(isTraceInside(back), value, vec4(0));
    scalarsAdvected.element(instanceIndex).assign(dissipate(keepFuel(traced)));
  })().compute(count);

  const computeDivergence = Fn(() => {
    const cell = cellOf(instanceIndex);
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
    divergence
      .element(instanceIndex)
      .assign(combustion ? value.sub(divergence.element(instanceIndex)) : value);
    scalars
      .element(instanceIndex)
      .assign(scalarsAdvected.element(instanceIndex).mul(spongeKeep(cell)));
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

    const { walls } = config;
    const close = (component, closed, at) => {
      if (closed) component.assign(select(at, float(0), component));
    };
    close(vel.x, walls.negativeX, cell.x.equal(0));
    close(vel.x, walls.positiveX, cell.x.equal(nx - 1));
    close(vel.z, walls.negativeZ, cell.z.equal(0));
    close(vel.z, walls.positiveZ, cell.z.equal(nz - 1));
    close(vel.y, config.solidGround, cell.y.equal(0));
    close(vel.y, walls.ceiling, cell.y.equal(ny - 1));
    if (!walls.ceiling) {
      vel.mulAssign(spongeKeep(cell));
    }

    velocity.element(instanceIndex).assign(vec4(vel, 0));
  })().compute(count);

  const collision = config.colliders.map((collider) =>
    uniform(collider.collides ? 1 : 0, 'float'),
  );
  const computeSolid = Fn(() => {
    const world = worldOf(vec3(cellOf(instanceIndex)));
    const mask = config.colliders
      .flatMap((collider, index) =>
        collider.shapes.map((shape) => shapeMask(shape, world).mul(collision[index])),
      )
      .reduce((a, b) => max(a, b), float(0));
    solid.element(instanceIndex).assign(select(mask.greaterThan(0.5), float(1), float(0)));
  })().compute(count);

  const movingSolid = config.colliders.some((collider) =>
    collider.shapes.some((shape) => shape.type === 'burst'),
  );
  const advectCurl = Fn(() => {
    const back = backOf(cellOf(instanceIndex));
    const keep = vec4(vec3(velocityKeep), velocityKeep);
    curlAdvected?.element(instanceIndex).assign(sampleInside(curl, back).mul(keep));
    curlLargeAdvected
      ?.element(instanceIndex)
      .assign(sampleInside(curlLarge ?? curl, back).mul(keep));
  })().compute(count);

  const resetState = Fn(() => {
    velocity.element(instanceIndex).assign(vec4(0));
    scalars.element(instanceIndex).assign(vec4(0));
    pressure.element(instanceIndex).assign(0);
    pressureTemp.element(instanceIndex).assign(0);
  })().compute(count);

  const anyVorticity = config.vorticity > 0 || config.largeVorticity > 0;

  const updateEmitterActivity = (seconds) => {
    emitterActivity.forEach(({ emitter, value }) => {
      const { burstDuration, burstInterval, activity } = emitter;
      const period = burstDuration + burstInterval;
      const active = burstInterval <= 0 || seconds % period < burstDuration;
      value.value = active ? activity : 0;
    });
  };

  return {
    grid,
    count,
    dt,
    buffers: {
      velocity,
      velocityForward,
      velocityAdvected,
      scalars,
      scalarsAdvected,
      curl,
      curlLarge,
      curlAdvected,
      curlLargeAdvected,
      divergence,
      pressure,
      pressureTemp,
      solid,
      environment,
      levels: pressureSolver.buffers,
    },
    backOf,
    substepTimes: (frame) =>
      Array.from(
        { length: config.stepsPerFrame },
        (_, i) => (frame + i / config.stepsPerFrame) / config.timestep,
      ),
    setTime: (seconds) => {
      updateEmitterActivity(seconds);
      time.value = seconds;
    },
    setCollision: (index, collides) => {
      collision[index].value = collides ? 1 : 0;
    },
    kernels: {
      solid: [computeSolid, ...pressureSolver.setupNodes],
      reset: [computeSolid, ...pressureSolver.setupNodes, resetState],
      advect: [
        ...(movingSolid ? [computeSolid, ...pressureSolver.setupNodes] : []),
        emitAndForce,
        ...(anyVorticity ? [computeCurl] : []),
        advectVelocityForward,
        ...(velocityMacCormack ? [advectVelocityCorrect] : []),
        ...(anyVorticity ? [advectCurl, computeCurlAdvected, confineVorticity] : []),
        advectScalars,
      ],
      project: [computeDivergence, ...pressureSolver.nodes, project],
    },
  };
};
