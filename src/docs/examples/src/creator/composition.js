import { parseMarkup } from './markup';

const shapeTags = ['Sphere', 'Cylinder', 'Ellipsoid', 'Box', 'Burst'];
const forceTags = ['NoiseForce', 'LineForce', 'PointForce'];
const fileTags = ['Model', 'Volume'];

const elements = {
  Simulation: {
    type: 'Simulation',
    children: ['Emitter', 'Collider', 'VolumeProcessing', ...forceTags, ...fileTags],
  },
  Emitter: { type: 'Emitter: Volume', pin: 'emitters', children: [...shapeTags, ...forceTags] },
  Collider: { type: 'Collider', pin: 'colliders', children: shapeTags },
  VolumeProcessing: { type: 'Volume Processing', pin: 'simulation', children: [] },
  Sphere: { type: 'Shape: Primitive', primitive: 'sphere', pin: 'shapes', children: [] },
  Cylinder: { type: 'Shape: Primitive', primitive: 'cylinder', pin: 'shapes', children: [] },
  Ellipsoid: { type: 'Shape: Primitive', primitive: 'ellipsoid', pin: 'shapes', children: [] },
  Box: { type: 'Shape: Primitive', primitive: 'box', pin: 'shapes', children: [] },
  Burst: { type: 'Shape: Burst', pin: 'shapes', children: [] },
  NoiseForce: { type: 'Force: Noise', pin: 'forces', children: [] },
  LineForce: { type: 'Force: Line', pin: 'forces', children: [] },
  PointForce: { type: 'Force: Point', pin: 'forces', children: [] },
  Model: { type: 'File: Model', isFile: true, children: [] },
  Volume: { type: 'File: Volume', isFile: true, children: [] },
};

export const isFileNode = (node) => node.type.startsWith('File: ');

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

export const compose = (source) => {
  const root = parseMarkup(source);

  if (root.tag !== 'Simulation') {
    fail(root, `the root element must be <Simulation>, not <${root.tag}>`);
  }

  const nodes = [];
  const connections = [];

  const addNode = (element) => {
    const definition = elements[element.tag];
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

const flatten = (element) => [element, ...element.children.flatMap(flatten)];

const transformDigits = { position: 3, rotation: 1 };

const formatVector = (values, digits) =>
  `[${values.map((value) => String(Number(value.toFixed(digits)))).join(', ')}]`;

const setAttribute = (source, element, name, attribute) => {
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
      : setAttribute(text, element, name, `${name}={${value}}`);
  }, source);

const removeAttribute = (source, element, name) => {
  const [start, end] = element.propRanges[name];
  let at = start;

  while (at > 0 && /\s/.test(source[at - 1])) at--;

  return source.slice(0, at) + source.slice(end);
};

const quote = (text) => `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const formatValue = (value) => {
  if (typeof value === 'number') return String(Number(value.toPrecision(6)));
  if (typeof value === 'string') return quote(value);
  if (Array.isArray(value)) return `[${value.map(formatValue).join(', ')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).map(([key, each]) => `${key}: ${formatValue(each)}`);
    return `{ ${entries.join(', ')} }`;
  }
  return String(value);
};

const attributeOf = (name, value) =>
  typeof value === 'string' ? `${name}=${quote(value)}` : `${name}={${formatValue(value)}}`;

export const elementOf = (tag, props, children = []) => {
  const attributes = Object.entries(props).map(([name, value]) => attributeOf(name, value));
  const open = [tag, ...attributes].join(' ');

  return children.length === 0
    ? `<${open} />`
    : [`<${open}>`, ...children.map((child) => `  ${child}`), `</${tag}>`].join('\n');
};

export const setProps = (source, index, props) =>
  Object.entries(props).reduce((text, [name, value]) => {
    const element = flatten(parseMarkup(text))[index];

    if (value === undefined) {
      return element.propRanges[name] ? removeAttribute(text, element, name) : text;
    }

    return setAttribute(text, element, name, attributeOf(name, value));
  }, source);

const parseSimulation = (source) => {
  const root = parseMarkup(source);

  if (root.tag !== 'Simulation') {
    fail(root, `the root element must be <Simulation>, not <${root.tag}>`);
  }

  return root;
};

const lineStartOf = (source, at) => source.lastIndexOf('\n', at - 1) + 1;
const indentOf = (source, at) => source.slice(lineStartOf(source, at), at);
const indentLines = (element, indent) => element.split('\n').join(`\n${indent}`);

const addChildElement = (source, element, parentIndex = 0) => {
  const parent = flatten(parseSimulation(source))[parentIndex];

  if (parent.children.length === 0 && source.slice(parent.end - 2, parent.end) === '/>') {
    const indent = indentOf(source, parent.start);

    return `${source.slice(0, parent.end - 2).trimEnd()}>\n${indent}  ${indentLines(element, `${indent}  `)}\n${indent}</${parent.tag}>${source.slice(parent.end)}`;
  }

  const close = source.lastIndexOf('</', parent.end);
  const first = parent.children[0];
  const indent = first ? indentOf(source, first.start) : `${indentOf(source, parent.start)}  `;
  const childIndent = indent.trim() === '' ? indent : '  ';
  const lines = indentLines(element, childIndent);

  if (indentOf(source, close).trim() === '') {
    const at = lineStartOf(source, close);
    const gap = first ? '\n' : '';

    return `${source.slice(0, at)}${gap}${childIndent}${lines}\n${source.slice(at)}`;
  }

  return `${source.slice(0, close)}\n${childIndent}${lines}\n${source.slice(close)}`;
};

export const addElement = (source, parentIndex, element) => {
  const text = addChildElement(source, element, parentIndex);
  const all = flatten(parseMarkup(text));

  return { text, index: all.indexOf(all[parentIndex].children.at(-1)) };
};

export const addFileElement = (source, tag, file, position) =>
  addChildElement(
    source,
    `<${tag} file=${quote(file)} position={${formatVector(position, transformDigits.position)}} />`,
  );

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
