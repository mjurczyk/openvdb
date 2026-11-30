import { Box3, Matrix4, Vector3 } from 'three';

// NOTE Approximate collider of a model: boxes that fill the model voxels.
// NOTE The model triangles go into a coarse grid. The inside of closed surfaces is solid too.

// NOTE Grid cells on the longest side of the first try. Each next try has fewer cells.
const START_RESOLUTION = 24;
const RESOLUTION_STEP = 0.75;
// NOTE Largest count of grid boxes before the join. The join tests each pair of boxes.
const MAX_GRID_BOXES = 256;
// NOTE The solver tests each voxel against each box, and each box is a line of the composition
export const MAX_COLLIDER_BOXES = 16;

// NOTE Triangle corners of all meshes in object space, 9 numbers for each triangle
export const modelTriangles = (object) => {
  const values = [];
  const toObject = new Matrix4();
  const matrix = new Matrix4();
  const instance = new Matrix4();
  const point = new Vector3();

  object.updateMatrixWorld(true);
  toObject.copy(object.matrixWorld).invert();

  object.traverse((mesh) => {
    const position = mesh.isMesh ? mesh.geometry?.attributes.position : null;

    if (!position) {
      return;
    }

    const index = mesh.geometry.index;
    const count = index ? index.count : position.count;
    const start = mesh.geometry.drawRange.start;
    const end = Math.min(count, start + mesh.geometry.drawRange.count);
    const base = toObject.clone().multiply(mesh.matrixWorld);

    for (let each = 0; each < (mesh.isInstancedMesh ? mesh.count : 1); each++) {
      matrix.copy(base);

      if (mesh.isInstancedMesh) {
        mesh.getMatrixAt(each, instance);
        matrix.multiply(instance);
      }

      for (let corner = start; corner + 2 < end; corner += 3) {
        for (let k = 0; k < 3; k++) {
          const vertex = index ? index.getX(corner + k) : corner + k;
          point.fromBufferAttribute(position, vertex).applyMatrix4(matrix);
          values.push(point.x, point.y, point.z);
        }
      }
    }
  });

  return new Float32Array(values);
};

// NOTE 1 in each cell that a triangle touches. Triangles are sampled at half a cell.
const markSurface = (triangles, grid) => {
  const { cells, dims, origin, cell } = grid;
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const ab = new Vector3();
  const ac = new Vector3();
  const point = new Vector3();

  const mark = (p) => {
    // NOTE Index 0 and dims - 1 are the empty border of the flood fill
    const x = Math.min(Math.max(Math.floor((p.x - origin.x) / cell), 0), dims[0] - 3) + 1;
    const y = Math.min(Math.max(Math.floor((p.y - origin.y) / cell), 0), dims[1] - 3) + 1;
    const z = Math.min(Math.max(Math.floor((p.z - origin.z) / cell), 0), dims[2] - 3) + 1;
    cells[x + dims[0] * (y + dims[1] * z)] = 1;
  };

  for (let t = 0; t < triangles.length; t += 9) {
    a.fromArray(triangles, t);
    b.fromArray(triangles, t + 3);
    c.fromArray(triangles, t + 6);
    ab.subVectors(b, a);
    ac.subVectors(c, a);

    const longest = Math.max(ab.length(), ac.length(), b.distanceTo(c));
    const steps = Math.max(1, Math.ceil(longest / (cell * 0.5)));

    for (let i = 0; i <= steps; i++) {
      for (let j = 0; i + j <= steps; j++) {
        mark(point.copy(a).addScaledVector(ab, i / steps).addScaledVector(ac, j / steps));
      }
    }
  }
};

// NOTE Cells that the outside cannot reach become 1: the inside of closed surfaces
const fillInside = ({ cells, dims }) => {
  const [nx, ny, nz] = dims;
  const outside = new Uint8Array(cells.length);
  const stack = [0];
  outside[0] = 1;

  while (stack.length > 0) {
    const index = stack.pop();
    const x = index % nx;
    const y = Math.floor(index / nx) % ny;
    const z = Math.floor(index / (nx * ny));
    const next = [
      x > 0 ? index - 1 : -1,
      x < nx - 1 ? index + 1 : -1,
      y > 0 ? index - nx : -1,
      y < ny - 1 ? index + nx : -1,
      z > 0 ? index - nx * ny : -1,
      z < nz - 1 ? index + nx * ny : -1,
    ];

    next.forEach((neighbor) => {
      if (neighbor !== -1 && !outside[neighbor] && !cells[neighbor]) {
        outside[neighbor] = 1;
        stack.push(neighbor);
      }
    });
  }

  outside.forEach((isOutside, index) => {
    if (!isOutside) cells[index] = 1;
  });
};

// NOTE Greedy merge: each box grows along x, then y, then z while all its cells are solid
const mergeBoxes = ({ cells, dims, origin, cell }) => {
  const [nx, ny, nz] = dims;
  const used = new Uint8Array(cells.length);
  const at = (x, y, z) => x + nx * (y + ny * z);
  const free = (x, y, z) => cells[at(x, y, z)] && !used[at(x, y, z)];
  const boxes = [];

  for (let z = 1; z < nz - 1; z++) {
    for (let y = 1; y < ny - 1; y++) {
      for (let x = 1; x < nx - 1; x++) {
        if (!free(x, y, z)) continue;

        let x1 = x + 1;
        while (x1 < nx - 1 && free(x1, y, z)) x1++;

        const rowFree = (yy, zz) => {
          for (let xx = x; xx < x1; xx++) if (!free(xx, yy, zz)) return false;
          return true;
        };

        let y1 = y + 1;
        while (y1 < ny - 1 && rowFree(y1, z)) y1++;

        const layerFree = (zz) => {
          for (let yy = y; yy < y1; yy++) if (!rowFree(yy, zz)) return false;
          return true;
        };

        let z1 = z + 1;
        while (z1 < nz - 1 && layerFree(z1)) z1++;

        for (let zz = z; zz < z1; zz++) {
          for (let yy = y; yy < y1; yy++) {
            for (let xx = x; xx < x1; xx++) used[at(xx, yy, zz)] = 1;
          }
        }

        // NOTE [min x, y, z, max x, y, z]
        boxes.push(
          [x - 1, y - 1, z - 1, x1 - 1, y1 - 1, z1 - 1].map(
            (value, axis) => origin.getComponent(axis % 3) + value * cell,
          ),
        );
      }
    }
  }

  return boxes;
};

const voxelBoxes = (triangles, bounds, resolution) => {
  const size = bounds.getSize(new Vector3());
  const cell = Math.max(size.x, size.y, size.z) / resolution;
  // NOTE One empty border cell on each side
  const dims = [size.x, size.y, size.z].map((side) => Math.max(1, Math.ceil(side / cell)) + 2);
  const cells = new Uint8Array(dims[0] * dims[1] * dims[2]);
  const grid = { cells, dims, origin: bounds.min, cell };

  markSurface(triangles, grid);
  fillInside(grid);

  return mergeBoxes(grid);
};

const volumeOf = (box) => (box[3] - box[0]) * (box[4] - box[1]) * (box[5] - box[2]);

const unionOf = (a, b) => a.map((value, axis) => (axis < 3 ? Math.min : Math.max)(value, b[axis]));

// NOTE Joins the two boxes whose union adds the least volume, until limit boxes stay
const joinBoxes = (boxes, limit) => {
  const list = boxes.map((box) => ({ box, volume: volumeOf(box) }));

  while (list.length > limit) {
    let best = { cost: Infinity, i: 0, j: 1 };

    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const cost = volumeOf(unionOf(list[i].box, list[j].box)) - list[i].volume - list[j].volume;
        if (cost < best.cost) best = { cost, i, j };
      }
    }

    const box = unionOf(list[best.i].box, list[best.j].box);
    list.splice(best.j, 1);
    list[best.i] = { box, volume: volumeOf(box) };
  }

  return list.map(({ box }) => box);
};

// NOTE Boxes { center, size } in the space of the triangles, at most MAX_COLLIDER_BOXES. No triangles: no boxes.
export const fitColliderBoxes = (triangles) => {
  const bounds = new Box3();
  const point = new Vector3();

  for (let t = 0; t < triangles.length; t += 3) {
    bounds.expandByPoint(point.fromArray(triangles, t));
  }

  const size = bounds.getSize(new Vector3());

  if (bounds.isEmpty() || Math.max(size.x, size.y, size.z) <= 0) {
    return [];
  }

  let resolution = START_RESOLUTION;
  let boxes = voxelBoxes(triangles, bounds, resolution);

  while (boxes.length > MAX_GRID_BOXES && resolution > 2) {
    resolution = Math.max(2, Math.floor(resolution * RESOLUTION_STEP));
    boxes = voxelBoxes(triangles, bounds, resolution);
  }

  return joinBoxes(boxes, MAX_COLLIDER_BOXES).map((box) => {
    const min = new Vector3().fromArray(box);
    const max = new Vector3().fromArray(box, 3);
    return { center: min.clone().add(max).multiplyScalar(0.5), size: max.sub(min) };
  });
};
