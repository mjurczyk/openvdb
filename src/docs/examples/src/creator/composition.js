import { parseMarkup } from './markup';

const shapeTags = ['Sphere', 'Cylinder', 'Ellipsoid', 'Box', 'Burst'];
const forceTags = ['NoiseForce', 'LineForce', 'PointForce'];
// NOTE Dropped files (files.js). They show in the scene and are not part of the simulation.
const fileTags = ['Model', 'Volume'];

// NOTE Elements of the composition. Each element is one node of the graph (sim/graph.js), its props are the node params.
// NOTE pin: the input of the parent that the element connects to. children: the elements that can be inside.
const elements = {
  Simulation: {
    type: 'Simulation',
    children: ['Emitter', 'Collider', 'VolumeProcessing', ...forceTags, ...fileTags],
  },
  Emitter: { type: 'Emitter: Volume', pin: 'emitters', children: [...shapeTags, ...forceTags] },
  Collider: { type: 'Collider', pin: 'colliders', children: shapeTags },
  // NOTE Volume Processing reads the simulation, so its connection goes from the parent to it
  VolumeProcessing: { type: 'Volume Processing', pin: 'simulation', children: [] },
  Sphere: { type: 'Shape: Primitive', primitive: 'sphere', pin: 'shapes', children: [] },
  Cylinder: { type: 'Shape: Primitive', primitive: 'cylinder', pin: 'shapes', children: [] },
  Ellipsoid: { type: 'Shape: Primitive', primitive: 'ellipsoid', pin: 'shapes', children: [] },
  Box: { type: 'Shape: Primitive', primitive: 'box', pin: 'shapes', children: [] },
  Burst: { type: 'Shape: Burst', pin: 'shapes', children: [] },
  NoiseForce: { type: 'Force: Noise', pin: 'forces', children: [] },
  LineForce: { type: 'Force: Line', pin: 'forces', children: [] },
  PointForce: { type: 'Force: Point', pin: 'forces', children: [] },
  // NOTE No pin: a file node has no connection
  Model: { type: 'File: Model', isFile: true, children: [] },
  Volume: { type: 'File: Volume', isFile: true, children: [] },
};

export const isFileNode = (node) => node.type.startsWith('File: ');

// NOTE The graph without file nodes. File nodes have no connections.
export const simulationGraphOf = (graph) => ({
  ...graph,
  nodes: graph.nodes.filter((node) => !isFileNode(node)),
});

export const listTags = (tags = Object.keys(elements)) => tags.map((tag) => `<${tag}>`).join(', ');

const fail = (element, message) => {
  throw new Error(`Line ${element.line}: ${message}`);
};

const isVector = (value) =>
  Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === 'number');

// NOTE file is the name of a dropped file. scale multiplies the size of the file content.
const checkFileProps = (element, params) => {
  Object.entries(params).forEach(([key, value]) => {
    if (key === 'file') {
      if (typeof value !== 'string' || value === '') fail(element, 'file must be a file name');
    } else if (key === 'position' || key === 'rotation') {
      if (!isVector(value)) fail(element, `${key} must be [x, y, z]`);
    } else if (key === 'scale') {
      if (!(typeof value === 'number' && value > 0))
        fail(element, 'scale must be a number above 0');
    } else {
      fail(element, `<${element.tag}> has no prop "${key}". Use file, position, rotation, scale.`);
    }
  });

  if (!('file' in params)) {
    fail(element, `<${element.tag}> needs a file`);
  }
};

// NOTE Markup to a graph document. Nesting makes the connections. Errors start with the line of the element.
// NOTE frameCount of <Simulation> is the length of the timeline. All other props are node params.
export const compose = (source) => {
  const root = parseMarkup(source);

  if (root.tag !== 'Simulation') {
    fail(root, `the root element must be <Simulation>, not <${root.tag}>`);
  }

  const nodes = [];
  const connections = [];

  const addNode = (element) => {
    const definition = elements[element.tag];
    // NOTE Graph errors name the node id. The default id has the tag and the line, so the error shows where to look.
    const isUsed = (id) => nodes.some((node) => node.id === id);
    const defaultId = `<${element.tag}> on line ${element.line}`;
    const { id = isUsed(defaultId) ? `${defaultId} (${nodes.length + 1})` : defaultId, ...params } =
      element.props;

    if (typeof id !== 'string' || isUsed(id)) {
      fail(element, 'id must be a text that no other element uses');
    }

    if (definition.primitive) {
      if ('type' in params) {
        fail(element, `<${element.tag}> is a ${definition.primitive}. Remove "type".`);
      }

      params.type = definition.primitive;
    }

    if (definition.isFile) {
      checkFileProps(element, params);
    }

    nodes.push({ id, type: definition.type, params });

    element.children.forEach((child) => {
      if (!elements[child.tag]) {
        fail(child, `<${child.tag}> is not an element. Use ${listTags()}.`);
      }

      if (!definition.children.includes(child.tag)) {
        fail(
          child,
          definition.children.length > 0
            ? `<${child.tag}> cannot be in <${element.tag}>. Use ${listTags(definition.children)}.`
            : `<${element.tag}> cannot have children`,
        );
      }

      const childId = addNode(child);
      const { pin } = elements[child.tag];

      if (pin) {
        connections.push(
          pin === 'simulation' ? { from: id, to: childId, pin } : { from: childId, to: id, pin },
        );
      }
    });

    return id;
  };

  const { frameCount, ...simulationProps } = root.props;

  if (frameCount !== undefined && !(Number.isInteger(frameCount) && frameCount >= 1)) {
    fail(root, 'frameCount must be a whole number, 1 or more');
  }

  addNode({ ...root, props: simulationProps });

  return {
    format: 'webvdb-graph',
    version: 1,
    timeline: frameCount === undefined ? {} : { frameCount },
    nodes,
    connections,
  };
};

// NOTE Elements in the order of the graph nodes: each element, then its children
const flatten = (element) => [element, ...element.children.flatMap(flatten)];

// NOTE Index of the graph node of the innermost element at a source offset. null outside elements or on an error.
export const nodeAt = (source, offset) => {
  let elements = null;

  try {
    elements = flatten(parseMarkup(source));
  } catch {
    return null;
  }

  const index = elements.findLastIndex(({ start, end }) => offset >= start && offset <= end);

  return index === -1 ? null : index;
};

// NOTE Meters to the millimeter, degrees to a tenth
const transformDigits = { position: 3, rotation: 1 };

const formatVector = (values, digits) =>
  `[${values.map((value) => String(Number(value.toFixed(digits)))).join(', ')}]`;

// NOTE Sets one attribute and keeps the other text. A new attribute goes on its own line if the last attribute has one.
const setAttribute = (source, element, name, text) => {
  const attribute = `${name}={${text}}`;
  const range = element.propRanges[name];

  if (range) {
    return source.slice(0, range[0]) + attribute + source.slice(range[1]);
  }

  const at = element.propsEnd;
  const last = Object.values(element.propRanges).at(-1);
  const indent = last ? source.slice(source.lastIndexOf('\n', last[0] - 1) + 1, last[0]) : null;
  const separator = indent !== null && indent.trim() === '' ? `\n${indent}` : ' ';

  return source.slice(0, at) + separator + attribute + source.slice(at);
};

// NOTE Writes a node transform ({ position, rotation } in meters and degrees) to the element of the node.
// NOTE Values that do not change keep their text. The source stays the same if the node has another type.
export const setTransform = (source, index, type, transform) =>
  Object.entries(transform).reduce((text, [name, values]) => {
    const element = flatten(parseMarkup(text))[index];

    if (elements[element?.tag]?.type !== type) {
      return text;
    }

    const digits = transformDigits[name];
    const value = formatVector(values, digits);
    const current = element.props[name] ?? [0, 0, 0];

    return isVector(current) && formatVector(current, digits) === value
      ? text
      : setAttribute(text, element, name, value);
  }, source);

// NOTE Text value of a prop, with escaped backslashes and quotes
const quote = (text) => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const parseSimulation = (source) => {
  const root = parseMarkup(source);

  if (root.tag !== 'Simulation') {
    fail(root, `the root element must be <Simulation>, not <${root.tag}>`);
  }

  return root;
};

const lineStartOf = (source, at) => source.lastIndexOf('\n', at - 1) + 1;
const indentOf = (source, at) => source.slice(lineStartOf(source, at), at);
// NOTE Lines after the first line of an element get the indent of the first line
const indentLines = (element, indent) => element.split('\n').join(`\n${indent}`);

// NOTE Adds element text as the last child of <Simulation>. Throws if the text has a markup error.
const addChildElement = (source, element) => {
  const root = parseSimulation(source);

  // NOTE <Simulation ... /> gets children and a closing tag
  if (root.children.length === 0 && source.slice(root.end - 2, root.end) === '/>') {
    const indent = indentOf(source, root.start);

    return `${source.slice(0, root.end - 2).trimEnd()}>\n${indent}  ${indentLines(element, `${indent}  `)}\n${indent}</Simulation>${source.slice(root.end)}`;
  }

  const close = source.lastIndexOf('</', root.end);
  const first = root.children[0];
  const indent = first ? indentOf(source, first.start) : `${indentOf(source, root.start)}  `;
  const childIndent = indent.trim() === '' ? indent : '  ';
  const lines = indentLines(element, childIndent);

  // NOTE The closing tag on its own line: the element goes on a new line before it, after an empty line
  if (indentOf(source, close).trim() === '') {
    const at = lineStartOf(source, close);
    const gap = first ? '\n' : '';

    return `${source.slice(0, at)}${gap}${childIndent}${lines}\n${source.slice(at)}`;
  }

  return `${source.slice(0, close)}\n${childIndent}${lines}\n${source.slice(close)}`;
};

// NOTE Adds a file element as the last child of <Simulation>, for example <Model file="tree.glb" position={[0, 0, 0]} />.
// NOTE Throws if the text has a markup error. The new element is the last graph node.
export const addFileElement = (source, tag, file, position) =>
  addChildElement(
    source,
    `<${tag} file=${quote(file)} position={${formatVector(position, transformDigits.position)}} />`,
  );

// NOTE Text of a collider of boxes. boxes: { center, size } in collider space, in meters.
// NOTE The model shows, so the collider shapes show only as gizmos.
export const colliderElement = (id, position, rotation, boxes, collides = true) => {
  const meters = (values) => `{${formatVector(values, transformDigits.position)}}`;
  const hasRotation = rotation.some((degrees) => degrees !== 0);
  const props = [
    `id=${quote(id)}`,
    `position=${meters(position)}`,
    ...(hasRotation ? [`rotation={${formatVector(rotation, transformDigits.rotation)}}`] : []),
    'showCollider={false}',
    ...(collides ? [] : ['ignoreCollisions={true}']),
  ];
  const shapes = boxes.map(
    ({ center, size }) =>
      `  <Box size=${meters(size.toArray())} position=${meters(center.toArray())} />`,
  );

  return [`<Collider ${props.join(' ')}>`, ...shapes, '</Collider>'].join('\n');
};

// NOTE The <Collider> child of <Simulation> with this id gets the new text. No such collider: the text is added.
// NOTE Throws if the text has a markup error.
export const setColliderElement = (source, id, element) => {
  const old = parseSimulation(source).children.find(
    (child) => child.tag === 'Collider' && child.props.id === id,
  );

  if (!old) {
    return addChildElement(source, element);
  }

  const indent = indentOf(source, old.start);
  const lines = indentLines(element, indent.trim() === '' ? indent : '  ');

  return source.slice(0, old.start) + lines + source.slice(old.end);
};

// NOTE Writes ignoreCollisions of the collider of a graph node index. The source stays the same for other nodes.
export const setCollision = (source, index, collides) => {
  const element = flatten(parseMarkup(source))[index];

  return element?.tag === 'Collider'
    ? setAttribute(source, element, 'ignoreCollisions', String(!collides))
    : source;
};
