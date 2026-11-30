import { Euler, MathUtils, Matrix3, Matrix4, Quaternion, Vector3 } from 'three';
import { createAtmosphere, GRAVITY } from './atmosphere';

// NOTE JSON form of an EmberGen node graph. Node types are EmberGen node names, params are flat camelCase
// NOTE EmberGen parameter names, enum values are camelCase.

// NOTE [INFERRED] Ambient temperature without an atmosphere. EmberGen docs do not state it.
export const AMBIENT_TEMPERATURE = 300;
// NOTE Vorticity confinement is explicit. A larger gain for each step grows without limit.
const MAX_VORTICITY_STEP = 0.5;
// NOTE Largest voxel count of the simulation on each axis
export const MAX_VOXEL_COUNT = 100;

// NOTE Props of each node: implemented, and documented by EmberGen but not implemented yet.
// NOTE Anything else is unknown. Both other cases are errors, so a composition never silently loses a setting.
const transformProps = [
  'importControl',
  'positionInherit',
  'rotationInherit',
  'scaleInherit',
  'positionOffset',
  'rotationOffset',
];
// NOTE Simulation props that need simulationMode "combustion"
const combustionProps = [
  'generatedSmoke',
  'flameIntensity',
  'expansion',
  'advancedParameters',
  'advectFuel',
  'oxygenInFuel',
  'oxygenInFlames',
  'combustionIgnitionTemp',
  'combustionTempGain',
  'combustionFlamesGain',
  'combustionFuelLoss',
  'combustionGasRelease',
  'extinctionFlamesLoss',
  'extinctionSmokeTemp',
  'extinctionSmokeGain',
  'progressiveIgnition',
  'progressiveExtinction',
];
const combustionOnlyProps = [
  ...combustionProps,
  'flamesDissipation',
  'fuelDissipation',
  'flamesDissipationSubtractive',
  'fuelDissipationSubtractive',
  'fuelWeight',
];
const nodeProps = {
  'Shape: Primitive': {
    supported: ['type', 'radius', 'height', 'size', 'position', 'rotation'],
    unsupported: [
      'shapeActivity',
      'fillMotionGaps',
      'bevel',
      'length',
      'minorRadius',
      'majorRadius',
      'capOne',
      'capTwo',
      'thickness',
      'radiusOne',
      'radiusTwo',
      'revolutions',
      'pinching',
      ...transformProps,
    ],
  },
  'Shape: Burst': {
    supported: [
      'amountOfShapes',
      'randomSeed',
      'emissionType',
      'trigger',
      'burstDuration',
      'burstInterval',
      'rangeOfShapesDuration',
      'position',
      'rotation',
      'distributionShape',
      'extendOnXAxis',
      'extendOnYAxis',
      'extendOnZAxis',
      'triggerOrder',
      'initialRadius',
      'sizeDistribution',
      'rangeOfExpansion',
      'shapeType',
    ],
    unsupported: [
      'shapeActivity',
      'thicknessIsRelative',
      'relativeThickness',
      'absoluteThickness',
      'shapeRotation',
      'rotationRandomness',
      'widthIsRelative',
      'relativeWidth',
      'absoluteWidth',
      'velocityInjection',
      ...transformProps,
    ],
  },
  'Emitter: Volume': {
    supported: [
      'emitterActivity',
      'durationOfBurst',
      'timeBetweenBursts',
      'smokeEmissionMethod',
      'smokeRate',
      'smokeMaxValue',
      'fuelEmissionMethod',
      'fuelRate',
      'temperatureEmissionMethod',
      'temperature',
      'vaporEmissionMethod',
      'vapor',
      'position',
      'rotation',
    ],
    unsupported: [
      'emissionGradient',
      'smokeColor',
      'additionalPressureRate',
      'pressureRandomIntensity',
      'pressureRandomScale',
      'pressureRandomSeed',
      'pressureRandomSpeed',
      'velocityTransfer',
      'emitterColor',
      'emitLight',
      'emissiveLightColor',
      'emissiveIntensity',
    ],
  },
  'Force: Line': {
    supported: [
      'forceActivity',
      'pushStrength',
      'twistStrength',
      'repelStrength',
      'falloff',
      'falloffDistance',
      'position',
      'rotation',
    ],
    unsupported: [
      'tetherMaskShapes',
      'showForceMask',
      'mode',
      'additionalPressureRate',
      'useSegment',
      'segmentLength',
      'inverseFalloff',
      'falloffPercent',
      'falloffInnerBound',
      'falloffExponent',
      'chaosScale',
      'chaosAnimationSpeed',
      'chaosIntensity',
      'chaosSeed',
      'constantMask',
      'velocityMask',
      'temperatureMask',
      'smokeMask',
      ...transformProps,
    ],
  },
  'Force: Noise': {
    supported: [
      'forceActivity',
      'scale',
      'seed',
      'octaves',
      'lacunarity',
      'gain',
      'amplitude',
      'bias',
      'animationSpeed',
      'curlNoise',
      'position',
      'rotation',
    ],
    unsupported: ['tetherMaskShapes', 'showForceMask', 'mode', ...transformProps],
  },
  'Force: Point': {
    supported: [
      'forceActivity',
      'repelStrength',
      'falloff',
      'inverseFalloff',
      'falloffPercent',
      'falloffDistance',
      'falloffInnerBound',
      'falloffExponent',
      'position',
    ],
    unsupported: [
      'tetherMaskShapes',
      'showForceMask',
      'mode',
      'additionalPressureRate',
      'chaosScale',
      'chaosAnimationSpeed',
      'chaosIntensity',
      'chaosSeed',
      'constantMask',
      'velocityMask',
      'temperatureMask',
      'smokeMask',
      ...transformProps,
    ],
  },
  Collider: {
    supported: ['position', 'rotation', 'ignoreCollisions', 'showCollider'],
    unsupported: [
      'colliderActivity',
      'mode',
      'velocityTransfer',
      'shadowCaster',
      'colliderColor',
      'emitLight',
      'emissiveLightColor',
      'emissiveIntensity',
      ...transformProps,
    ],
  },
  Simulation: {
    supported: [
      'voxelCount',
      'voxelSize',
      'upscaling',
      'upscalingDetail',
      'zeroPosition',
      'boundsPosition',
      'velocityAdvectionMethod',
      'voxelAdvectionMethod',
      'simulationMode',
      'loopingMode',
      'blendingMode',
      'blendingCurve',
      'blendingFrames',
      'freezeSimulation',
      'timestep',
      'stepsPerFrame',
      'multigridCycles',
      'solveIterations',
      'temperatureDissipation',
      'velocityDissipation',
      'smokeDissipation',
      'flamesDissipation',
      'fuelDissipation',
      'smokeDissipationSubtractive',
      'flamesDissipationSubtractive',
      'fuelDissipationSubtractive',
      ...combustionProps,
      'fuelWeight',
      'vorticityIntensity',
      'largeVorticityIntensity',
      'velocityMask',
      'temperatureMask',
      'smokeMask',
      'constantMask',
      'temperatureRange',
      'smokeRange',
      'vorticityRamp',
      'buoyancy',
      'smokeWeight',
      'gravityMultiplier',
      'solidGround',
      'solidCeiling',
      'solidWallNegativeX',
      'solidWallPositiveX',
      'solidWallNegativeY',
      'solidWallPositiveY',
      'atmosphere',
    ],
    unsupported: [
      'fastUpscaler',
      'importControl',
      'positionInherit',
      'rotationInherit',
      'scaleInherit',
      'positionOffset',
      'preventVelocityOvershoots',
      'preventVoxelOvershoots',
      'advectionAccuracy',
      'advectionOffset',
      'repeatFrame',
      'hourglassFilterStrength',
      'reuseProjectionSolution',
      'preventVelocityLeakage',
      'colliderRemovalAmplifier',
      'controlMode',
      'projectionQuality',
      'projectionIterations',
      'sorIterations',
      'correctionIterations',
      'smoothWeight',
      'solveWeight',
      'sorWeight',
      'smokeDiffusionSpeed',
      'temperatureDiffusionSpeed',
      'fuelDiffusionSpeed',
      'flamesDiffusionSpeed',
      'velocityDiffusionSpeed',
      'colorDiffusionSpeed',
      'forceTightness',
      'windDirection',
      'windDirRandomization',
      'windSpeed',
      'windChaos',
      'shreddingIntensity',
      'shreddingTempThreshold',
      'shreddingThresholdWidth',
      'maskShape',
      'maskIntensity',
      'maskDistance',
    ],
  },
  'Volume Processing': {
    supported: ['slicingMask', 'voxelBlendMargins'],
    unsupported: [
      'volumePostProcess',
      'motionBlurIntensity',
      'smokeStyle',
      'temperatureStyle',
      'fuelStyle',
      'flamesStyle',
      'sharpenSmoke',
      'sharpenTemperature',
      'sharpenFlames',
      'sharpenFuel',
      'sharpenColors',
      'smokeDilate',
      'temperatureDilate',
      'flamesDilate',
      'fuelDilate',
      'coloredSmokeDilate',
      'dilateSoftness',
      'active',
      'source',
      'noiseSeed',
      'noiseScale',
      'noiseAnimationSpeed',
      'noiseOctaves',
      'noiseFbmLacunarity',
      'noiseFbmGain',
      'noisePosition',
      'perOctaveCurve',
      'constantAmplitude',
      'target',
      'operator',
      'sourceRange',
      'targetRange',
      'interpolationMode',
      'remappingCurve',
      'maskingSource',
      'offset',
      'width',
      'maskRamp',
    ],
  },
};

const checkNode = (node) => {
  const props = nodeProps[node.type];
  if (!props) throw new Error(`Graph: node "${node.id}" has an unknown type "${node.type}"`);
  Object.keys(node.params ?? {}).forEach((key) => {
    if (props.supported.includes(key)) return;
    if (props.unsupported.includes(key)) {
      throw new Error(`${node.type} "${node.id}": prop "${key}" is not supported yet`);
    }
    throw new Error(`${node.type} "${node.id}": unknown prop "${key}"`);
  });
};

// NOTE Enum values must be one of the documented options
const oneOf = (node, key, value, options, fallback) => {
  if (value === undefined) return fallback;
  if (options.includes(value)) return value;
  throw new Error(
    `${node.type} "${node.id}": ${key} must be one of ${options.map((option) => `"${option}"`).join(', ')}`,
  );
};

// NOTE [min, max] props. min must not be above max.
const rangeOf = (node, key, value, fallback) => {
  if (value === undefined) return fallback;
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    !value.every((n) => typeof n === 'number') ||
    value[0] > value[1]
  ) {
    throw new Error(`${node.type} "${node.id}": ${key} must be [min, max]`);
  }
  return [value[0], value[1]];
};

const emissionMethods = ['noEmission', 'add', 'replace', 'addClamped'];
const emissionModes = {
  noEmission: 'none',
  add: 'add',
  addClamped: 'addClamped',
  replace: 'replace',
};

const percent = (value, fallback) => (value ?? fallback) / 100;
const activityOf = (value) => (value === false ? 0 : 1);

const toQuaternion = (rotation) =>
  new Quaternion().setFromEuler(
    new Euler(...rotation.map((degrees) => MathUtils.degToRad(degrees)), 'XYZ'),
  );

// NOTE position and rotation are [x, y, z] numbers. No value: [0, 0, 0].
const vectorOf = (node, key) => {
  const value = node.params[key] ?? [0, 0, 0];
  if (!Array.isArray(value) || value.length !== 3 || !value.every((n) => typeof n === 'number')) {
    throw new Error(`${node.type} "${node.id}": ${key} must be [x, y, z]`);
  }
  return value;
};

// NOTE Node space to the space of its parent: position in meters, rotation in degrees
const nodeMatrix = (node) =>
  new Matrix4().compose(
    new Vector3(...vectorOf(node, 'position')),
    toQuaternion(vectorOf(node, 'rotation')),
    new Vector3(1, 1, 1),
  );

// NOTE World position and rotation of a node. The parent is the emitter or collider root of the node, or the world.
const placementOf = (node, parent) => {
  const position = new Vector3();
  const quaternion = new Quaternion();
  parent.clone().multiply(nodeMatrix(node)).decompose(position, quaternion, new Vector3());
  return { position, quaternion };
};

// NOTE World to node space, for the solver
const inverseRotationOf = (quaternion) =>
  new Matrix3().setFromMatrix4(
    new Matrix4().makeRotationFromQuaternion(quaternion.clone().invert()),
  );

const shapePlacementOf = (node, parent) => {
  const { position, quaternion } = placementOf(node, parent);
  return { position, inverseRotation: inverseRotationOf(quaternion) };
};

const resolveShape = (node, parent) => {
  const { params } = node;
  const documentedTypes = [
    'roundedBox',
    'capsule',
    'torus',
    'roundedCylinder',
    'tube',
    'cone',
    'roundedCone',
    'hemisphere',
    'spiral',
  ];
  if (documentedTypes.includes(params.type)) {
    throw new Error(`Shape: Primitive "${node.id}": type "${params.type}" is not supported yet`);
  }
  const type = oneOf(
    node,
    'type',
    params.type,
    ['sphere', 'cylinder', 'ellipsoid', 'box'],
    'sphere',
  );
  const placement = shapePlacementOf(node, parent);
  if (type === 'box') {
    const size = params.size;
    if (!Array.isArray(size) || size.length !== 3)
      throw new Error(`Shape: Primitive "${node.id}": box size must be [x, y, z]`);
    return { ...placement, type, size: new Vector3(...size) };
  }
  const radius = params.radius;
  if (type === 'ellipsoid') {
    if (!Array.isArray(radius))
      throw new Error(`Shape: Primitive "${node.id}": ellipsoid radius must be [x, y, z]`);
    return { ...placement, type, radius: new Vector3(...radius) };
  }
  if (typeof radius !== 'number')
    throw new Error(`Shape: Primitive "${node.id}": radius must be a number`);
  if (type === 'cylinder') {
    if (typeof params.height !== 'number')
      throw new Error(`Shape: Primitive "${node.id}": cylinder needs a height`);
    return { ...placement, type, radius, height: params.height };
  }
  return { ...placement, type, radius };
};

// NOTE Largest amountOfShapes. The solver tests each voxel against each sphere.
const BURST_MAX_SHAPES = 256;
const burstOrders = [
  'evenlyDistributed',
  'random',
  'centerToOutside',
  'outsideToCenter',
  'xAxisUpward',
  'yAxisUpward',
  'zAxisUpward',
  'xAxisDownward',
  'yAxisDownward',
  'zAxisDownward',
];
// NOTE EmberGen is Z-up: its Y axis is world z, its Z axis is world y
const emberAxis = { x: 'x', y: 'z', z: 'y' };
// NOTE Golden ratio and plastic number fractions, for low-discrepancy sequences
const GOLDEN = 0.6180339887;
const PLASTIC = 0.7548776662;

// NOTE Seeded random numbers from 0 to 1 (mulberry32)
const randomOf = (seed) => {
  let state = Math.round(seed) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const resolveBurst = (node, parent) => {
  const { params } = node;
  if (['cylinder', 'ring', 'hollowSphere', 'spike'].includes(params.shapeType)) {
    throw new Error(
      `Shape: Burst "${node.id}": shapeType "${params.shapeType}" is not supported yet`,
    );
  }
  oneOf(node, 'shapeType', params.shapeType, ['sphere'], 'sphere');
  const count = Math.round(params.amountOfShapes ?? 16);
  if (!(count >= 1 && count <= BURST_MAX_SHAPES)) {
    throw new Error(`Shape: Burst "${node.id}": amountOfShapes must be 1 to ${BURST_MAX_SHAPES}`);
  }
  const burstDuration = params.burstDuration ?? 1;
  if (!(burstDuration > 0)) {
    throw new Error(`Shape: Burst "${node.id}": burstDuration must be above 0`);
  }
  const emissionType = oneOf(
    node,
    'emissionType',
    params.emissionType,
    ['singleBurst', 'repeatedBursts'],
    'repeatedBursts',
  );
  const distribution = oneOf(
    node,
    'distributionShape',
    params.distributionShape,
    [
      'boxRandom',
      'boxEvenlyDistributedOnX',
      'boxEvenlyDistributedOnY',
      'boxEvenlyDistributedOnZ',
      'ellipsoidRandom',
      'ellipsoidEvenlyDistributed',
    ],
    'ellipsoidRandom',
  );
  const triggerOrder = oneOf(
    node,
    'triggerOrder',
    params.triggerOrder,
    [...burstOrders, 'simultaneous'],
    'random',
  );
  const sizeDistribution = oneOf(
    node,
    'sizeDistribution',
    params.sizeDistribution,
    burstOrders,
    'random',
  );
  const durations = rangeOf(
    node,
    'rangeOfShapesDuration',
    params.rangeOfShapesDuration,
    [0.2, 0.5],
  );
  const radii = rangeOf(node, 'initialRadius', params.initialRadius, [0.1, 0.3]);
  const expansions = rangeOf(node, 'rangeOfExpansion', params.rangeOfExpansion, [1, 3]);
  const half = new Vector3(
    params.extendOnXAxis ?? 1,
    params.extendOnZAxis ?? 1,
    params.extendOnYAxis ?? 1,
  ).multiplyScalar(0.5);
  const random = randomOf(params.randomSeed ?? 0);

  // NOTE Positions in the unit box or unit ball
  const units = Array.from({ length: count }, (_, index) => {
    if (distribution === 'ellipsoidEvenlyDistributed') {
      // NOTE Fibonacci directions, plastic number radii, uniform in volume
      const y = 1 - (2 * (index + 0.5)) / count;
      const angle = 2 * Math.PI * GOLDEN * index;
      const ring = Math.sqrt(1 - y * y);
      const radius = Math.cbrt((0.5 + index * PLASTIC) % 1);
      return new Vector3(Math.cos(angle) * ring, y, Math.sin(angle) * ring).multiplyScalar(radius);
    }
    if (distribution === 'ellipsoidRandom') {
      const unit = new Vector3();
      do unit.set(random(), random(), random()).multiplyScalar(2).subScalar(1);
      while (unit.lengthSq() > 1);
      return unit;
    }
    const unit = new Vector3(random(), random(), random()).multiplyScalar(2).subScalar(1);
    const even = {
      boxEvenlyDistributedOnX: 'x',
      boxEvenlyDistributedOnY: 'y',
      boxEvenlyDistributedOnZ: 'z',
    };
    if (distribution !== 'boxRandom') {
      unit[emberAxis[even[distribution]]] = ((index + random()) / count) * 2 - 1;
    }
    return unit;
  });
  const farthest = Math.max(...units.map((unit) => unit.length()), 1e-6);

  // NOTE 0 to 1: first to last for the trigger order, small to large for the size
  const fraction = (order, unit, index, isSize) => {
    if (order === 'simultaneous') return 0;
    if (order === 'random') return random();
    if (order === 'evenlyDistributed') {
      return isSize ? (index * GOLDEN) % 1 : count > 1 ? index / (count - 1) : 0;
    }
    const outward = unit.length() / farthest;
    if (order === 'centerToOutside') return isSize ? 1 - outward : outward;
    if (order === 'outsideToCenter') return isSize ? outward : 1 - outward;
    const upward = (unit[emberAxis[order[0]]] + 1) / 2;
    return order.endsWith('Upward') ? upward : 1 - upward;
  };

  const spheres = units.map((unit, index) => {
    const duration = MathUtils.lerp(durations[0], durations[1], random());
    const size = fraction(sizeDistribution, unit, index, true);
    const radius = MathUtils.lerp(radii[0], radii[1], size);
    const expansion = MathUtils.lerp(expansions[0], expansions[1], random());
    return {
      center: unit.clone().multiply(half),
      start: fraction(triggerOrder, unit, index, false) * Math.max(0, burstDuration - duration),
      duration: Math.max(duration, 1e-3),
      radius,
      endRadius: radius * expansion,
    };
  });
  const single = emissionType === 'singleBurst';
  return {
    ...shapePlacementOf(node, parent),
    type: 'burst',
    burst: {
      // NOTE A single burst without trigger never starts
      spheres: single && params.trigger === false ? [] : spheres,
      period: single ? 0 : burstDuration + Math.max(0, params.burstInterval ?? 0),
      // NOTE Spawn area of the spheres, in shape space
      area: {
        shape: distribution.startsWith('box') ? 'box' : 'ellipsoid',
        size: half.clone().multiplyScalar(2),
      },
    },
  };
};

// NOTE Without a parent, the shape is in the world. Emitter and collider shapes are in the root space of their node.
export const resolveShapeNode = (node, parent = new Matrix4()) =>
  node.type === 'Shape: Burst' ? resolveBurst(node, parent) : resolveShape(node, parent);

const resolveForce = (node, parent) => {
  const { position, quaternion } = placementOf(node, parent);
  if (node.type === 'Force: Point') {
    const { params } = node;
    const falloff = oneOf(
      node,
      'falloff',
      params.falloff,
      ['none', 'linear', 'quadratic', 'cubic', 'custom'],
      'none',
    );
    const exponents = {
      none: 0,
      linear: 1,
      quadratic: 2,
      cubic: 3,
      custom: params.falloffExponent ?? 2,
    };
    return {
      type: 'point',
      activity: activityOf(params.forceActivity),
      position,
      repel: params.repelStrength ?? 0,
      falloff:
        falloff === 'none'
          ? null
          : {
              exponent: exponents[falloff],
              distance: params.falloffDistance ?? 1,
              innerBound: params.falloffInnerBound ?? 0,
              inverse: params.inverseFalloff ?? false,
              floor: percent(params.falloffPercent, 0),
            },
    };
  }
  if (node.type === 'Force: Noise') {
    const { params } = node;
    return {
      type: 'noise',
      activity: activityOf(params.forceActivity),
      // NOTE The noise field moves and turns with the node
      position,
      inverseRotation: inverseRotationOf(quaternion),
      rotation: new Matrix3().setFromMatrix4(new Matrix4().makeRotationFromQuaternion(quaternion)),
      scale: params.scale ?? 1,
      seed: params.seed ?? 0,
      octaves: Math.max(1, Math.round(params.octaves ?? 3)),
      lacunarity: params.lacunarity ?? 2,
      gain: params.gain ?? 0.5,
      amplitude: params.amplitude ?? 1,
      bias: params.bias ?? 0,
      animationSpeed: params.animationSpeed ?? 0,
      curl: params.curlNoise ?? true,
    };
  }
  const { params } = node;
  const falloff = oneOf(node, 'falloff', params.falloff, ['none', 'linear'], 'none');
  return {
    type: 'line',
    activity: activityOf(params.forceActivity),
    position,
    axis: new Vector3(0, 1, 0).applyQuaternion(quaternion),
    push: params.pushStrength ?? 0,
    twist: params.twistStrength ?? 0,
    repel: params.repelStrength ?? 0,
    falloff:
      falloff === 'linear'
        ? { mode: 'linear', distance: params.falloffDistance ?? 1 }
        : { mode: 'none' },
  };
};

// NOTE Simulation › Combustion. null in smoke mode, where combustion props are errors.
const resolveCombustion = (simulation) => {
  const { params } = simulation;
  if (params.simulationMode === 'coloredSmoke') {
    throw new Error(
      `Simulation "${simulation.id}": simulationMode "coloredSmoke" is not supported yet`,
    );
  }
  const mode = oneOf(
    simulation,
    'simulationMode',
    params.simulationMode,
    ['smoke', 'combustion'],
    'smoke',
  );
  if (mode === 'smoke') {
    const key = combustionOnlyProps.find((prop) => prop in params);
    if (key)
      throw new Error(`Simulation "${simulation.id}": ${key} needs simulationMode "combustion"`);
    return null;
  }
  return {
    advectFuel: params.advectFuel ?? true,
    oxygenInFuel: percent(params.oxygenInFuel, 50),
    oxygenInFlames: percent(params.oxygenInFlames, 0),
    ignitionTemperature: params.combustionIgnitionTemp ?? 600,
    temperatureGain: params.combustionTempGain ?? 800,
    flamesGain: (params.combustionFlamesGain ?? 1) * percent(params.flameIntensity, 100),
    fuelLoss: Math.max(0, params.combustionFuelLoss ?? 1),
    smokeGain: percent(params.generatedSmoke, 100),
    gasRelease: (params.combustionGasRelease ?? 1) * percent(params.expansion, 100),
    extinctionFlamesLoss: Math.max(0, params.extinctionFlamesLoss ?? 1),
    extinctionTemperature: params.extinctionSmokeTemp ?? 600,
    extinctionSmokeGain: params.extinctionSmokeGain ?? 0.5,
    progressiveIgnition: Math.max(0, percent(params.progressiveIgnition, 0)),
    progressiveExtinction: Math.max(0, percent(params.progressiveExtinction, 0)),
  };
};

// NOTE Validates the graph and turns it into solver input. Throws on unknown nodes, pins and missing links.
export const resolveGraph = (document) => {
  if (document.format !== 'webvdb-graph' || document.version !== 1) {
    throw new Error('Graph: expected format webvdb-graph, version 1');
  }

  const nodes = new Map();
  document.nodes.forEach((node) => {
    if (nodes.has(node.id)) throw new Error(`Graph: node id "${node.id}" is used two times`);
    checkNode(node);
    nodes.set(node.id, node);
  });

  const simulations = document.nodes.filter((node) => node.type === 'Simulation');
  if (simulations.length !== 1) throw new Error('Graph: there must be exactly one Simulation node');
  const simulation = simulations[0];

  const inputs = (target, pin) =>
    document.connections
      .filter((connection) => connection.to === target && connection.pin === pin)
      .map((connection) => {
        const node = nodes.get(connection.from);
        if (!node) throw new Error(`Graph: connection from unknown node "${connection.from}"`);
        return node;
      });

  document.connections.forEach(({ from, to, pin }) => {
    const source = nodes.get(from);
    const target = nodes.get(to);
    if (!source || !target)
      throw new Error(`Graph: connection ${from} -> ${to} has an unknown node`);
    const valid =
      (pin === 'shapes' &&
        (source.type === 'Shape: Primitive' || source.type === 'Shape: Burst') &&
        (target.type === 'Emitter: Volume' || target.type === 'Collider')) ||
      (pin === 'colliders' && source.type === 'Collider' && target.type === 'Simulation') ||
      (pin === 'emitters' && source.type === 'Emitter: Volume' && target.type === 'Simulation') ||
      (pin === 'forces' &&
        (source.type === 'Force: Line' ||
          source.type === 'Force: Noise' ||
          source.type === 'Force: Point') &&
        (target.type === 'Simulation' || target.type === 'Emitter: Volume')) ||
      (pin === 'simulation' && source.type === 'Simulation' && target.type === 'Volume Processing');
    if (!valid) throw new Error(`Graph: ${source.type} cannot connect to ${target.type} "${pin}"`);
  });

  const forcesOf = (target, parent = new Matrix4()) =>
    inputs(target, 'forces').map((node) => resolveForce(node, parent));

  const emitters = inputs(simulation.id, 'emitters').map((node) => {
    const emitter = node;
    // NOTE Emitter root: the shapes and forces of the emitter move and turn with it
    const root = nodeMatrix(emitter);
    const shapes = inputs(emitter.id, 'shapes').map((shape) => resolveShapeNode(shape, root));
    if (shapes.length === 0) throw new Error(`Emitter "${emitter.id}": connect a shape`);

    const params = emitter.params;
    const method = (key, fallback) =>
      emissionModes[oneOf(emitter, key, params[key], emissionMethods, fallback)];
    return {
      shapes,
      activity: percent(params.emitterActivity, 100),
      burstDuration: params.durationOfBurst ?? 1,
      burstInterval: params.timeBetweenBursts ?? 0,
      smoke: {
        mode: method('smokeEmissionMethod', 'add'),
        rate: percent(params.smokeRate, 100),
        max: params.smokeMaxValue ?? 1,
      },
      fuel: {
        mode: method('fuelEmissionMethod', 'noEmission'),
        rate: percent(params.fuelRate, 100),
      },
      temperature: {
        mode: method('temperatureEmissionMethod', 'replace'),
        target: params.temperature ?? 1000,
      },
      vapor: {
        mode: method('vaporEmissionMethod', 'noEmission'),
        target: (params.vapor ?? 0) / 1000,
      },
      forces: forcesOf(emitter.id, root),
    };
  });

  const params = simulation.params;
  const voxelCount = params.voxelCount;
  if (!Array.isArray(voxelCount) || voxelCount.length !== 3 || !(params.voxelSize > 0)) {
    throw new Error(
      `Simulation "${simulation.id}": voxelCount [x, y, z] and voxelSize are required`,
    );
  }
  // NOTE Larger grids are too slow and use too much GPU memory
  if (
    !voxelCount.every((count) => Number.isInteger(count) && count >= 1 && count <= MAX_VOXEL_COUNT)
  ) {
    throw new Error(
      `Simulation "${simulation.id}": voxelCount must be whole numbers from 1 to ${MAX_VOXEL_COUNT} on each axis`,
    );
  }
  if (voxelCount[0] % 4 !== 0) {
    throw new Error(`Simulation "${simulation.id}": voxelCount x must be a multiple of 4`);
  }
  const upscaling = oneOf(
    simulation,
    'upscaling',
    params.upscaling,
    ['none', 'x2', 'x3', 'x4'],
    'none',
  );
  const upscalingFactors = { none: 1, x2: 2, x3: 3, x4: 4 };
  const velocityAdvection = oneOf(
    simulation,
    'velocityAdvectionMethod',
    params.velocityAdvectionMethod,
    ['linear', 'macCormack'],
    'linear',
  );
  oneOf(simulation, 'voxelAdvectionMethod', params.voxelAdvectionMethod, ['linear'], 'linear');
  const loopingMode = oneOf(
    simulation,
    'loopingMode',
    params.loopingMode,
    ['noLooping', 'loopSimulation'],
    'noLooping',
  );
  const size = new Vector3(...voxelCount).multiplyScalar(params.voxelSize);
  const zero = (params.zeroPosition ?? ['center', 'min', 'center']).map((value, axis) =>
    oneOf(simulation, `zeroPosition[${axis}]`, value, ['min', 'center'], 'center'),
  );
  const anchor = { min: 0, center: 0.5 };
  const domainMin = new Vector3(...(params.boundsPosition ?? [0, 0, 0])).sub(
    new Vector3(anchor[zero[0]], anchor[zero[1]], anchor[zero[2]]).multiply(size),
  );
  const gravity = GRAVITY * (params.gravityMultiplier ?? 1);
  const timestep = params.timestep ?? 60;
  const stepsPerFrame = Math.round(params.stepsPerFrame ?? 1);
  if (!(timestep > 0)) throw new Error('Simulation: timestep must be above 0');
  if (!(stepsPerFrame >= 1)) throw new Error('Simulation: stepsPerFrame must be 1 or more');
  const vorticityIntensity = params.vorticityIntensity ?? 0;
  const largeVorticityIntensity = params.largeVorticityIntensity ?? 0;
  // NOTE The vorticity mask is at most 1, so the sum limits the gain of each step
  const vorticityStep = (vorticityIntensity + largeVorticityIntensity) / (timestep * stepsPerFrame);
  if (vorticityStep > MAX_VORTICITY_STEP) {
    throw new Error(
      `Simulation: (vorticityIntensity + largeVorticityIntensity) × seconds per step must be at most ${MAX_VORTICITY_STEP}, or the solver is unstable. Lower vorticity or add steps per frame.`,
    );
  }

  const atmosphereParams = params.atmosphere;
  const atmosphere = atmosphereParams?.enabled
    ? createAtmosphere({
        groundTemperature: atmosphereParams.groundTemperature ?? 298,
        groundPressure: atmosphereParams.groundPressure ?? 101325,
        boundaryLayerTop: atmosphereParams.boundaryLayerTop ?? 1000,
        lapseRate: (atmosphereParams.lapseRate ?? 6.5) / 1000,
        inversionAltitude: atmosphereParams.inversionAltitude ?? 5000,
        lapseRateAbove: (atmosphereParams.lapseRateAbove ?? 0) / 1000,
        surfaceRelativeHumidity: percent(atmosphereParams.surfaceRelativeHumidity, 70),
        relativeHumidityAbove: percent(atmosphereParams.relativeHumidityAbove, 50),
        cloudWaterRange: (atmosphereParams.cloudWaterRange ?? 2) / 1000,
      })
    : null;
  if (!atmosphere && emitters.some((emitter) => emitter.vapor.mode !== 'none')) {
    throw new Error('Emitter: Volume: vapor emission needs Simulation atmosphere enabled');
  }
  const combustion = resolveCombustion(simulation);
  if (combustion && atmosphere) {
    throw new Error(
      'Simulation: simulationMode "combustion" and atmosphere cannot be used together',
    );
  }
  if (!combustion && emitters.some((emitter) => emitter.fuel.mode !== 'none')) {
    throw new Error('Emitter: Volume: fuel emission needs Simulation simulationMode "combustion"');
  }

  return {
    voxelCount,
    voxelSize: params.voxelSize,
    upscaling: upscalingFactors[upscaling],
    upscalingDetail: params.upscalingDetail ?? 0,
    velocityAdvection: velocityAdvection === 'macCormack' ? 'maccormack' : 'linear',
    multigridCycles: Math.max(0, Math.round(params.multigridCycles ?? 0)),
    domainMin,
    timestep,
    stepsPerFrame,
    freeze: params.freezeSimulation ?? false,
    // NOTE The solver runs Jacobi steps in pairs
    solveIterations: Math.max(2, Math.ceil((params.solveIterations ?? 32) / 2) * 2),
    solidGround: params.solidGround ?? true,
    walls: {
      ceiling: params.solidCeiling ?? false,
      negativeX: params.solidWallNegativeX ?? false,
      positiveX: params.solidWallPositiveX ?? false,
      negativeZ: params.solidWallNegativeY ?? false,
      positiveZ: params.solidWallPositiveY ?? false,
    },
    vorticity: vorticityIntensity,
    largeVorticity: largeVorticityIntensity,
    vorticityMask: {
      constant: percent(params.constantMask, 100),
      velocity: percent(params.velocityMask, 0),
      temperature: percent(params.temperatureMask, 0),
      smoke: percent(params.smokeMask, 0),
      temperatureRange: rangeOf(simulation, 'temperatureRange', params.temperatureRange, [
        AMBIENT_TEMPERATURE,
        AMBIENT_TEMPERATURE + 1000,
      ]),
      smokeRange: rangeOf(simulation, 'smokeRange', params.smokeRange, [0, 1]),
      ramp: Math.max(0, params.vorticityRamp ?? 0),
    },
    buoyancy: (gravity * percent(params.buoyancy, 100)) / 1000,
    smokeWeight: gravity * percent(params.smokeWeight, 0),
    fuelWeight: gravity * percent(params.fuelWeight, 0),
    gravity,
    velocityKeep: 1 - percent(params.velocityDissipation, 0),
    temperatureKeep: 1 - percent(params.temperatureDissipation, 20),
    smokeKeep: 1 - percent(params.smokeDissipation, 0),
    fuelKeep: 1 - percent(params.fuelDissipation, 0),
    flamesKeep: 1 - percent(params.flamesDissipation, 0),
    smokeSubtract: percent(params.smokeDissipationSubtractive, 0),
    fuelSubtract: percent(params.fuelDissipationSubtractive, 0),
    flamesSubtract: percent(params.flamesDissipationSubtractive, 0),
    combustion,
    emitters,
    forces: forcesOf(simulation.id),
    colliders: inputs(simulation.id, 'colliders').map((collider) => {
      // NOTE Collider root: the shapes of the collider move and turn with it
      const root = nodeMatrix(collider);
      const shapes = inputs(collider.id, 'shapes').map((shape) => resolveShapeNode(shape, root));
      if (shapes.length === 0) throw new Error(`Collider "${collider.id}": connect a shape`);
      const { ignoreCollisions = false, showCollider = true } = collider.params;
      if (typeof ignoreCollisions !== 'boolean' || typeof showCollider !== 'boolean') {
        throw new Error(
          `Collider "${collider.id}": ignoreCollisions and showCollider must be true or false`,
        );
      }
      // NOTE collides: the shapes block the flow. show: the shapes show as meshes.
      return { shapes, collides: !ignoreCollisions, show: showCollider };
    }),
    atmosphere,
    playback: {
      frameCount: document.timeline?.frameCount ?? 5000,
      loop: loopingMode === 'loopSimulation',
    },
    output: resolveOutput(document, simulation.id),
  };
};

// NOTE Slicing mask of the Volume Processing node that reads the simulation. No node: the whole domain.
const resolveOutput = (document, simulationId) => {
  const processing = document.connections
    .filter((connection) => connection.from === simulationId && connection.pin === 'simulation')
    .map((connection) => document.nodes.find((node) => node.id === connection.to))
    .filter((node) => node?.type === 'Volume Processing');
  if (processing.length > 1) throw new Error('Graph: connect at most one Volume Processing node');

  const params = processing[0]?.params;
  const mask = params?.slicingMask;
  const min = new Vector3(...(mask?.min ?? [0, 0, 0]));
  const max = new Vector3(...(mask?.max ?? [1, 1, 1]));
  if (min.x >= max.x || min.y >= max.y || min.z >= max.z) {
    throw new Error('Volume Processing: slicingMask min must be below max on each axis');
  }
  const margins = params?.voxelBlendMargins ?? {};
  const blendMargins = {
    sides: margins.sides ?? 0,
    top: margins.top ?? 0,
    bottom: margins.bottom ?? 0,
  };
  if (!Object.values(blendMargins).every((value) => typeof value === 'number' && value >= 0)) {
    throw new Error('Volume Processing: voxelBlendMargins sides, top and bottom must be 0 or more');
  }
  return { sliceMin: min.clampScalar(0, 1), sliceMax: max.clampScalar(0, 1), blendMargins };
};
