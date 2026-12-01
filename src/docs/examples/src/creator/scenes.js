import { NoToneMapping } from 'three';

const customVdbLook = {
  baseColor: '#ffffff',
  absorbance: 1.0,
  densityScale: 1.0,
  opacity: 1.0,
  extinction: 100.0,
  angstromExponent: 0.0,
  phase: 'dual-lobe',
  phaseG: 0.8,
  phaseBackG: -0.3,
  phaseBackWeight: 0.2,
  phaseGExponent: 0.0,
  shadowSteps: 32,
  emissiveGrid: 'none',
  emissiveIntensity: 1.0,
  temperatureMin: 0.0,
  temperatureMax: 6500.0,
  emissionSpectrum: 'approximate',
  normalizeDensity: false,
};

const cloudLook = { ...customVdbLook, extinction: 1000.0 };

const fireLook = {
  ...customVdbLook,
  baseColor: '#454545',
  absorbance: 3.0,
  extinction: 5.0,
  angstromExponent: 1.655,
  phase: 'henyey-greenstein',
  phaseG: 0.35,
  shadowSteps: 61,
  emissiveGrid: 'flames',
  emissiveIntensity: 3.3,
  temperatureMin: 100.0,
  temperatureMax: 2000.0,
  emissionSpectrum: 'planck',
  normalizeDensity: true,
};

const fireRendering = {
  frameSettings: {
    lighting: 'frame',
    multipleScattering: 'neural',
    spectral: true,
    depth: 39,
    subSteps: 29,
    shadowResolution: 78,
    temporal: true,
    temporalBlend: 0.29,
    phase: 'henyey-greenstein',
    phaseG: 0.35,
    phaseGExponent: 0.0,
  },
  toneMapping: NoToneMapping,
  toneMappingExposure: 1.1,
};

const cloudRendering = { frameSettings: { phase: 'dual-lobe' } };

const smokePlume = `<Simulation
  voxelCount={[100, 100, 100]}
  voxelSize={0.06}
  zeroPosition={["center", "min", "center"]}
  boundsPosition={[0, 0, 0]}
  timestep={60}
  freezeSimulation={false}
  loopingMode="loopSimulation"
  stepsPerFrame={1}
  solveIterations={32}
  velocityDissipation={5}
  temperatureDissipation={40}
  smokeDissipation={25}
  vorticityIntensity={2.5}
  buoyancy={100}
  smokeWeight={5}
  gravityMultiplier={1}
  solidGround
>
  <Emitter
    emitterActivity={100}
    durationOfBurst={1}
    timeBetweenBursts={0}
    smokeEmissionMethod="addClamped"
    smokeRate={400}
    smokeMaxValue={1}
    temperatureEmissionMethod="replace"
    temperature={700}
  >
    <Cylinder radius={0.5} height={0.15} position={[0, 0.3, 0]} />
  </Emitter>

  <LineForce
    forceActivity
    pushStrength={0.5}
    twistStrength={0.8}
    repelStrength={0}
    falloff="linear"
    falloffDistance={1.2}
  />

  <Collider>
    <Sphere radius={0.6} position={[0, 2.4, 0]} />
  </Collider>
</Simulation>
`;

const campfire = `<Simulation
  voxelCount={[64, 128, 64]}
  voxelSize={0.03}
  zeroPosition={["center", "min", "center"]}
  boundsPosition={[0, 0, 0]}
  upscaling="x2"
  upscalingDetail={0.5}
  simulationMode="combustion"
  timestep={60}
  stepsPerFrame={1}
  freezeSimulation={false}
  loopingMode="noLooping"
  velocityAdvectionMethod="macCormack"
  voxelAdvectionMethod="linear"
  multigridCycles={2}
  solveIterations={16}
  velocityDissipation={10}
  temperatureDissipation={60}
  smokeDissipation={30}
  flamesDissipation={20}
  fuelDissipation={0}
  vorticityIntensity={1.5}
  buoyancy={100}
  smokeWeight={0}
  gravityMultiplier={1}
  solidGround
  generatedSmoke={30}
  flameIntensity={100}
  expansion={50}
  combustionIgnitionTemp={600}
  combustionTempGain={900}
  extinctionSmokeTemp={900}
  extinctionSmokeGain={0.3}
  progressiveExtinction={30}
>
  <Emitter
    emitterActivity={100}
    durationOfBurst={1}
    timeBetweenBursts={0}
    fuelEmissionMethod="add"
    fuelRate={400}
    smokeEmissionMethod="noEmission"
    temperatureEmissionMethod="replace"
    temperature={1100}
  >
    <Cylinder radius={0.22} height={0.12} position={[0, 0.1, 0]} />

    <NoiseForce
      forceActivity
      scale={0.35}
      seed={7}
      octaves={3}
      lacunarity={2}
      gain={0.5}
      amplitude={4}
      bias={0}
      animationSpeed={1.5}
      curlNoise
    />
  </Emitter>
</Simulation>
`;

const explosion = `<Simulation
  frameCount={240}
  voxelCount={[96, 96, 96]}
  voxelSize={0.04}
  zeroPosition={["center", "min", "center"]}
  boundsPosition={[0, 0, 0]}
  timestep={60}
  stepsPerFrame={2}
  loopingMode="noLooping"
  velocityAdvectionMethod="macCormack"
  multigridCycles={2}
  solveIterations={16}
  velocityDissipation={20}
  temperatureDissipation={60}
  smokeDissipation={10}
  vorticityIntensity={3}
  largeVorticityIntensity={6}
  constantMask={40}
  temperatureMask={60}
  temperatureRange={[300, 1000]}
  buoyancy={100}
  smokeWeight={0}
  gravityMultiplier={1}
  solidGround
>
  <Emitter
    emitterActivity={100}
    durationOfBurst={0.5}
    timeBetweenBursts={1000000}
    smokeEmissionMethod="addClamped"
    smokeRate={1500}
    smokeMaxValue={1}
    temperatureEmissionMethod="replace"
    temperature={1500}
  >
    <Burst
      amountOfShapes={32}
      randomSeed={7}
      emissionType="singleBurst"
      trigger
      burstDuration={0.5}
      rangeOfShapesDuration={[0.15, 0.35]}
      distributionShape="ellipsoidRandom"
      extendOnXAxis={0.9}
      extendOnYAxis={0.9}
      extendOnZAxis={0.7}
      triggerOrder="centerToOutside"
      initialRadius={[0.06, 0.16]}
      sizeDistribution="centerToOutside"
      rangeOfExpansion={[1.5, 2.5]}
      shapeType="sphere"
      position={[0, 0.7, 0]}
    />

    <PointForce
      forceActivity
      repelStrength={60}
      falloff="quadratic"
      falloffDistance={1.2}
      falloffInnerBound={0.1}
      position={[0, 0.7, 0]}
    />
  </Emitter>
</Simulation>
`;

const cumulus = `<Simulation
  voxelCount={[100, 100, 100]}
  voxelSize={25.6}
  zeroPosition={["center", "min", "center"]}
  boundsPosition={[0, 0, 0]}
  upscaling="x2"
  upscalingDetail={1}
  timestep={0.2}
  freezeSimulation={false}
  loopingMode="noLooping"
  stepsPerFrame={1}
  velocityAdvectionMethod="macCormack"
  voxelAdvectionMethod="linear"
  multigridCycles={2}
  solveIterations={16}
  velocityDissipation={10}
  temperatureDissipation={3}
  smokeDissipation={0}
  vorticityIntensity={0.08}
  buoyancy={100}
  smokeWeight={0}
  gravityMultiplier={1}
  solidGround
  solidWallNegativeX
  solidWallPositiveX
  solidWallNegativeY
  solidWallPositiveY
>
  <Emitter
    emitterActivity={100}
    durationOfBurst={10}
    timeBetweenBursts={1000000}
    smokeEmissionMethod="addClamped"
    smokeRate={20}
    smokeMaxValue={1}
    temperatureEmissionMethod="replace"
    temperature={302}
  >
    <Sphere radius={280} position={[0, 320, 0]} />
    <Sphere radius={220} position={[-260, 280, 120]} />
    <Sphere radius={200} position={[240, 300, -140]} />
    <Sphere radius={180} position={[60, 520, 60]} />
    <Sphere radius={150} position={[-140, 560, -60]} />
    <Sphere radius={130} position={[200, 500, 120]} />
    <Sphere radius={120} position={[-320, 440, 220]} />
    <Sphere radius={110} position={[20, 680, 20]} />
  </Emitter>

  <NoiseForce
    forceActivity
    scale={200}
    seed={3}
    octaves={3}
    lacunarity={2}
    gain={0.5}
    amplitude={0.02}
    bias={0}
    animationSpeed={0.002}
    curlNoise
  />
</Simulation>
`;

const puffyCumulus = `<Simulation
  voxelCount={[128, 128, 128]}
  voxelSize={24}
  zeroPosition={["center", "min", "center"]}
  boundsPosition={[0, 0, 0]}
  upscaling="x2"
  upscalingDetail={1}
  timestep={0.2}
  freezeSimulation={false}
  loopingMode="noLooping"
  stepsPerFrame={1}
  velocityAdvectionMethod="macCormack"
  voxelAdvectionMethod="linear"
  multigridCycles={2}
  solveIterations={16}
  velocityDissipation={2}
  temperatureDissipation={0}
  smokeDissipation={0}
  vorticityIntensity={0.05}
  smokeWeight={0}
  gravityMultiplier={1}
  solidGround
  atmosphere={{
    enabled: true,
    groundTemperature: 298,
    groundPressure: 101325,
    boundaryLayerTop: 1000,
    lapseRate: 5,
    inversionAltitude: 1900,
    lapseRateAbove: -3,
    surfaceRelativeHumidity: 40,
    relativeHumidityAbove: 55,
    cloudWaterRange: 0.15
  }}
>
  <Emitter
    emitterActivity={100}
    durationOfBurst={150}
    timeBetweenBursts={1000000}
    smokeEmissionMethod="noEmission"
    temperatureEmissionMethod="replace"
    temperature={299.3}
    vaporEmissionMethod="replace"
    vapor={12.6}
  >
    <Cylinder radius={450} height={60} position={[0, 30, 0]} />
    <Cylinder radius={280} height={60} position={[420, 30, 200]} />
  </Emitter>

  <VolumeProcessing slicingMask={{ min: [0, 0.5, 0], max: [1, 1, 1] }} />
</Simulation>
`;

const bonfire = `<Simulation
  simulationMode="combustion"
  voxelCount={[96, 128, 64]}
  voxelSize={0.025}
  zeroPosition={["center", "min", "center"]}
  boundsPosition={[0.4, 0, 0]}
  upscaling="x2"
  upscalingDetail={2}
  timestep={60}
  stepsPerFrame={2}
  velocityAdvectionMethod="macCormack"
  voxelAdvectionMethod="linear"
  multigridCycles={2}
  solveIterations={16}
  velocityDissipation={3}
  temperatureDissipation={30}
  smokeDissipation={45}
  flamesDissipation={40}
  fuelDissipation={80}
  generatedSmoke={3}
  flameIntensity={5000}
  expansion={10}
  extinctionSmokeGain={0.05}
  vorticityIntensity={15}
  largeVorticityIntensity={10}
  buoyancy={180}
  gravityMultiplier={1}
  solidGround
  combustionTempGain={1000}
  extinctionSmokeTemp={1250}
  vorticityRamp={1}
  loopingMode="loopSimulation"
  blendingMode="dynamicBlend"
  blendingCurve="quintic"
  blendingFrames={32}
>
  <Emitter
    fuelEmissionMethod="addClamped"
    fuelRate={800}
    smokeEmissionMethod="noEmission"
    temperatureEmissionMethod="replace"
    temperature={950}
  >
    <Cylinder radius={0.22} height={0.08} position={[0, 0.06, 0]} />
    <Ellipsoid radius={[0.12, 0.14, 0.12]} position={[0, 0.2, 0]} />
    <Sphere radius={0.07} position={[0.14, 0.14, 0.05]} />
    <Sphere radius={0.07} position={[-0.12, 0.14, -0.08]} />
    <Sphere radius={0.06} position={[-0.03, 0.13, 0.15]} />
  </Emitter>

  <Collider>
    <Cylinder radius={0.06} height={0.8} position={[0, 0.07, 0]} rotation={[90, 0, 30]} />
    <Cylinder radius={0.06} height={0.8} position={[0, 0.07, 0]} rotation={[90, 0, -30]} />
    <Cylinder radius={0.06} height={0.8} position={[0, 0.15, 0]} rotation={[0, 0, 90]} />
  </Collider>

  <LineForce
    forceActivity
    pushStrength={0.15}
    twistStrength={0}
    repelStrength={0}
    falloff="none"
    position={[0, 1, 0]}
    rotation={[0, 0, -90]}
  />

  <VolumeProcessing voxelBlendMargins={{ sides: 0.15, top: 0.9, bottom: 0 }} />
</Simulation>
`;

export const scenes = {
  'Smoke Plume': { composition: smokePlume, look: cloudLook, rendering: cloudRendering },
  Campfire: { composition: campfire, look: fireLook, rendering: fireRendering },
  Explosion: { composition: explosion, look: cloudLook, rendering: cloudRendering },
  Cumulus: { composition: cumulus, look: cloudLook, rendering: cloudRendering },
  'Puffy Cumulus': { composition: puffyCumulus, look: cloudLook, rendering: cloudRendering },
  Bonfire: { composition: bonfire, look: fireLook, rendering: fireRendering },
};
