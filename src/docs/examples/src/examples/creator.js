import * as Three from 'three';
import { frameRenderer } from 'three-openvdb';
import { camera, renderer } from '../main';
import { getController, gui, setGuiFields, setDemoCleanup } from '../utils/gui';
import { setLoading } from '../utils/loading';
import { createPhaseFields } from '../utils/phase';
import { createSpectralFields } from '../utils/medium';
import { createMultipleScatteringFields } from '../utils/scattering';
import { createToneMappingField } from '../utils/toneMapping';
import { groundLevel, setEnvironmentLights } from '../utils/resources';
import {
  addElement,
  addFileElement,
  colliderElement,
  compose,
  elementOf,
  isFileNode,
  setColliderElement,
  setProps,
  setTransform,
  simulationGraphOf,
} from '../creator/composition';
import { createFileDrop } from '../creator/drop';
import { exportSimulation } from '../creator/export';
import {
  addDroppedFiles,
  createFileNodes,
  fileTagOf,
  getDroppedFile,
  getNotKeptFiles,
  listDroppedFiles,
  setNotKeptFiles,
} from '../creator/files';
import { createNodeGizmos } from '../creator/gizmos';
import { fillNodeFolder } from '../creator/nodePanel';
import { scenes } from '../creator/scenes';
import { readEditingState, selectKeptFiles, writeEditingState } from '../creator/storage';
import { createTimeline } from '../creator/timeline';
import { createToolbar } from '../creator/toolbar';
import { TEMPERATURE_OUTPUT_RANGE } from '../creator/sim/FluidSolver';
import { AMBIENT_TEMPERATURE, combustionOnlyProps } from '../creator/sim/graph';
import {
  SimulationVolume,
  MIN_PLAYBACK_SPEED,
  MAX_PLAYBACK_SPEED,
} from '../creator/sim/SimulationVolume';

const displaySize = 100.0;

const dropSpacing = 0.25;

const exportName = 'Export WVDB';

const selectedNodeFolder = 'Selected Node';

const persistDelay = 300;

const defaultModelId = /^<Model> on line \d+/;

const emissivePresets = {
  none: null,
  flames: { temperatureMin: 100.0, temperatureMax: 2000.0 },
  temperature: {
    temperatureMin: AMBIENT_TEMPERATURE,
    temperatureMax: AMBIENT_TEMPERATURE + TEMPERATURE_OUTPUT_RANGE,
  },
};

const colliderIdOf = (graph, index) => {
  const node = graph.nodes[index];

  if (!defaultModelId.test(node.id)) {
    return `${node.id} collider`;
  }

  const { file } = node.params;
  const count = graph.nodes
    .slice(0, index + 1)
    .filter((each) => each.params.file === file && defaultModelId.test(each.id)).length;

  return count > 1 ? `${file} collider ${count}` : `${file} collider`;
};

const voxelCountOf = (graph) =>
  JSON.stringify(graph.nodes.find(({ type }) => type === 'Simulation')?.params.voxelCount);

const presetVoxelCounts = new Set(
  Object.values(scenes).map(({ composition }) => voxelCountOf(compose(composition))),
);

const isPresetVoxelCount = (graph) => presetVoxelCounts.has(voxelCountOf(graph));

const renderingKeys = [
  ...new Set(
    Object.values(scenes).flatMap(({ rendering }) => Object.keys(rendering.frameSettings)),
  ),
];

let activeScene = Object.keys(scenes)[0];
let composition = scenes[activeScene].composition;
let playbackSpeed = 1.0;

const look = { ...scenes[activeScene].look };

let restored = false;
let restorePromise = null;

const restoreEditingState = () => {
  restorePromise ??= readEditingState()
    .then((saved) => {
      if (saved) {
        const { state, files } = saved;

        if (typeof state.composition === 'string') composition = state.composition;
        if (scenes[state.activeScene] !== undefined) activeScene = state.activeScene;
        if (Number.isFinite(state.playbackSpeed)) {
          playbackSpeed = Three.MathUtils.clamp(
            state.playbackSpeed,
            MIN_PLAYBACK_SPEED,
            MAX_PLAYBACK_SPEED,
          );
        }

        Object.entries(state.look ?? {}).forEach(([key, value]) => {
          const valid =
            typeof value === typeof look[key] &&
            (key !== 'emissiveGrid' || value in emissivePresets);

          if (key in look && valid) look[key] = value;
        });

        addDroppedFiles(files.filter(({ name }) => !getDroppedFile(name)));
        setNotKeptFiles(state.notKept ?? {});
      }

      restored = true;
    })
    .catch((error) => console.error('Creator: could not read the editing state', error));

  return restorePromise;
};

const structureOf = (graph) => {
  const indices = new Map(graph.nodes.map((node, index) => [node.id, index]));

  return JSON.stringify({
    timeline: graph.timeline,
    nodes: graph.nodes.map(({ type, params: { position, rotation, ...params } }) => {
      if (type === 'Collider') delete params.ignoreCollisions;
      return { type, params };
    }),
    connections: graph.connections.map(({ from, to, pin }) => [
      indices.get(from),
      indices.get(to),
      pin,
    ]),
  });
};

const showValue = (id, value) => {
  const controller = getController(id);

  if (controller && controller.object[id] !== value) {
    controller.object[id] = value;
    controller.updateDisplay();
  }
};

const containerTypes = ['Emitter: Volume', 'Collider'];

const containerOf = (graph, index) => {
  const node = graph?.nodes[index];

  if (!node || containerTypes.includes(node.type)) {
    return node ? index : null;
  }

  const connection = graph.connections.find(
    ({ from, pin }) => from === node.id && (pin === 'shapes' || pin === 'forces'),
  );
  const parent = graph.nodes.findIndex(({ id }) => id === connection?.to);

  return containerTypes.includes(graph.nodes[parent]?.type) ? parent : null;
};

const icon = (path) =>
  `<svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/></svg>`;

const circle = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0`;

const icons = {
  simulation: icon('M10 2l7 4v8l-7 4-7-4V6z M3 6l7 4 7-4 M10 10v8'),
  volumeProcessing: icon('M4 3v14 M10 3v14 M16 3v14 M2 7h4 M8 13h4 M14 9h4'),
  emitter: icon('M10 2c3 4 5 6 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-9z'),
  collider: icon('M2 4h16v12H2z M2 8h16 M2 12h16 M8 4v4 M13 8v4 M8 12v4'),
  sphere: icon(circle(10, 10, 7)),
  box: icon('M4 4h12v12H4z'),
  cylinder: icon('M4 5a6 2.5 0 0 0 12 0a6 2.5 0 0 0-12 0 M4 5v10a6 2.5 0 0 0 12 0V5'),
  ellipsoid: icon('M2 10a8 5 0 1 0 16 0a8 5 0 1 0-16 0'),
  burst: icon(`${circle(6.5, 7, 2.5)} ${circle(13, 5, 2)} ${circle(11, 14, 3)}`),
  noiseForce: icon('M2 8c2-4 4-4 6 0s4 4 6 0 3-3 4-1 M2 14c2-4 4-4 6 0s4 4 6 0 3-3 4-1'),
  lineForce: icon('M10 18V2 M7 5l3-3 3 3 M4 12a6 2.5 0 0 0 12 0'),
  pointForce: icon(`${circle(10, 10, 1.5)} M10 2v4 M10 14v4 M2 10h4 M14 10h4`),
};

const nodeColors = { emitter: '#ffa040', collider: '#c0c8d4', force: '#40d0ff' };

const shapeButtons = ['sphere', 'box', 'cylinder', 'ellipsoid', 'burst'];

const hexOf = (color) => `#${new Three.Color(color).getHexString()}`;

const downloadFile = (bytes, name) => {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const link = document.createElement('a');

  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url));
};

export const exampleCreator = ({ scene }) => {
  let simulation = null;
  let simulationKey = null;
  let simulationStructure = null;
  let simulationGraph = null;
  let gizmoStructure = null;
  let textError = null;
  let currentGraph = null;
  let selectedNode = null;
  let exportAbort = null;
  let frameId = null;
  let persistTimer = null;
  let active = true;
  let ready = false;

  setEnvironmentLights(scene, true);

  const savedRendering = {
    frameSettings: Object.fromEntries(
      renderingKeys.map((key) => [key, frameRenderer.settings[key]]),
    ),
    toneMapping: renderer.toneMapping,
    toneMappingExposure: renderer.toneMappingExposure,
  };

  const applyRendering = (rendering) => {
    Object.assign(frameRenderer.settings, savedRendering.frameSettings, rendering.frameSettings);
    renderer.toneMapping = rendering.toneMapping ?? savedRendering.toneMapping;
    renderer.toneMappingExposure =
      rendering.toneMappingExposure ?? savedRendering.toneMappingExposure;

    showValue('multipleScattering', frameRenderer.settings.multipleScattering);
    showValue('spectral', frameRenderer.settings.spectral);
    showValue('toneMapping', renderer.toneMapping);
  };

  const showLook = () => {
    showValue('emissiveGrid', look.emissiveGrid);
    showValue('fogColor', hexOf(look.baseColor));
    [
      'absorbance',
      'densityScale',
      'opacity',
      'extinction',
      'phaseG',
      'phaseBackG',
      'phaseBackWeight',
      'phaseGExponent',
      'emissiveIntensity',
      'temperatureMin',
      'temperatureMax',
      'angstromExponent',
    ].forEach((key) => showValue(key, look[key]));
  };

  const isNeededFile = () => {
    let graph = currentGraph;

    try {
      graph = compose(composition);
    } catch {}

    const nodes = graph?.nodes ?? [];
    const names = new Set(nodes.filter(isFileNode).map(({ params }) => params.file));
    const hasModel = nodes.some(({ type }) => type === 'File: Model');

    return (name) => names.has(name) || (hasModel && !fileTagOf(name));
  };

  const persist = () => {
    clearTimeout(persistTimer);
    persistTimer = null;

    if (!restored) {
      return;
    }

    const isNeeded = isNeededFile();
    const { kept, notKept } = selectKeptFiles(
      listDroppedFiles().filter(({ name }) => isNeeded(name)),
    );

    Object.entries(getNotKeptFiles()).forEach(([name, reason]) => {
      if (isNeeded(name) && !getDroppedFile(name)) notKept[name] = reason;
    });

    setNotKeptFiles(notKept);
    writeEditingState(
      {
        composition,
        activeScene,
        playbackSpeed,
        look: { ...look, baseColor: hexOf(look.baseColor) },
        notKept,
      },
      kept,
    );
  };

  const schedulePersist = () => {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(persist, persistDelay);
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden' && persistTimer !== null) persist();
  };

  document.addEventListener('visibilitychange', onVisibilityChange);

  const previousUrl = window.location.href;
  const creatorUrl = new URL(previousUrl);

  creatorUrl.searchParams.set('demo', 'creator');
  window.history.replaceState(window.history.state, '', creatorUrl);

  const placeVolume = ({ object, bbox }) => {
    const size = bbox.getSize(new Three.Vector3());
    const center = bbox.getCenter(new Three.Vector3());
    const scale = displaySize / Math.max(size.x, size.y, size.z);

    object.scale.setScalar(scale);
    object.position.set(-center.x * scale, groundLevel - bbox.min.y * scale, -center.z * scale);
  };

  const domainSize = () => {
    const size = simulation.bbox.getSize(new Three.Vector3());
    return Math.max(size.x, size.y, size.z);
  };

  const showMessage = () => {
    const errors = textError ? [textError] : fileNodes.errors();

    toolbar.setMessage(errors.length > 0 ? errors.join('\n') : null);
  };

  const applySimulation = (graph) => {
    const key = JSON.stringify(graph);

    if (key === simulationKey) {
      return false;
    }

    if (simulation && structureOf(graph) === simulationStructure) {
      simulation.setTransforms(graph);
      simulationKey = key;
      simulationGraph = graph;
      return false;
    }

    const next = new SimulationVolume(graph, {
      look,
      presetVoxelCount: isPresetVoxelCount(graph),
    });

    if (simulation) {
      scene.remove(simulation.object);
      simulation.dispose();
    }

    simulation = next;
    simulationKey = key;
    simulationGraph = graph;
    simulationStructure = structureOf(graph);
    simulation.setPlaybackSpeed(playbackSpeed);
    placeVolume(simulation);
    scene.add(simulation.object);
    placeVolume({ object: nodeGizmos.group, bbox: simulation.bbox });
    placeVolume({ object: fileNodes.group, bbox: simulation.bbox });

    return true;
  };

  const apply = () => {
    schedulePersist();

    if (!ready) {
      return null;
    }

    let graph = null;
    let isNew = false;

    try {
      graph = compose(composition);
      isNew = applySimulation(simulationGraphOf(graph));
    } catch (error) {
      textError = error.message;
      showMessage();
      return null;
    }

    textError = null;
    currentGraph = graph;
    fileNodes.update(graph);

    const structure = structureOf(graph);

    if (isNew || structure !== gizmoStructure) {
      gizmoStructure = structure;
      nodeGizmos.build(graph, domainSize(), fileNodes.bounds());
    } else {
      nodeGizmos.update(graph);
    }

    showMessage();
    updateToolbar();

    return graph;
  };

  const generateColliders = () => {
    const graph = apply();

    if (!graph) {
      return;
    }

    const models = graph.nodes
      .map((node, index) => ({ node, index }))
      .filter(({ node }) => node.type === 'File: Model');
    const selectedModels = models.filter(({ index }) => index === selectedNode);
    const colliders = (selectedModels.length > 0 ? selectedModels : models)
      .map(({ node, index }) => ({
        node,
        id: colliderIdOf(graph, index),
        boxes: fileNodes.colliderBoxes(index),
      }))
      .filter(({ boxes }) => boxes?.length > 0);

    if (colliders.length === 0) {
      toolbar.setMessage(
        models.length === 0
          ? 'Drop a GLTF or FBX file, then generate its colliders.'
          : 'Wait for the models to load, then generate the colliders.',
      );
      return;
    }

    let text = composition;

    try {
      colliders.forEach(({ node, id, boxes }) => {
        const { position = [0, 0, 0], rotation = [0, 0, 0] } = node.params;
        const old = graph.nodes.find((each) => each.type === 'Collider' && each.id === id);
        const collides = !old?.params.ignoreCollisions;
        const element = colliderElement(id, position, rotation, boxes, collides);

        text = setColliderElement(text, id, element);
      });
    } catch (error) {
      toolbar.setMessage(
        `Fix the composition, then generate the colliders again. ${error.message}`,
      );
      return;
    }

    composition = text;

    const next = apply();
    const index = next?.nodes.findIndex(({ id }) => id === colliders.at(-1).id) ?? -1;

    if (index !== -1) {
      nodeGizmos.select(index);
    }
  };

  const nodeGizmos = createNodeGizmos({
    onSelect: (index) => {
      selectedNode = index;
      showSelectedNode();
      updateToolbar();
    },
    onTransform: (index, type, transform) => {
      let text = null;

      try {
        text = setTransform(composition, index, type, transform);
      } catch {
        return;
      }

      if (text === composition) {
        return;
      }

      composition = text;
      apply();
    },
  });

  const fileNodes = createFileNodes({
    scene,
    onChange: () => {
      nodeGizmos.setBounds(fileNodes.bounds());
      showMessage();
    },
  });

  const dropPoint = (event) => {
    const { bbox } = simulation;
    const rect = renderer.domElement.getBoundingClientRect();
    const raycaster = new Three.Raycaster();
    const center = bbox.getCenter(new Three.Vector3()).setY(bbox.min.y);

    raycaster.setFromCamera(
      new Three.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      ),
      camera,
    );
    fileNodes.group.updateMatrixWorld();

    const ray = raycaster.ray.clone().applyMatrix4(fileNodes.group.matrixWorld.clone().invert());
    const floor = new Three.Plane(new Three.Vector3(0, 1, 0), -bbox.min.y);
    const hit = ray.intersectPlane(floor, new Three.Vector3());

    return hit ? hit.clamp(bbox.min, bbox.max) : center;
  };

  const dropFiles = (files, event) => {
    addDroppedFiles(files);
    schedulePersist();

    if (!ready || !simulation) {
      return;
    }

    const nodeFiles = files.filter(({ name }) => fileTagOf(name));

    if (nodeFiles.length === 0) {
      apply();
      return;
    }

    const point = dropPoint(event);
    const spacing = dropSpacing * domainSize();
    let text = composition;

    try {
      nodeFiles.forEach(({ name }, index) => {
        const offset = (index - (nodeFiles.length - 1) / 2) * spacing;
        text = addFileElement(text, fileTagOf(name), name, [point.x + offset, point.y, point.z]);
      });
    } catch (error) {
      toolbar.setMessage(`Fix the composition, then drop the files again. ${error.message}`);
      return;
    }

    composition = text;

    const graph = apply();

    if (graph) {
      nodeGizmos.select(graph.nodes.length - 1);
    }
  };

  const fileDrop = createFileDrop({
    text: 'Drop GLTF, FBX or WVDB files',
    onDrop: dropFiles,
  });

  const timeline = createTimeline({
    speed: playbackSpeed,
    minSpeed: MIN_PLAYBACK_SPEED,
    maxSpeed: MAX_PLAYBACK_SPEED,
    onPlay: () => simulation?.play(),
    onPause: () => simulation?.pause(),
    onSeek: (frame) => simulation?.seek(frame),
    onSpeed: (value) => {
      playbackSpeed = value;
      simulation?.setPlaybackSpeed(value);
      schedulePersist();
    },
  });

  const domainPoint = (height, parentIndex = 0) => {
    const { bbox } = simulation;
    const center = bbox.getCenter(new Three.Vector3());
    const [x, y, z] = currentGraph.nodes[parentIndex].params.position ?? [0, 0, 0];

    return [center.x - x, bbox.min.y + height * domainSize() - y, center.z - z];
  };

  const addNode = (parentIndex, element) => {
    if (!ready || !simulation || !currentGraph || parentIndex === null) {
      return;
    }

    let added = null;

    try {
      added = addElement(composition, parentIndex, element);
    } catch (error) {
      toolbar.setMessage(`Fix the composition, then add the node again. ${error.message}`);
      return;
    }

    composition = added.text;

    if (apply()) {
      nodeGizmos.select(added.index);
    }
  };

  const addShape =
    (tag, props, height = 0.15) =>
    () => {
      const parent = containerOf(currentGraph, selectedNode);

      if (parent !== null) {
        addNode(
          parent,
          elementOf(tag, { ...props(domainSize()), position: domainPoint(height, parent) }),
        );
      }
    };

  const addForce = (tag, props, height) => () => {
    const container = containerOf(currentGraph, selectedNode);
    const parent = currentGraph?.nodes[container]?.type === 'Emitter: Volume' ? container : 0;
    const position = height === undefined ? {} : { position: domainPoint(height, parent) };

    addNode(parent, elementOf(tag, { ...props(domainSize()), ...position }));
  };

  const selectVolumeProcessing = () => {
    const index = currentGraph?.nodes.findIndex(({ type }) => type === 'Volume Processing') ?? -1;

    if (index === -1) {
      addNode(0, elementOf('VolumeProcessing', {}));
    } else {
      nodeGizmos.select(index);
    }
  };

  const toolbar = createToolbar([
    [
      {
        id: 'simulation',
        title: 'Simulation',
        icon: icons.simulation,
        onClick: () => currentGraph && nodeGizmos.select(0),
      },
      {
        id: 'volumeProcessing',
        title: 'Volume Processing',
        icon: icons.volumeProcessing,
        onClick: selectVolumeProcessing,
      },
    ],
    [
      {
        id: 'emitter',
        title: 'Add Emitter',
        icon: icons.emitter,
        color: nodeColors.emitter,
        onClick: () => {
          const radius = 0.08 * domainSize();
          const sphere = elementOf('Sphere', { radius, position: domainPoint(0.1) });

          addNode(0, elementOf('Emitter', {}, [sphere]));
        },
      },
      {
        id: 'collider',
        title: 'Add Collider',
        icon: icons.collider,
        color: nodeColors.collider,
        onClick: () => {
          const edge = 0.15 * domainSize();
          const box = elementOf('Box', { size: [edge, edge, edge], position: domainPoint(0.5) });

          addNode(0, elementOf('Collider', {}, [box]));
        },
      },
    ],
    [
      {
        id: 'sphere',
        title: 'Add Sphere to the selected Emitter or Collider',
        icon: icons.sphere,
        onClick: addShape('Sphere', (size) => ({ radius: 0.08 * size })),
      },
      {
        id: 'box',
        title: 'Add Box to the selected Emitter or Collider',
        icon: icons.box,
        onClick: addShape('Box', (size) => ({ size: [0.15 * size, 0.15 * size, 0.15 * size] })),
      },
      {
        id: 'cylinder',
        title: 'Add Cylinder to the selected Emitter or Collider',
        icon: icons.cylinder,
        onClick: addShape('Cylinder', (size) => ({ radius: 0.08 * size, height: 0.04 * size })),
      },
      {
        id: 'ellipsoid',
        title: 'Add Ellipsoid to the selected Emitter or Collider',
        icon: icons.ellipsoid,
        onClick: addShape('Ellipsoid', (size) => ({
          radius: [0.1 * size, 0.06 * size, 0.1 * size],
        })),
      },
      {
        id: 'burst',
        title: 'Add Burst to the selected Emitter or Collider',
        icon: icons.burst,
        onClick: addShape(
          'Burst',
          (size) => ({
            amountOfShapes: 16,
            extendOnXAxis: 0.25 * size,
            extendOnYAxis: 0.25 * size,
            extendOnZAxis: 0.25 * size,
            initialRadius: [0.02 * size, 0.05 * size],
          }),
          0.3,
        ),
      },
    ],
    [
      {
        id: 'noiseForce',
        title: 'Add Noise Force',
        icon: icons.noiseForce,
        color: nodeColors.force,
        onClick: addForce('NoiseForce', (size) => ({
          scale: 0.1 * size,
          amplitude: 4,
          curlNoise: true,
        })),
      },
      {
        id: 'lineForce',
        title: 'Add Line Force',
        icon: icons.lineForce,
        color: nodeColors.force,
        onClick: addForce(
          'LineForce',
          (size) => ({
            pushStrength: 0.5,
            twistStrength: 0.5,
            falloff: 'linear',
            falloffDistance: 0.2 * size,
          }),
          0,
        ),
      },
      {
        id: 'pointForce',
        title: 'Add Point Force',
        icon: icons.pointForce,
        color: nodeColors.force,
        onClick: addForce(
          'PointForce',
          (size) => ({ repelStrength: 20, falloff: 'quadratic', falloffDistance: 0.3 * size }),
          0.3,
        ),
      },
    ],
  ]);

  const toolbarIds = [
    'simulation',
    'volumeProcessing',
    'emitter',
    'collider',
    ...shapeButtons,
    'noiseForce',
    'lineForce',
    'pointForce',
  ];

  const updateToolbar = () => {
    const hasGraph = ready && simulation !== null && currentGraph !== null;
    const hasContainer = hasGraph && containerOf(currentGraph, selectedNode) !== null;

    toolbarIds.forEach((id) =>
      toolbar.setEnabled(id, shapeButtons.includes(id) ? hasContainer : hasGraph),
    );
  };

  const showSelectedNode = () => {
    const folder = gui.foldersRecursive().find((each) => each._title === selectedNodeFolder);
    const node = currentGraph?.nodes[selectedNode] ?? null;

    fillNodeFolder(folder, node, currentGraph?.nodes[0], setNodeProps);
  };

  const setNodeProps = (props) => {
    const changes = { ...props };
    const { atmosphere } = currentGraph.nodes[selectedNode].params;

    if (props.simulationMode === 'smoke') {
      combustionOnlyProps.forEach((key) => {
        changes[key] = undefined;
      });
    }

    if (props.simulationMode === 'combustion' && atmosphere?.enabled) {
      changes.atmosphere = { ...atmosphere, enabled: false };
    }

    const previous = composition;

    try {
      composition = setProps(composition, selectedNode, changes);
    } catch (error) {
      toolbar.setMessage(`Fix the composition, then change the node again. ${error.message}`);
      return;
    }

    if (!apply()) {
      composition = previous;
    }

    showSelectedNode();
  };

  updateToolbar();

  const startExport = () => {
    if (!ready || !simulation || exportAbort) {
      return;
    }

    const { seekTarget, frame } = simulation.state;
    const target = seekTarget ?? frame;
    const controller = new AbortController();
    const button = getController('export');

    exportAbort = controller;
    simulation.pause();
    setLoading('creator-export', true);
    button?.disable().name('Exporting... 0%');

    exportSimulation(simulationGraph, target, renderer, {
      signal: controller.signal,
      presetVoxelCount: isPresetVoxelCount(simulationGraph),
      onProgress: (fraction) =>
        button?.name(
          fraction < 1 ? `Exporting... ${Math.floor(fraction * 100)}%` : 'Writing WVDB...',
        ),
    })
      .then((bytes) => downloadFile(bytes, `creator_frame_${String(target).padStart(4, '0')}.wvdb`))
      .catch((error) => {
        if (controller.signal.aborted) {
          return;
        }

        console.error('Creator: could not export the simulation', error);
        toolbar.setMessage(`Export: ${error.message}`);
      })
      .finally(() => {
        if (controller.signal.aborted) {
          return;
        }

        exportAbort = null;
        setLoading('creator-export', false);
        button?.enable().name(exportName);
      });
  };

  let lastTime = performance.now();

  const animate = (now) => {
    frameId = requestAnimationFrame(animate);

    const delta = Math.max(now - lastTime, 0.0) / 1000.0;
    lastTime = now;

    if (simulation) {
      simulation.update(renderer, delta);
      timeline.update(simulation.state);
    }
  };

  const setLookParam = (key) => (value) => {
    look[key] = value;
    simulation?.setLook(look);
    schedulePersist();
  };

  setGuiFields([
    {
      folder: selectedNodeFolder,
      children: [],
    },
    {
      folder: 'General',
      children: [
        {
          id: 'scene',
          name: 'Composition',
          defaultValue: activeScene,
          options: Object.fromEntries(Object.keys(scenes).map((name) => [name, name])),
          onChange: (value) => {
            if (value === activeScene) {
              return;
            }

            activeScene = value;
            composition = scenes[value].composition;
            Object.assign(look, scenes[value].look);
            showLook();
            applyRendering(scenes[value].rendering);
            simulation?.setLook(look);
            apply();
          },
        },
      ],
    },
    {
      folder: 'Colliders',
      children: [
        {
          id: 'generateColliders',
          name: 'Generate Colliders',
          onClick: generateColliders,
        },
      ],
    },
    {
      folder: 'Export',
      children: [
        {
          id: 'export',
          name: exportName,
          onClick: startExport,
        },
      ],
    },
    {
      folder: 'Rendering',
      closed: true,
      children: [...createMultipleScatteringFields(), createToneMappingField()],
    },
    {
      folder: 'Volume',
      children: [
        {
          id: 'emissiveGrid',
          name: 'Emissive Grid',
          defaultValue: look.emissiveGrid,
          options: {
            None: 'none',
            flames: 'flames',
            temperature: 'temperature',
          },
          onChange: (value) => {
            if (value === look.emissiveGrid) {
              return;
            }

            look.emissiveGrid = value;
            Object.assign(look, emissivePresets[value]);
            showValue('temperatureMin', look.temperatureMin);
            showValue('temperatureMax', look.temperatureMax);
            simulation?.setLook(look);
            schedulePersist();
          },
        },
        {
          id: 'fogColor',
          name: 'Base Color',
          defaultValue: hexOf(look.baseColor),
          onChange: setLookParam('baseColor'),
        },
        {
          id: 'absorbance',
          name: 'Absorbance',
          defaultValue: look.absorbance,
          min: 0.0,
          max: 3.0,
          onChange: setLookParam('absorbance'),
        },
        {
          id: 'densityScale',
          name: 'Density Scale',
          defaultValue: look.densityScale,
          min: 0.0,
          max: 1.0,
          onChange: setLookParam('densityScale'),
        },
        {
          id: 'opacity',
          name: 'Opacity',
          defaultValue: look.opacity,
          min: 0.0,
          max: 1.0,
          onChange: setLookParam('opacity'),
        },
        {
          id: 'extinction',
          name: 'Extinction',
          defaultValue: look.extinction,
          min: 1.0,
          max: 1000.0,
          onChange: setLookParam('extinction'),
        },
        ...createPhaseFields(look, setLookParam),
        {
          id: 'emissiveIntensity',
          name: 'Emissive Intensity',
          defaultValue: look.emissiveIntensity,
          min: 0.0,
          max: 50.0,
          onChange: setLookParam('emissiveIntensity'),
        },
        {
          id: 'temperatureMin',
          name: 'Temperature Min (K)',
          defaultValue: look.temperatureMin,
          min: 0.0,
          max: 3000.0,
          onChange: setLookParam('temperatureMin'),
        },
        {
          id: 'temperatureMax',
          name: 'Temperature Max (K)',
          defaultValue: look.temperatureMax,
          min: 1000.0,
          max: 12000.0,
          onChange: setLookParam('temperatureMax'),
        },
      ],
    },
    {
      folder: 'Spectral',
      closed: true,
      children: createSpectralFields(look, setLookParam),
    },
  ]);

  setDemoCleanup(() => {
    active = false;
    cancelAnimationFrame(frameId);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.history.replaceState(window.history.state, '', previousUrl);

    if (persistTimer !== null) {
      persist();
    }

    exportAbort?.abort();
    setLoading('creator-export', false);
    simulation?.dispose();
    simulation = null;
    Object.assign(frameRenderer.settings, savedRendering.frameSettings);
    renderer.toneMapping = savedRendering.toneMapping;
    renderer.toneMappingExposure = savedRendering.toneMappingExposure;
    nodeGizmos.dispose();
    fileDrop.dispose();
    fileNodes.dispose();
    toolbar.dispose();
    timeline.dispose();
  });

  Promise.all([renderer.init?.(), restoreEditingState()]).then(() => {
    if (!active) {
      return;
    }

    showValue('scene', activeScene);
    showLook();
    applyRendering(scenes[activeScene].rendering);
    timeline.setSpeed(playbackSpeed);

    if (renderer.isWebGLRenderer || renderer.backend?.isWebGLBackend) {
      toolbar.setMessage('The simulation needs WebGPU. This browser or renderer uses WebGL.');
      getController('export')?.disable();
      return;
    }

    ready = true;
    apply();
    frameId = requestAnimationFrame(animate);
  });
};
