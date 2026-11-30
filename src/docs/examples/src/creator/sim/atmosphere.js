// NOTE Moist atmosphere for cloud simulation (WebVDB extension, EmberGen has no moisture).
// NOTE Based on Harris et al. 2003 "Simulation of Cloud Dynamics on Graphics Hardware".

export const GRAVITY = 9.81;
// NOTE Gas constants of dry air and water vapor, J/(kg K)
export const DRY_AIR_GAS_CONSTANT = 287.05;
export const VAPOR_GAS_CONSTANT = 461.5;
// NOTE Specific heat of dry air at constant pressure, J/(kg K)
export const SPECIFIC_HEAT = 1004.5;
// NOTE Latent heat of vaporization, J/kg
export const LATENT_HEAT = 2.501e6;
export const KAPPA = DRY_AIR_GAS_CONSTANT / SPECIFIC_HEAT;
// NOTE Reference pressure of potential temperature, Pa
export const REFERENCE_PRESSURE = 100000;
// NOTE Ratio of the gas constants of dry air and vapor
export const EPSILON = DRY_AIR_GAS_CONSTANT / VAPOR_GAS_CONSTANT;
// NOTE Virtual temperature factor: 1 / EPSILON - 1
export const VIRTUAL_FACTOR = 0.608;
// NOTE Dry adiabatic lapse rate, K/m
export const DRY_ADIABATIC_LAPSE_RATE = GRAVITY / SPECIFIC_HEAT;
// NOTE Effective radius of cloud droplets, m. Sets the extinction of cloud water.
export const DROPLET_EFFECTIVE_RADIUS = 10e-6;
export const WATER_DENSITY = 1000;

// NOTE Saturation vapor pressure over water (Bolton 1980), Pa. Temperature in Kelvin.
export const saturationVaporPressure = (temperature) => {
  const celsius = temperature - 273.15;
  return 611.2 * Math.exp((17.67 * celsius) / (celsius + 243.5));
};

// NOTE Saturation mixing ratio, kg/kg
export const saturationMixingRatio = (temperature, pressure) => {
  const vaporPressure = saturationVaporPressure(temperature);
  return (EPSILON * vaporPressure) / (pressure - vaporPressure);
};

// NOTE Hydrostatic pressure inside a layer with a constant lapse rate
export const layerPressure = (layer, altitude) => {
  const height = altitude - layer.base;
  if (Math.abs(layer.lapseRate) < 1e-9) {
    return (
      layer.pressure * Math.exp((-GRAVITY * height) / (DRY_AIR_GAS_CONSTANT * layer.temperature))
    );
  }
  const temperature = layer.temperature - layer.lapseRate * height;
  return (
    layer.pressure *
    Math.pow(temperature / layer.temperature, GRAVITY / (DRY_AIR_GAS_CONSTANT * layer.lapseRate))
  );
};

export const createAtmosphere = (params) => {
  if (params.inversionAltitude <= params.boundaryLayerTop) {
    throw new Error('Atmosphere: inversionAltitude must be above boundaryLayerTop');
  }

  const ground = {
    base: 0,
    temperature: params.groundTemperature,
    pressure: params.groundPressure,
    lapseRate: DRY_ADIABATIC_LAPSE_RATE,
  };
  const nextLayer = (below, base, lapseRate) => ({
    base,
    temperature: below.temperature - below.lapseRate * (base - below.base),
    pressure: layerPressure(below, base),
    lapseRate,
  });
  const troposphere = nextLayer(ground, params.boundaryLayerTop, params.lapseRate);
  const above = nextLayer(troposphere, params.inversionAltitude, params.lapseRateAbove);

  return {
    layers: [ground, troposphere, above],
    boundaryLayerTop: params.boundaryLayerTop,
    boundaryLayerVapor:
      params.surfaceRelativeHumidity *
      saturationMixingRatio(params.groundTemperature, params.groundPressure),
    relativeHumidityAbove: params.relativeHumidityAbove,
    cloudWaterRange: params.cloudWaterRange,
  };
};

export const layerAt = (atmosphere, altitude) =>
  [...atmosphere.layers].reverse().find((layer) => altitude >= layer.base) ?? atmosphere.layers[0];

export const temperatureAt = (atmosphere, altitude) => {
  const layer = layerAt(atmosphere, altitude);
  return layer.temperature - layer.lapseRate * (altitude - layer.base);
};

export const pressureAt = (atmosphere, altitude) =>
  layerPressure(layerAt(atmosphere, altitude), altitude);

// NOTE Extinction coefficient (1/m) of cloud water: 3 LWC / (2 rho_water r_eff) (Stephens 1978)
export const cloudWaterExtinction = (atmosphere, cloudWater, altitude) => {
  const airDensity =
    pressureAt(atmosphere, altitude) / (DRY_AIR_GAS_CONSTANT * temperatureAt(atmosphere, altitude));
  const liquidWaterContent = cloudWater * airDensity;
  return (3 * liquidWaterContent) / (2 * WATER_DENSITY * DROPLET_EFFECTIVE_RADIUS);
};

// NOTE Ambient air at the center of each voxel layer, 4 floats per layer: potential temperature, Exner function,
// NOTE pressure, vapor mixing ratio. The solver reads it instead of evaluating the profile on the GPU.
export const environmentTable = (atmosphere, layers, bottom, voxelSize) => {
  const data = new Float32Array(layers * 4);
  for (let j = 0; j < layers; j++) {
    const altitude = bottom + (j + 0.5) * voxelSize;
    const temperature = temperatureAt(atmosphere, altitude);
    const pressure = pressureAt(atmosphere, altitude);
    const exner = Math.pow(pressure / REFERENCE_PRESSURE, KAPPA);
    const vapor =
      altitude < atmosphere.boundaryLayerTop
        ? atmosphere.boundaryLayerVapor
        : atmosphere.relativeHumidityAbove * saturationMixingRatio(temperature, pressure);
    data.set([temperature / exner, exner, pressure, vapor], j * 4);
  }
  return data;
};
