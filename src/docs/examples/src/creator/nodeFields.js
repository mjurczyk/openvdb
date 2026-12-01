import { burstOrders, emissionMethods, MAX_VOXEL_COUNT } from './sim/graph';

const number = (key, fallback, extra = {}) => ({ kind: 'number', key, fallback, ...extra });
const integer = (key, fallback, extra = {}) => number(key, fallback, { step: 1, ...extra });
const percent = (key, fallback, extra = {}) => number(key, fallback, { min: 0, ...extra });
const boolean = (key, fallback, extra = {}) => ({ kind: 'boolean', key, fallback, ...extra });
const choice = (key, fallback, options, extra = {}) => ({
  kind: 'choice',
  key,
  fallback,
  options,
  ...extra,
});
const vector = (key, fallback, extra = {}) => ({ kind: 'vector', key, fallback, ...extra });
const range = (key, fallback, extra = {}) => ({ kind: 'range', key, fallback, ...extra });
const group = (name, fields, extra = {}) => ({ kind: 'group', name, fields, ...extra });
const object = (key, fields, extra = {}) => ({ kind: 'object', key, fields, ...extra });

const isCombustion = ({ simulation }) => simulation.simulationMode === 'combustion';
const hasAtmosphere = ({ simulation }) => simulation.atmosphere?.enabled === true;

const simulationFields = [
  group('Domain', [
    vector('voxelCount', [64, 64, 64], { min: 4, max: MAX_VOXEL_COUNT, steps: [4, 1, 1] }),
    number('voxelSize', 0.05, { min: 0.0001 }),
    choice('upscaling', 'none', ['none', 'x2', 'x3', 'x4']),
    number('upscalingDetail', 0, { min: 0, max: 1 }),
    {
      kind: 'choices',
      key: 'zeroPosition',
      fallback: ['center', 'min', 'center'],
      options: ['min', 'center'],
    },
    vector('boundsPosition', [0, 0, 0]),
    boolean('solidGround', true),
    boolean('solidCeiling', false),
    boolean('solidWallNegativeX', false),
    boolean('solidWallPositiveX', false),
    boolean('solidWallNegativeY', false),
    boolean('solidWallPositiveY', false),
  ]),
  group('Solver', [
    choice('simulationMode', 'smoke', ['smoke', 'combustion']),
    choice('loopingMode', 'noLooping', ['noLooping', 'loopSimulation']),
    boolean('freezeSimulation', false),
    number('timestep', 60, { min: 0.01 }),
    integer('stepsPerFrame', 1, { min: 1 }),
    choice('velocityAdvectionMethod', 'linear', ['linear', 'macCormack']),
    integer('multigridCycles', 0, { min: 0 }),
    integer('solveIterations', 32, { min: 2 }),
  ]),
  group('Dissipation', [
    percent('velocityDissipation', 5),
    percent('temperatureDissipation', 40),
    percent('smokeDissipation', 25),
    percent('smokeDissipationSubtractive', 0),
    percent('flamesDissipation', 20, { when: isCombustion }),
    percent('flamesDissipationSubtractive', 0, { when: isCombustion }),
    percent('fuelDissipation', 0, { when: isCombustion }),
    percent('fuelDissipationSubtractive', 0, { when: isCombustion }),
  ]),
  group('Vorticity', [
    number('vorticityIntensity', 0, { min: 0 }),
    number('largeVorticityIntensity', 0, { min: 0 }),
    percent('constantMask', 100),
    percent('velocityMask', 0),
    percent('temperatureMask', 0),
    percent('smokeMask', 0),
    range('temperatureRange', [300, 1300]),
    range('smokeRange', [0, 1]),
    number('vorticityRamp', 0, { min: 0 }),
  ]),
  group('Buoyancy', [
    percent('buoyancy', 100),
    percent('smokeWeight', 0),
    percent('fuelWeight', 0, { when: isCombustion }),
    number('gravityMultiplier', 1),
  ]),
  group(
    'Combustion',
    [
      percent('generatedSmoke', 30),
      percent('flameIntensity', 100),
      percent('expansion', 50),
      boolean('advectFuel', true),
      percent('oxygenInFuel', 50),
      percent('oxygenInFlames', 0),
      number('combustionIgnitionTemp', 600, { min: 0 }),
      number('combustionTempGain', 800),
      number('combustionFlamesGain', 1, { min: 0 }),
      number('combustionFuelLoss', 1, { min: 0 }),
      number('combustionGasRelease', 1),
      number('extinctionFlamesLoss', 1, { min: 0 }),
      number('extinctionSmokeTemp', 600, { min: 0 }),
      number('extinctionSmokeGain', 0.5, { min: 0 }),
      percent('progressiveIgnition', 0),
      percent('progressiveExtinction', 0),
    ],
    { when: isCombustion },
  ),
  object(
    'atmosphere',
    [
      boolean('enabled', false),
      number('groundTemperature', 298, { min: 0, when: hasAtmosphere }),
      number('groundPressure', 101325, { min: 0, when: hasAtmosphere }),
      number('boundaryLayerTop', 1000, { min: 0, when: hasAtmosphere }),
      number('lapseRate', 6.5, { when: hasAtmosphere }),
      number('inversionAltitude', 5000, { min: 0, when: hasAtmosphere }),
      number('lapseRateAbove', 0, { when: hasAtmosphere }),
      number('surfaceRelativeHumidity', 70, { min: 0, max: 100, when: hasAtmosphere }),
      number('relativeHumidityAbove', 50, { min: 0, max: 100, when: hasAtmosphere }),
      number('cloudWaterRange', 2, { min: 0, when: hasAtmosphere }),
    ],
    { when: (context) => !isCombustion(context) },
  ),
];

const usesFuel = ({ simulation, params }) =>
  isCombustion({ simulation }) || (params.fuelEmissionMethod ?? 'noEmission') !== 'noEmission';
const usesVapor = ({ simulation, params }) =>
  hasAtmosphere({ simulation }) || (params.vaporEmissionMethod ?? 'noEmission') !== 'noEmission';

const emitterFields = [
  percent('emitterActivity', 100),
  number('durationOfBurst', 1, { min: 0 }),
  number('timeBetweenBursts', 0, { min: 0 }),
  choice('smokeEmissionMethod', 'add', emissionMethods),
  percent('smokeRate', 100),
  number('smokeMaxValue', 1, { min: 0 }),
  choice('temperatureEmissionMethod', 'replace', emissionMethods),
  number('temperature', 1000, { min: 0 }),
  choice('fuelEmissionMethod', 'noEmission', emissionMethods, { when: usesFuel }),
  percent('fuelRate', 100, { when: usesFuel }),
  choice('vaporEmissionMethod', 'noEmission', emissionMethods, { when: usesVapor }),
  number('vapor', 0, { min: 0, when: usesVapor }),
];

const shapeFields = {
  sphere: [number('radius', 1, { min: 0 })],
  ellipsoid: [vector('radius', [1, 1, 1], { min: 0 })],
  cylinder: [number('radius', 1, { min: 0 }), number('height', 1, { min: 0 })],
  box: [vector('size', [1, 1, 1], { min: 0 })],
};

const isRepeated = ({ params }) => (params.emissionType ?? 'repeatedBursts') === 'repeatedBursts';

const burstFields = [
  integer('amountOfShapes', 16, { min: 1, max: 256 }),
  integer('randomSeed', 0),
  choice('emissionType', 'repeatedBursts', ['singleBurst', 'repeatedBursts']),
  boolean('trigger', true, { when: (context) => !isRepeated(context) }),
  number('burstDuration', 1, { min: 0.001 }),
  number('burstInterval', 0, { min: 0, when: isRepeated }),
  range('rangeOfShapesDuration', [0.2, 0.5]),
  choice('distributionShape', 'ellipsoidRandom', [
    'boxRandom',
    'boxEvenlyDistributedOnX',
    'boxEvenlyDistributedOnY',
    'boxEvenlyDistributedOnZ',
    'ellipsoidRandom',
    'ellipsoidEvenlyDistributed',
  ]),
  number('extendOnXAxis', 1, { min: 0 }),
  number('extendOnYAxis', 1, { min: 0 }),
  number('extendOnZAxis', 1, { min: 0 }),
  choice('triggerOrder', 'random', [...burstOrders, 'simultaneous']),
  range('initialRadius', [0.1, 0.3]),
  choice('sizeDistribution', 'random', burstOrders),
  range('rangeOfExpansion', [1, 3]),
];

const hasFalloff = ({ params }) => (params.falloff ?? 'none') !== 'none';

const forceFields = {
  'Force: Line': [
    boolean('forceActivity', true),
    number('pushStrength', 0),
    number('twistStrength', 0),
    number('repelStrength', 0),
    choice('falloff', 'none', ['none', 'linear']),
    number('falloffDistance', 1, { min: 0, when: hasFalloff }),
  ],
  'Force: Noise': [
    boolean('forceActivity', true),
    number('scale', 1, { min: 0.0001 }),
    integer('seed', 0),
    integer('octaves', 3, { min: 1 }),
    number('lacunarity', 2, { min: 0 }),
    number('gain', 0.5, { min: 0 }),
    number('amplitude', 1),
    number('bias', 0),
    number('animationSpeed', 0),
    boolean('curlNoise', true),
  ],
  'Force: Point': [
    boolean('forceActivity', true),
    number('repelStrength', 0),
    choice('falloff', 'none', ['none', 'linear', 'quadratic', 'cubic', 'custom']),
    number('falloffDistance', 1, { min: 0, when: hasFalloff }),
    number('falloffInnerBound', 0, { min: 0, when: hasFalloff }),
    boolean('inverseFalloff', false, { when: hasFalloff }),
    percent('falloffPercent', 0, { when: hasFalloff }),
    number('falloffExponent', 2, { when: ({ params }) => params.falloff === 'custom' }),
  ],
};

const volumeProcessingFields = [
  object('slicingMask', [
    vector('min', [0, 0, 0], { min: 0, max: 1 }),
    vector('max', [1, 1, 1], { min: 0, max: 1 }),
  ]),
  object('voxelBlendMargins', [
    number('sides', 0, { min: 0 }),
    number('top', 0, { min: 0 }),
    number('bottom', 0, { min: 0 }),
  ]),
];

export const fieldsOf = (node) => {
  switch (node.type) {
    case 'Simulation':
      return simulationFields;
    case 'Emitter: Volume':
      return emitterFields;
    case 'Collider':
      return [boolean('ignoreCollisions', false), boolean('showCollider', true)];
    case 'Shape: Primitive':
      return shapeFields[node.params.type] ?? [];
    case 'Shape: Burst':
      return burstFields;
    case 'Volume Processing':
      return volumeProcessingFields;
    case 'File: Model':
    case 'File: Volume':
      return [number('scale', 1, { min: 0.0001 })];
    default:
      return forceFields[node.type] ?? [];
  }
};
