import { parseMarkup } from './markup';

const shapeTags = ['Sphere', 'Cylinder', 'Ellipsoid', 'Box', 'Burst'];
const forceTags = ['NoiseForce', 'LineForce', 'PointForce'];

// NOTE Elements of the composition. Each element is one node of the graph (sim/graph.js), its props are the node params.
// NOTE pin: the input of the parent that the element connects to. children: the elements that can be inside.
const elements = {
  Simulation: {
    type: 'Simulation',
    children: ['Emitter', 'Collider', 'VolumeProcessing', ...forceTags],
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
};

export const listTags = (tags = Object.keys(elements)) => tags.map((tag) => `<${tag}>`).join(', ');

const fail = (element, message) => {
  throw new Error(`Line ${element.line}: ${message}`);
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

      connections.push(
        pin === 'simulation' ? { from: id, to: childId, pin } : { from: childId, to: id, pin },
      );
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
