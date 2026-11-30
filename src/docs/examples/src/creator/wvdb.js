import { GridDescriptor, Vector3, floatType, readWVDBHeader, writeWVDBFile } from 'openvdb';
// NOTE The webvdb package does not export its baker. The demo uses the source file of this repository.
import { bakeWVDB } from '../../../../wvdb/bake.js';

// NOTE A dense 8-bit grid (x fastest) seen as an openvdb float grid, for bakeWVDB.
// NOTE Index space has voxel centers at whole numbers, as in OpenVDB.
class DenseGrid extends GridDescriptor {
  constructor({ name, data }, dimensions, min, max) {
    super();
    this.gridName = name;
    this.uniqueName = name;
    this.metadata = { class: { value: 'fog volume' } };
    this.root = { background: 0 };
    this.data = data;
    this.dimensions = dimensions;
    this.min = min;
    this.max = max;
    this.empty = !data.some((value) => value > 0);

    const voxel = dimensions.map((count, axis) => (max[axis] - min[axis]) / count);
    this.transform = {
      applyInverseTransformMap: (world) =>
        world.set(
          (world.x - min[0]) / voxel[0] - 0.5,
          (world.y - min[1]) / voxel[1] - 0.5,
          (world.z - min[2]) / voxel[2] - 0.5,
        ),
    };
  }

  getGridValueType() {
    return floatType;
  }

  isPointData() {
    return false;
  }

  isLevelSet() {
    return false;
  }

  // NOTE bakeWVDB fills an empty grid with the background
  evalActiveVoxelBoundingBox() {
    return this.empty ? null : this.getPreciseWorldBbox();
  }

  getPreciseWorldBbox() {
    return [new Vector3(...this.min), new Vector3(...this.max)];
  }

  // NOTE Nearest voxel. bakeWVDB samples at texel centers.
  getValue(index) {
    const [nx, ny, nz] = this.dimensions;
    const x = Math.min(Math.max(Math.round(index.x), 0), nx - 1);
    const y = Math.min(Math.max(Math.round(index.y), 0), ny - 1);
    const z = Math.min(Math.max(Math.round(index.z), 0), nz - 1);

    return this.data[x + y * nx + z * nx * ny] / 255;
  }
}

// NOTE zlib stream, as the WVDB readers inflate with DecompressionStream('deflate')
const deflate = async (bytes) =>
  new Uint8Array(
    await new Response(
      new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate')),
    ).arrayBuffer(),
  );

// NOTE One frame as WVDB bytes, one fog grid for each { name, data }. resolution: texels on the longest box side.
export const encodeWVDB = async (grids, { dimensions, bbox, resolution, frame }) => {
  const min = [bbox.min.x, bbox.min.y, bbox.min.z];
  const max = [bbox.max.x, bbox.max.y, bbox.max.z];
  const { bytes, header } = bakeWVDB(
    {
      grids: Object.fromEntries(
        grids.map((grid) => [grid.name, new DenseGrid(grid, dimensions, min, max)]),
      ),
    },
    { grids: grids.map(({ name }) => name), resolution, bbox: [min, max] },
    { compress: (chunk) => chunk, source: { generator: 'webvdb creator demo', frame } },
  );

  // NOTE bakeWVDB compresses synchronously. It writes raw chunks, then each chunk is compressed here.
  const { dataStart } = readWVDBHeader(bytes);
  const entries = header.grids
    .flatMap(({ lods }) => lods.flatMap(({ mask, pages }) => (mask ? [mask, ...pages] : pages)))
    .sort((a, b) => a.offset - b.offset);
  const chunks = await Promise.all(
    entries.map(async (entry) => ({
      entry,
      bytes: await deflate(
        bytes.subarray(dataStart + entry.offset, dataStart + entry.offset + entry.length),
      ),
    })),
  );

  return writeWVDBFile(header, chunks);
};
