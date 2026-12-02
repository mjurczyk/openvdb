import * as Three from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { camera, controls, renderer, scene } from '../main';
import { createColliderGeometry } from './sim/colliderShape';
import { resolveShapeNode } from './sim/graph';

const colors = {
  emitter: 0xffa040,
  collider: 0xc0c8d4,
  force: 0x40d0ff,
  model: 0xff70d0,
  volume: 0x9cff5a,
  selected: 0xffff00,
};
const renderOrder = 2000000;
const glyphs = {
  Collider: { size: 0.07, order: 0 },
  'Emitter: Volume': { size: 0.055, order: 1 },
  'Force: Noise': { size: 0.03, order: 2 },
  'Force: Line': { size: 0.02, order: 3 },
  'Force: Point': { size: 0.013, order: 4 },
  'Shape: Primitive': { size: 0.007, order: 5 },
  'Shape: Burst': { size: 0.007, order: 5 },
  'File: Model': { size: 0.13, order: -1 },
  'File: Volume': { size: 0.13, order: -1 },
};
const fileGlyphStep = 0.03;
const labelSize = 0.03;
const axisSize = 0.08;
const starSize = 0.045;
const forceLineSize = 0.5;
const ringSegments = 64;
const dashSize = 0.01;
const offOpacity = 0.4;
const clickDistance = 4;

const gizmoModes = [
  { mode: 'translate', size: 1.0 },
  { mode: 'rotate', size: 1.5 },
  // Larger than translate so the scale handles sit outside the translate arrows
  { mode: 'scale', size: 2.4 },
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
const canRotate = (type) => type !== 'Force: Point';
const canScale = (type) => type !== 'Force: Point';

const sameScale = (a, b) => Math.abs(a - b) < 1e-6;

const uniformScale = (scale) => {
  scale.setScalar(
    sameScale(scale.x, scale.y) ? scale.z : sameScale(scale.x, scale.z) ? scale.y : scale.x
  );
  return scale.x;
};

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

const createLabelTexture = (text) => {
  const fontSize = 48;
  const font = `${fontSize}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');

  context.font = font;
  canvas.width = Math.ceil(context.measureText(text).width) + fontSize / 2;
  canvas.height = Math.round(fontSize * 1.4);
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

const axisLines = (length) =>
  ['x', 'y', 'z'].flatMap((axis) => {
    const end = new Three.Vector3();
    end[axis] = length;
    return [new Three.Vector3(), end];
  });

const starLines = (length) =>
  ['x', 'y', 'z'].flatMap((axis) => {
    const start = new Three.Vector3();
    const end = new Three.Vector3();
    start[axis] = -length;
    end[axis] = length;
    return [start, end];
  });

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

const placeNode = (object, node) => {
  if (!transformTypes.includes(node.type)) {
    return;
  }

  const { position = [0, 0, 0], rotation = [0, 0, 0], scale = [1, 1, 1] } = node.params;

  object.position.fromArray(position);
  object.rotation.set(...rotation.map((degrees) => Three.MathUtils.degToRad(degrees)), 'XYZ');

  if (canScale(node.type)) {
    // Accepts [x, y, z] or a single number (uniform)
    object.scale.fromArray(Array.isArray(scale) ? scale : [scale, scale, scale]);
  } else {
    object.scale.set(1, 1, 1);
  }
};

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

export const createNodeGizmos = ({ onTransform, onSelect = () => {} }) => {
  const group = new Three.Group();
  const raycaster = new Three.Raycaster();
  const pointer = new Three.Vector2();
  const pickMaterial = new Three.MeshBasicMaterial({ visible: false });
  let graph = null;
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
      outline: null,
      lines: [],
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
      entry.lines.push(lines.computeLineDistances());
    };

    const addMesh = (geometry, isVisible = true) => {
      const mesh = new Three.Mesh(geometry, isVisible ? meshMaterial : pickMaterial);
      add(mesh, geometry);
      return mesh;
    };

    const addPickSphere = () => addMesh(new Three.SphereGeometry(radius, 16, 8), false);

    if (node.type === 'Shape: Primitive' || node.type === 'Shape: Burst') {
      const shape = resolveShapeNode(node);
      addMesh(new Three.SphereGeometry(radius, 16, 8));
      addLines(shapeLines(shape));

      const pick = addMesh(createColliderGeometry(shape), false);
      if (shape.type === 'ellipsoid') pick.scale.copy(shape.radius);
    } else if (node.type === 'Force: Point') {
      addMesh(new Three.OctahedronGeometry(radius));
      addLines(starLines(starSize * size));
    } else if (node.type === 'Force: Line') {
      const length = forceLineSize * size;
      addLines([
        new Three.Vector3(0, -length, 0),
        new Three.Vector3(0, length, 0),
        ...ring(new Three.Vector3(radius, 0, radius), 'x', 'z'),
      ]);
      addPickSphere();
      addMesh(new Three.ConeGeometry(radius * 0.6, radius * 2, 16)).position.y = length;
    } else if (node.type === 'Force: Noise') {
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
    ...(canScale(type) ? { scale: uniformScale(object.scale) } : {}),
  });

  gizmos.forEach((gizmo) => {
    gizmo.addEventListener('dragging-changed', () => {
      controls.enabled = !gizmos.some((each) => each.dragging);
    });
    gizmo.addEventListener('mouseDown', () => {
      gizmos.filter((other) => other !== gizmo).forEach((other) => (other.enabled = false));
    });
    gizmo.addEventListener('mouseUp', () => {
      gizmos.forEach((other) => (other.enabled = true));

      if (selected !== null) {
        placeNode(nodes[selected].object, graph.nodes[selected]);
      }
    });
    gizmo.addEventListener('objectChange', () => {
      const { object, type } = nodes[selected];
      onTransform(selected, type, readTransform(object, type));
    });
  });

  const onPointerHover = () => {
    gizmos.forEach((gizmo, index) => {
      if (!gizmo.dragging && gizmos.slice(0, index).some((other) => other.axis !== null)) {
        gizmo.axis = null;
      }
    });
  };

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

      const allowed =
        gizmo.mode === 'translate' ||
        (gizmo.mode === 'rotate' && canRotate(type)) ||
        (gizmo.mode === 'scale' && canScale(type));

      if (object && allowed) {
        gizmo.attach(object);
      } else {
        gizmo.detach();
      }
    });
  };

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

  renderer.domElement.addEventListener('pointermove', onPointerHover);
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointerup', onPointerUp);

  return {
    group,
    select,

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