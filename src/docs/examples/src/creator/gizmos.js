import * as Three from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { camera, controls, renderer, scene } from '../main';
import { createColliderGeometry } from './sim/colliderShape';
import { resolveShapeNode } from './sim/graph';

// NOTE Gizmos of the emitter, collider, force, shape and file nodes, in simulation space (meters).
// NOTE A click selects a node. Its move and rotate handles transform it. A new click on the same place selects the next node.

const colors = {
  emitter: 0xffa040,
  collider: 0xc0c8d4,
  force: 0x40d0ff,
  model: 0xff70d0,
  volume: 0x9cff5a,
  // NOTE Same as the active handle color
  selected: 0xffff00,
};
// NOTE After the volume (FrameVolume render order 1000000), without depth test: the gizmos show through the smoke
const renderOrder = 2000000;
// NOTE Glyph at the origin of each node type. size is a fraction of the longest domain side.
// NOTE Each type has another glyph and size, so gizmos at the same place nest. Smaller glyphs draw on top.
const glyphs = {
  // NOTE Wire cube, size is half its side
  Collider: { size: 0.07, order: 0 },
  // NOTE Wire octahedron, inside the collider cube
  'Emitter: Volume': { size: 0.055, order: 1 },
  // NOTE Three wire rings, inside the emitter octahedron
  'Force: Noise': { size: 0.03, order: 2 },
  // NOTE Wire ring around the force line
  'Force: Line': { size: 0.02, order: 3 },
  // NOTE Solid octahedron
  'Force: Point': { size: 0.013, order: 4 },
  // NOTE Solid sphere, inside the point octahedron
  'Shape: Primitive': { size: 0.007, order: 5 },
  'Shape: Burst': { size: 0.007, order: 5 },
  // NOTE Wire tetrahedron, larger than the collider cube
  'File: Model': { size: 0.13, order: -1 },
  // NOTE Three wire squares, larger than the collider cube
  'File: Volume': { size: 0.13, order: -1 },
};
// NOTE Each file node has a larger glyph than the file nodes before it, and its name label higher.
// NOTE Files at the same place stay apart.
const fileGlyphStep = 0.03;
// NOTE Height of the file name label, as a fraction of the longest domain side
const labelSize = 0.03;
// NOTE Lengths as fractions of the longest domain side: noise axes, point star, half of the force line
const axisSize = 0.08;
const starSize = 0.045;
const forceLineSize = 0.5;
const ringSegments = 64;
// NOTE A collider that ignores collisions and its shapes: dashed lines, faded solid glyphs.
// NOTE Dash and gap are fractions of the longest domain side.
const dashSize = 0.01;
const offOpacity = 0.4;
// NOTE A pointer that moves more pixels than this between down and up is a camera drag, not a click
const clickDistance = 4;

// NOTE Move arrows inside, rotate rings outside, as in transform mode (utils/transform.js)
const gizmoModes = [
  { mode: 'translate', size: 1.0 },
  { mode: 'rotate', size: 1.5 },
];

const transformTypes = [
  'Emitter: Volume',
  'Collider',
  'Shape: Primitive',
  'Shape: Burst',
  'Force: Line',
  'Force: Noise',
  'Force: Point',
  'File: Model',
  'File: Volume',
];
// NOTE Force: Point has a position only
const canRotate = (type) => type !== 'Force: Point';

// NOTE Ellipse in the plane of axes a and b, as line segment points
const ring = (radii, a, b, offset = new Three.Vector3()) =>
  Array.from({ length: ringSegments * 2 }, (_, index) => {
    const angle = (Math.ceil(index / 2) / ringSegments) * Math.PI * 2;
    const point = offset.clone();
    point[a] += Math.cos(angle) * radii[a];
    point[b] += Math.sin(angle) * radii[b];
    return point;
  });

const ellipsoidLines = (radii) => [
  ...ring(radii, 'x', 'y'),
  ...ring(radii, 'y', 'z'),
  ...ring(radii, 'x', 'z'),
];

// NOTE Hard edges of a geometry, as line segment points. The geometry is disposed.
const edgeLines = (geometry) => {
  const edges = new Three.EdgesGeometry(geometry);
  const points = [];

  for (let index = 0; index < edges.attributes.position.count; index++) {
    points.push(new Three.Vector3().fromBufferAttribute(edges.attributes.position, index));
  }

  geometry.dispose();
  edges.dispose();

  return points;
};

const boxLines = (size) => edgeLines(new Three.BoxGeometry(size.x, size.y, size.z));

// NOTE Square in the plane of axes a and b, as line segment points
const squareLines = (half, a, b) => {
  const corners = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([u, v]) => {
    const point = new Three.Vector3();
    point[a] = u * half;
    point[b] = v * half;
    return point;
  });

  return corners.flatMap((corner, index) => [corner, corners[(index + 1) % corners.length]]);
};

// NOTE Text on a canvas texture. The label shows the file name of a file node.
const createLabelTexture = (text) => {
  const fontSize = 48;
  const font = `${fontSize}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');

  context.font = font;
  canvas.width = Math.ceil(context.measureText(text).width) + fontSize / 2;
  canvas.height = Math.round(fontSize * 1.4);
  // NOTE A new canvas size clears the font
  context.font = font;
  context.textBaseline = 'middle';
  context.fillStyle = 'rgba(0, 0, 0, 0.55)';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#ffffff';
  context.fillText(text, fontSize / 4, canvas.height / 2);

  const texture = new Three.CanvasTexture(canvas);
  texture.colorSpace = Three.SRGBColorSpace;

  return texture;
};

const cylinderLines = (radius, height) => {
  const radii = new Three.Vector3(radius, 0, radius);
  const sides = [0, 1, 2, 3].flatMap((side) => {
    const angle = (side / 4) * Math.PI * 2;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    return [new Three.Vector3(x, -height / 2, z), new Three.Vector3(x, height / 2, z)];
  });

  return [
    ...ring(radii, 'x', 'z', new Three.Vector3(0, -height / 2, 0)),
    ...ring(radii, 'x', 'z', new Three.Vector3(0, height / 2, 0)),
    ...sides,
  ];
};

// NOTE Outline of a shape in shape space. A burst shows the spawn area of its spheres.
const shapeLines = (shape) => {
  if (shape.type === 'burst') {
    const { area } = shape.burst;
    return area.shape === 'box'
      ? boxLines(area.size)
      : ellipsoidLines(area.size.clone().multiplyScalar(0.5));
  }

  if (shape.type === 'box') return boxLines(shape.size);
  if (shape.type === 'cylinder') return cylinderLines(shape.radius, shape.height);
  if (shape.type === 'ellipsoid') return ellipsoidLines(shape.radius);

  return ellipsoidLines(new Three.Vector3().setScalar(shape.radius));
};

// NOTE Lines from the node origin along its axes: the node rotation
const axisLines = (length) =>
  ['x', 'y', 'z'].flatMap((axis) => {
    const end = new Three.Vector3();
    end[axis] = length;
    return [new Three.Vector3(), end];
  });

// NOTE Lines through the node origin on all axes: a point
const starLines = (length) =>
  ['x', 'y', 'z'].flatMap((axis) => {
    const start = new Three.Vector3();
    const end = new Three.Vector3();
    start[axis] = -length;
    end[axis] = length;
    return [start, end];
  });

// NOTE Parent node of each node: the element that the node is in
const parentsOf = (graph) => {
  const indices = new Map(graph.nodes.map((node, index) => [node.id, index]));
  const parents = graph.nodes.map(() => null);

  graph.connections.forEach(({ from, to, pin }) => {
    if (pin === 'simulation') {
      parents[indices.get(to)] = indices.get(from);
    } else {
      parents[indices.get(from)] = indices.get(to);
    }
  });

  return parents;
};

// NOTE The node params are the local transform of the gizmo. The gizmo of a parent moves its children.
const placeNode = (object, node) => {
  if (!transformTypes.includes(node.type)) {
    return;
  }

  const { position = [0, 0, 0], rotation = [0, 0, 0] } = node.params;

  object.position.fromArray(position);
  object.rotation.set(...rotation.map((degrees) => Three.MathUtils.degToRad(degrees)), 'XYZ');
};

// NOTE The collider node of a node: the node itself, or the collider of a shape. null for other nodes.
export const colliderIndexOf = (graph, index) => {
  const node = graph?.nodes[index];

  if (node?.type === 'Collider') {
    return index;
  }

  const connection = graph?.connections.find(
    ({ from, pin }) => pin === 'shapes' && from === node?.id,
  );
  const parent = graph?.nodes.findIndex(({ id }) => id === connection?.to) ?? -1;

  return graph?.nodes[parent]?.type === 'Collider' ? parent : null;
};

// NOTE onSelect gets the index of the selected node, or null
export const createNodeGizmos = ({ onTransform, onSelect = () => {} }) => {
  const group = new Three.Group();
  const raycaster = new Three.Raycaster();
  const pointer = new Three.Vector2();
  const pickMaterial = new Three.MeshBasicMaterial({ visible: false });
  let graph = null;
  // NOTE { object, type, color, materials, geometries, textures, pickables, outline, lines, fill, dashed }
  // NOTE of each graph node
  let nodes = [];
  let selected = null;
  let pointerDown = null;

  scene.add(group);

  const disposeNodes = () => {
    nodes.forEach(({ object, materials, geometries, textures, outline }) => {
      object.removeFromParent();
      materials.forEach((material) => material.dispose());
      geometries.forEach((geometry) => geometry.dispose());
      textures.forEach((texture) => texture.dispose());
      outline?.geometries.forEach((geometry) => geometry.dispose());
    });

    nodes = [];
  };

  const createNode = (node, role, size) => {
    const object = new Three.Object3D();
    const entry = {
      object,
      type: node.type,
      color: colors[role],
      materials: [],
      geometries: [],
      textures: [],
      pickables: [],
      // NOTE File nodes: { objects, geometries, box } of the content box
      outline: null,
      // NOTE Line segments of the glyph. They use the dashed material when the collider ignores collisions.
      lines: [],
      // NOTE Collider glyphs: material of the solid glyphs, and of the dashed lines
      fill: null,
      dashed: null,
    };

    if (!role) {
      return entry;
    }

    const material = { depthTest: false, depthWrite: false, transparent: true };
    const lineMaterial = new Three.LineBasicMaterial({ ...material, color: entry.color });
    const meshMaterial = new Three.MeshBasicMaterial({ ...material, color: entry.color });
    entry.materials.push(lineMaterial, meshMaterial);

    if (role === 'collider') {
      entry.fill = meshMaterial;
      entry.dashed = new Three.LineDashedMaterial({
        ...material,
        color: entry.color,
        dashSize: dashSize * size,
        gapSize: dashSize * size,
      });
      entry.materials.push(entry.dashed);
    }

    const glyph = glyphs[node.type];
    const radius = (glyph.size + fileGlyphStep * (node.fileIndex ?? 0)) * size;

    const add = (child, geometry, isPickable = true) => {
      child.renderOrder = renderOrder + glyph.order;
      object.add(child);
      entry.geometries.push(geometry);

      if (isPickable) {
        child.userData.nodeIndex = node.index;
        entry.pickables.push(child);
      }
    };

    const addLines = (points) => {
      const geometry = new Three.BufferGeometry().setFromPoints(points);
      const lines = new Three.LineSegments(geometry, lineMaterial);
      add(lines, geometry, false);
      // NOTE The dashed material reads the line distances
      entry.lines.push(lines.computeLineDistances());
    };

    const addMesh = (geometry, isVisible = true) => {
      const mesh = new Three.Mesh(geometry, isVisible ? meshMaterial : pickMaterial);
      add(mesh, geometry);
      return mesh;
    };

    // NOTE A click in the glyph of a wire gizmo selects it
    const addPickSphere = () => addMesh(new Three.SphereGeometry(radius, 16, 8), false);

    if (node.type === 'Shape: Primitive' || node.type === 'Shape: Burst') {
      const shape = resolveShapeNode(node);
      addMesh(new Three.SphereGeometry(radius, 16, 8));
      addLines(shapeLines(shape));

      // NOTE A click inside the shape selects it
      const pick = addMesh(createColliderGeometry(shape), false);
      if (shape.type === 'ellipsoid') pick.scale.copy(shape.radius);
    } else if (node.type === 'Force: Point') {
      addMesh(new Three.OctahedronGeometry(radius));
      addLines(starLines(starSize * size));
    } else if (node.type === 'Force: Line') {
      // NOTE The line of the force along the node Y axis. The cone shows the push direction.
      const length = forceLineSize * size;
      addLines([
        new Three.Vector3(0, -length, 0),
        new Three.Vector3(0, length, 0),
        ...ring(new Three.Vector3(radius, 0, radius), 'x', 'z'),
      ]);
      addPickSphere();
      addMesh(new Three.ConeGeometry(radius * 0.6, radius * 2, 16)).position.y = length;
    } else if (node.type === 'Force: Noise') {
      // NOTE The axes show the rotation of the noise field
      addLines([
        ...ellipsoidLines(new Three.Vector3().setScalar(radius)),
        ...axisLines(axisSize * size),
      ]);
      addPickSphere();
    } else if (node.type === 'File: Model' || node.type === 'File: Volume') {
      addLines(
        node.type === 'File: Model'
          ? edgeLines(new Three.TetrahedronGeometry(radius))
          : [
              ...squareLines(radius * 0.8, 'x', 'y'),
              ...squareLines(radius * 0.8, 'y', 'z'),
              ...squareLines(radius * 0.8, 'x', 'z'),
            ],
      );
      addPickSphere();

      // NOTE The file name above the glyph. Its color follows the selection, as the glyph.
      const texture = createLabelTexture(node.params.file);
      const spriteMaterial = new Three.SpriteMaterial({
        ...material,
        map: texture,
        color: entry.color,
      });
      const label = new Three.Sprite(spriteMaterial);
      const height = labelSize * size;
      label.center.set(0.5, 0);
      label.scale.set((height * texture.image.width) / texture.image.height, height, 1);
      label.position.y = radius * 1.1;
      label.renderOrder = renderOrder + glyph.order;
      object.add(label);
      entry.materials.push(spriteMaterial);
      entry.textures.push(texture);
    } else if (node.type === 'Emitter: Volume') {
      addLines(edgeLines(new Three.OctahedronGeometry(radius)));
      addPickSphere();
    } else {
      addLines(boxLines(new Three.Vector3().setScalar(radius * 2)));
      addPickSphere();
    }

    return entry;
  };

  // NOTE Outline of the file content box (node space). A click inside the box selects the file node.
  const setOutline = (entry, index, box) => {
    const { outline } = entry;

    if (outline?.box?.equals(box) || (!outline && !box)) {
      return;
    }

    if (outline) {
      outline.objects.forEach((child) => child.removeFromParent());
      outline.geometries.forEach((geometry) => geometry.dispose());
      entry.pickables = entry.pickables.filter((child) => !outline.objects.includes(child));
      entry.outline = null;
    }

    if (!box) {
      return;
    }

    const glyph = glyphs[entry.type];
    const size = box.getSize(new Three.Vector3());
    const center = box.getCenter(new Three.Vector3());
    const lineGeometry = new Three.BufferGeometry().setFromPoints(boxLines(size));
    const pickGeometry = new Three.BoxGeometry(size.x, size.y, size.z);
    const lines = new Three.LineSegments(lineGeometry, entry.materials[0]);
    const pick = new Three.Mesh(pickGeometry, pickMaterial);

    [lines, pick].forEach((child) => {
      child.position.copy(center);
      child.renderOrder = renderOrder + glyph.order;
      entry.object.add(child);
    });
    pick.userData.nodeIndex = index;
    entry.pickables.push(pick);
    entry.outline = {
      objects: [lines, pick],
      geometries: [lineGeometry, pickGeometry],
      box: box.clone(),
    };
  };

  // NOTE Shapes have the color of their emitter or collider
  const roleOf = (node, parent) => {
    if (node.type === 'Emitter: Volume') return 'emitter';
    if (node.type === 'Collider') return 'collider';
    if (node.type.startsWith('Force:')) return 'force';
    if (node.type === 'File: Model') return 'model';
    if (node.type === 'File: Volume') return 'volume';
    if (node.type.startsWith('Shape:')) {
      return parent?.type === 'Emitter: Volume' ? 'emitter' : 'collider';
    }
    return null;
  };

  // NOTE Content box of each file node by node index, null while the file loads
  const setBounds = (bounds) =>
    nodes.forEach((entry, index) => {
      if (entry.type.startsWith('File:') && entry.materials.length > 0) {
        setOutline(entry, index, bounds[index] ?? null);
      }
    });

  const gizmos = gizmoModes.map(({ mode, size }) => {
    const gizmo = new TransformControls(camera, renderer.domElement);

    gizmo.setMode(mode);
    gizmo.setSize(size);
    // NOTE No plane handles, and no helper lines along the drag axis. Same look as transform mode.
    gizmo.showXY = false;
    gizmo.showYZ = false;
    gizmo.showXZ = false;
    Object.values(gizmo._gizmo.helper).forEach((helper) => {
      helper.traverse((child) => {
        if (child.material) {
          child.material.visible = false;
        }
      });
    });
    gizmo.setColors(0xff6666, 0x66ff66, 0x6666ff, colors.selected);
    scene.add(gizmo.getHelper());

    return gizmo;
  });

  const readTransform = (object, type) => ({
    position: object.position.toArray(),
    ...(canRotate(type)
      ? {
          rotation: [object.rotation.x, object.rotation.y, object.rotation.z].map((radians) =>
            Three.MathUtils.radToDeg(radians),
          ),
        }
      : {}),
  });

  // NOTE A drag on one gizmo stops the other one and the camera until the pointer is up
  gizmos.forEach((gizmo) => {
    gizmo.addEventListener('dragging-changed', () => {
      controls.enabled = !gizmos.some((each) => each.dragging);
    });
    gizmo.addEventListener('mouseDown', () => {
      gizmos.filter((other) => other !== gizmo).forEach((other) => (other.enabled = false));
    });
    gizmo.addEventListener('mouseUp', () => {
      gizmos.forEach((other) => (other.enabled = true));

      // NOTE The text has rounded values. The gizmo goes to them.
      if (selected !== null) {
        placeNode(nodes[selected].object, graph.nodes[selected]);
      }
    });
    gizmo.addEventListener('objectChange', () => {
      const { object, type } = nodes[selected];
      onTransform(selected, type, readTransform(object, type));
    });
  });

  // NOTE Only one gizmo shows a hovered handle: the move gizmo wins where the handles overlap
  const onPointerHover = () => {
    gizmos.forEach((gizmo, index) => {
      if (!gizmo.dragging && gizmos.slice(0, index).some((other) => other.axis !== null)) {
        gizmo.axis = null;
      }
    });
  };

  // NOTE A collider with ignoreCollisions, and its shapes, show that they do not block the flow
  const updateCollision = () =>
    nodes.forEach((entry, index) => {
      if (!entry.dashed) return;

      const collider = graph.nodes[colliderIndexOf(graph, index)];
      const isOff = collider?.params.ignoreCollisions === true;

      entry.lines.forEach((lines) => {
        lines.material = isOff ? entry.dashed : entry.materials[0];
      });
      entry.fill.opacity = isOff ? offOpacity : 1;
    });

  const select = (index) => {
    selected = index !== null && transformTypes.includes(nodes[index]?.type) ? index : null;

    nodes.forEach(({ materials, color }, nodeIndex) =>
      materials.forEach((material) =>
        material.color.set(nodeIndex === selected ? colors.selected : color),
      ),
    );

    onSelect(selected);

    gizmos.forEach((gizmo) => {
      const { object, type } = nodes[selected] ?? {};

      if (object && (gizmo.mode === 'translate' || canRotate(type))) {
        gizmo.attach(object);
      } else {
        gizmo.detach();
      }
    });
  };

  // NOTE The gizmos run their pointer listeners first. A pointer on a handle is a drag, not a selection.
  const onPointerDown = (event) => {
    pointerDown =
      event.button === 0 && !gizmos.some((gizmo) => gizmo.axis !== null || gizmo.dragging)
        ? { x: event.clientX, y: event.clientY }
        : null;
  };

  const onPointerUp = (event) => {
    if (
      !pointerDown ||
      event.button !== 0 ||
      Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y) > clickDistance
    ) {
      pointerDown = null;
      return;
    }

    pointerDown = null;

    const rect = renderer.domElement.getBoundingClientRect();
    pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(pointer, camera);

    const pickables = nodes.flatMap((node) => node.pickables);
    const hits = [
      ...new Set(
        raycaster.intersectObjects(pickables, false).map((hit) => hit.object.userData.nodeIndex),
      ),
    ];

    select(hits.length > 0 ? hits[(hits.indexOf(selected) + 1) % hits.length] : null);
  };

  // NOTE Added after the gizmo listeners, so they run after the hover tests of the gizmos
  renderer.domElement.addEventListener('pointermove', onPointerHover);
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointerup', onPointerUp);

  return {
    group,
    select,

    // NOTE New gizmos for a new graph. size is the longest domain side in meters. The selection stays on the same node.
    // NOTE bounds: content box of each file node by node index (setBounds)
    build: (nextGraph, size, bounds = []) => {
      const keep = selected !== null && nextGraph.nodes[selected]?.type === nodes[selected]?.type;
      const parents = parentsOf(nextGraph);

      disposeNodes();
      graph = nextGraph;
      let fileIndex = 0;
      nodes = graph.nodes.map((node, index) =>
        createNode(
          { ...node, index, fileIndex: node.type.startsWith('File:') ? fileIndex++ : 0 },
          roleOf(node, graph.nodes[parents[index]]),
          size,
        ),
      );
      nodes.forEach(({ object }, index) => {
        (parents[index] === null ? group : nodes[parents[index]].object).add(object);
        placeNode(object, graph.nodes[index]);
      });

      setBounds(bounds);
      updateCollision();
      select(keep ? selected : null);
    },

    setBounds,

    // NOTE The same nodes with new transforms or collider collision. The dragged gizmo stays under the pointer.
    update: (nextGraph) => {
      graph = nextGraph;
      nodes.forEach(({ object }, index) => {
        if (index !== selected || !gizmos.some((gizmo) => gizmo.dragging)) {
          placeNode(object, graph.nodes[index]);
        }
      });
      updateCollision();
    },

    dispose: () => {
      renderer.domElement.removeEventListener('pointermove', onPointerHover);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);

      gizmos.forEach((gizmo) => {
        gizmo.detach();
        gizmo.getHelper().removeFromParent();
        gizmo.dispose();
      });

      disposeNodes();
      pickMaterial.dispose();
      group.removeFromParent();
      controls.enabled = true;
    },
  };
};
