// NOTE Start compositions. Props are EmberGen node params: sizes in meters, temperatures in Kelvin, rates in percent.

const smokePlume = `<Simulation
  voxelCount={[100, 100, 100]}
  voxelSize={0.06}
  zeroPosition={["center", "min", "center"]}
  loopingMode="loopSimulation"
  solveIterations={32}
  velocityDissipation={5}
  temperatureDissipation={40}
  smokeDissipation={25}
  vorticityIntensity={2.5}
  buoyancy={100}
  smokeWeight={5}
  solidGround
>
  <Emitter
    smokeEmissionMethod="addClamped"
    smokeRate={400}
    smokeMaxValue={1}
    temperatureEmissionMethod="replace"
    temperature={700}
  >
    <Cylinder radius={0.5} height={0.15} position={[0, 0.3, 0]} />
  </Emitter>

  {/* Pushes the smoke up and twists it around the Y axis */}
  <LineForce
    pushStrength={0.5}
    twistStrength={0.8}
    falloff="linear"
    falloffDistance={1.2}
  />

  <Collider>
    <Sphere radius={0.6} position={[0, 2.4, 0]} />
  </Collider>
</Simulation>
`;

const campfire = `<Simulation
  voxelCount={[64, 100, 64]}
  voxelSize={0.03}
  zeroPosition={["center", "min", "center"]}
  upscaling="x2"
  upscalingDetail={0.5}
  simulationMode="combustion"
  velocityAdvectionMethod="macCormack"
  multigridCycles={2}
  solveIterations={16}
  velocityDissipation={10}
  temperatureDissipation={60}
  smokeDissipation={30}
  flamesDissipation={20}
  vorticityIntensity={1.5}
  buoyancy={100}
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
    fuelEmissionMethod="add"
    fuelRate={400}
    smokeEmissionMethod="noEmission"
    temperatureEmissionMethod="replace"
    temperature={1100}
  >
    <Cylinder radius={0.22} height={0.12} position={[0, 0.1, 0]} />

    {/* Flicker of the flames */}
    <NoiseForce
      scale={0.35}
      seed={7}
      octaves={3}
      amplitude={4}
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
  stepsPerFrame={2}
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
  solidGround
>
  <Emitter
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
      position={[0, 0.7, 0]}
    />

    {/* Blast that pushes the smoke away from the center */}
    <PointForce
      repelStrength={60}
      falloff="quadratic"
      falloffDistance={1.2}
      falloffInnerBound={0.1}
      position={[0, 0.7, 0]}
    />
  </Emitter>
</Simulation>
`;

export const scenes = {
  'Smoke Plume': smokePlume,
  Campfire: campfire,
  Explosion: explosion,
};
