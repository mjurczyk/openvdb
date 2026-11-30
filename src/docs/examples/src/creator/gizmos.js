import * as Three from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { camera, controls, renderer, scene } from '../main';
import { createColliderGeometry } from './sim/colliderShape';
import { resolveShapeNode } from './sim/graph';

// NOTE Gizmos of the emitter, collider, force and shape nodes, in simulation space (meters).
// NOTE A click selects a node. Its move and rotate handles transform it. A new click on the same place selects the next node.

const colors = {
  emitter: 0xffa040,
  collider: 0xc0c8d4,
  force: 0x40d0ff,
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
};
// NOTE Lengths as fractions of the longest domain side: noise axes, point star, half of the force line
const axisSize = 0.08;
const starSize = 0.045;
const forceLineSize = 0.5;
const ringSegments = 64;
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

export const createNodeGizmos = ({ onTransform }) => {
  const group = new Three.Group();
  const raycaster = new Three.Raycaster();
  const pointer = new Three.Vector2();
  const pickMaterial = new Three.MeshBasicMaterial({ visible: false });
  let graph = null;
  // NOTE { object, type, color, materials, geometries, pickables } of each graph node
  let nodes = [];
  let selected = null;
  let pointerDown = null;

  scene.add(group);

  const disposeNodes = () => {
    nodes.forEach(({ object, materials, geometries }) => {
      object.removeFromParent();
      materials.forEach((material) => material.dispose());
      geometries.forEach((geometry) => geometry.dispose());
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
      pickables: [],
    };

    if (!role) {
      return entry;
    }

    const material = { depthTest: false, depthWrite: false, transparent: true };
    const lineMaterial = new Three.LineBasicMaterial({ ...material, color: entry.color });
    const meshMaterial = new Three.MeshBasicMaterial({ ...material, color: entry.color });
    entry.materials.push(lineMaterial, meshMaterial);

    const glyph = glyphs[node.type];
    const radius = glyph.size * size;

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
      add(new Three.LineSegments(geometry, lineMaterial), geometry, false);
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
    } else if (node.type === 'Emitter: Volume') {
      addLines(edgeLines(new Three.OctahedronGeometry(radius)));
      addPickSphere();
    } else {
      addLines(boxLines(new Three.Vector3().setScalar(radius * 2)));
      addPickSphere();
    }

    return entry;
  };

  // NOTE Shapes have the color of their emitter or collider
  const roleOf = (node, parent) => {
    if (node.type === 'Emitter: Volume') return 'emitter';
    if (node.type === 'Collider') return 'collider';
    if (node.type.startsWith('Force:')) return 'force';
    if (node.type.startsWith('Shape:')) {
      return parent?.type === 'Emitter: Volume' ? 'emitter' : 'collider';
    }
    return null;
  };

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

  const select = (index) => {
    selected = index !== null && transformTypes.includes(nodes[index]?.type) ? index : null;

    nodes.forEach(({ materials, color }, nodeIndex) =>
      materials.forEach((material) =>
        material.color.set(nodeIndex === selected ? colors.selected : color),
      ),
    );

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
    build: (nextGraph, size) => {
      const keep = selected !== null && nextGraph.nodes[selected]?.type === nodes[selected]?.type;
      const parents = parentsOf(nextGraph);

      disposeNodes();
      graph = nextGraph;
      nodes = graph.nodes.map((node, index) =>
        createNode({ ...node, index }, roleOf(node, graph.nodes[parents[index]]), size),
      );
      nodes.forEach(({ object }, index) => {
        (parents[index] === null ? group : nodes[parents[index]].object).add(object);
        placeNode(object, graph.nodes[index]);
      });

      select(keep ? selected : null);
    },

    // NOTE The same nodes with new transforms. The dragged gizmo stays under the pointer.
    update: (nextGraph) => {
      graph = nextGraph;
      nodes.forEach(({ object }, index) => {
        if (index !== selected || !gizmos.some((gizmo) => gizmo.dragging)) {
          placeNode(object, graph.nodes[index]);
        }
      });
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
