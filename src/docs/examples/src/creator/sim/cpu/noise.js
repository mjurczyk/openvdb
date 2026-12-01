const rotl32 = (x, k) => ((x << k) | (x >>> (32 - k))) >>> 0;

const bjfinal = (a, b, c) => {
  c = ((c ^ b) - rotl32(b, 14)) >>> 0;
  a = ((a ^ c) - rotl32(c, 11)) >>> 0;
  b = ((b ^ a) - rotl32(a, 25)) >>> 0;
  c = ((c ^ b) - rotl32(b, 16)) >>> 0;
  a = ((a ^ c) - rotl32(c, 4)) >>> 0;
  b = ((b ^ a) - rotl32(a, 14)) >>> 0;
  c = ((c ^ b) - rotl32(b, 24)) >>> 0;
  return c;
};

const hashInt = (x, y, z) => {
  const seed = (0xdeadbeef + (3 << 2) + 13) >>> 0;
  return bjfinal((seed + x) >>> 0, (seed + y) >>> 0, (seed + z) >>> 0);
};

const gradient = (hash, x, y, z) => {
  const h = hash & 15;
  const u = h < 8 ? x : y;
  const v = h < 4 ? y : h === 12 || h === 14 ? x : z;
  return (h & 1 ? -u : u) + (h & 2 ? -v : v);
};

const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);

const corner = (X, Y, Z, x, y, z, out, weight) => {
  const h = hashInt(X, Y, Z);
  out[0] += weight * gradient(h & 0xff, x, y, z);
  out[1] += weight * gradient((h >>> 8) & 0xff, x, y, z);
  out[2] += weight * gradient((h >>> 16) & 0xff, x, y, z);
};

const perlin = (px, py, pz, out) => {
  const X = Math.floor(px);
  const Y = Math.floor(py);
  const Z = Math.floor(pz);
  const fx = px - X;
  const fy = py - Y;
  const fz = pz - Z;
  const u = fade(fx);
  const v = fade(fy);
  const w = fade(fz);
  const sum = [0, 0, 0];

  for (let k = 0; k < 8; k++) {
    const dx = k & 1;
    const dy = (k >> 1) & 1;
    const dz = (k >> 2) & 1;
    const weight = (dx ? u : 1 - u) * (dy ? v : 1 - v) * (dz ? w : 1 - w);
    corner(X + dx, Y + dy, Z + dz, fx - dx, fy - dy, fz - dz, sum, weight);
  }

  out[0] += sum[0] * 0.982;
  out[1] += sum[1] * 0.982;
  out[2] += sum[2] * 0.982;
};

export const fractalNoiseVec3 = (x, y, z, octaves, lacunarity = 2, diminish = 0.5) => {
  const result = [0, 0, 0];
  const octave = [0, 0, 0];
  let amplitude = 1;

  for (let i = 0; i < octaves; i++) {
    octave[0] = octave[1] = octave[2] = 0;
    perlin(x, y, z, octave);
    result[0] += amplitude * octave[0];
    result[1] += amplitude * octave[1];
    result[2] += amplitude * octave[2];
    amplitude *= diminish;
    x *= lacunarity;
    y *= lacunarity;
    z *= lacunarity;
  }

  return result;
};
