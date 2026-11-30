import { clamp, floor, int, ivec3, mix, uint, vec3 } from 'three/tsl';

// NOTE Index math and trilinear sampling of one dense grid. Positions are voxel-center coordinates.
export const createGrid = (nx, ny, nz) => {
  const maxCell = ivec3(nx - 1, ny - 1, nz - 1);

  const cellOf = (index) => {
    const i = int(index);
    return ivec3(i.mod(nx), i.div(nx).mod(ny), i.div(nx * ny));
  };
  const indexOf = (cell) => uint(cell.x.add(cell.y.mul(nx)).add(cell.z.mul(nx * ny)));
  // NOTE TSL types allow clamp on float vectors only. Whole voxel values stay exact in float.
  const clampedIndex = (cell) => indexOf(ivec3(clamp(vec3(cell), vec3(0), vec3(maxCell))));
  const isInside = (cell) =>
    cell.x
      .greaterThanEqual(0)
      .and(cell.y.greaterThanEqual(0))
      .and(cell.z.greaterThanEqual(0))
      .and(cell.x.lessThan(nx))
      .and(cell.y.lessThan(ny))
      .and(cell.z.lessThan(nz));

  // NOTE The 8 voxels around a position, x fastest, then y, then z. Positions outside clamp to the edge voxels.
  const cornersVec4 = (buffer, position) => {
    const p = clamp(position, vec3(0), vec3(maxCell));
    const base = ivec3(floor(p));
    const t = p.sub(vec3(base));
    const values = [0, 1, 2, 3, 4, 5, 6, 7].map((k) =>
      buffer.element(clampedIndex(base.add(ivec3(k & 1, (k >> 1) & 1, (k >> 2) & 1)))),
    );
    return { base, t, values };
  };

  const trilinearVec4 = (values, t) => {
    const x00 = mix(values[0], values[1], t.x);
    const x10 = mix(values[2], values[3], t.x);
    const x01 = mix(values[4], values[5], t.x);
    const x11 = mix(values[6], values[7], t.x);
    return mix(mix(x00, x10, t.y), mix(x01, x11, t.y), t.z);
  };

  const sampleVec4 = (buffer, position) => {
    const { values, t } = cornersVec4(buffer, position);
    return trilinearVec4(values, t);
  };

  const sampleFloat = (buffer, position) => {
    const p = clamp(position, vec3(0), vec3(maxCell));
    const base = ivec3(floor(p));
    const t = p.sub(vec3(base));
    const at = (x, y, z) => buffer.element(clampedIndex(base.add(ivec3(x, y, z))));
    const x00 = mix(at(0, 0, 0), at(1, 0, 0), t.x);
    const x10 = mix(at(0, 1, 0), at(1, 1, 0), t.x);
    const x01 = mix(at(0, 0, 1), at(1, 0, 1), t.x);
    const x11 = mix(at(0, 1, 1), at(1, 1, 1), t.x);
    return mix(mix(x00, x10, t.y), mix(x01, x11, t.y), t.z);
  };

  return {
    nx,
    ny,
    nz,
    count: nx * ny * nz,
    maxCell,
    cellOf,
    indexOf,
    clampedIndex,
    isInside,
    cornersVec4,
    trilinearVec4,
    sampleVec4,
    sampleFloat,
  };
};
