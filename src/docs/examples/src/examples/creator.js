import * as Three from 'three';
import { frameRenderer } from 'three-openvdb';
import { camera, renderer } from '../main';
import { getController, setGuiFields, setDemoCleanup } from '../utils/gui';
import { setLoading } from '../utils/loading';
import { createPhaseFields } from '../utils/phase';
import { createSpectralFields } from '../utils/medium';
import { createMultipleScatteringFields } from '../utils/scattering';
import { createToneMappingField } from '../utils/toneMapping';
import { groundLevel, setEnvironmentLights } from '../utils/resources';
import {
  addFileElement,
  colliderElement,
  compose,
  isFileNode,
  nodeAt,
  setColliderElement,
  setTransform,
  simulationGraphOf,
} from '../creator/composition';
import { createFileDrop } from '../creator/drop';
import { createEditor } from '../creator/editor';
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
import { scenes } from '../creator/scenes';
import { readEditingState, selectKeptFiles, writeEditingState } from '../creator/storage';
import { createTimeline } from '../creator/timeline';
import { TEMPERATURE_OUTPUT_RANGE } from '../creator/sim/FluidSolver';
import { AMBIENT_TEMPERATURE } from '../creator/sim/graph';
import {
  SimulationVolume,
  MIN_PLAYBACK_SPEED,
  MAX_PLAYBACK_SPEED,
} from '../creator/sim/SimulationVolume';

const displaySize = 100.0;

const applyDelay = 500;

const dropSpacing = 0.25;

const exportName = 'Export WVDB';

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
  ...new Set(Object.values(scenes).flatMap(({ rendering }) => Object.keys(rendering.frameSettings))),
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
  let applyTimer = null;
  let frameId = null;
  let persistTimer = null;
  let active = true;
  let ready = false;

  setEnvironmentLights(scene, true);

  const savedRendering = {
    frameSettings: Object.fromEntries(renderingKeys.map((key) => [key, frameRenderer.settings[key]])),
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
    } catch {
    }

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

    editor.setMessage(errors.length > 0 ? errors.join('\n') : null, true);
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

    return graph;
  };

  const scheduleApply = () => {
    clearTimeout(applyTimer);
    applyTimer = setTimeout(apply, applyDelay);
  };

  const editor = createEditor({
    value: composition,
    onInput: (text) => {
      composition = text;
      scheduleApply();
      schedulePersist();
    },
    onCaret: (offset) => nodeGizmos.select(nodeAt(composition, offset)),
  });

  const generateColliders = () => {
    clearTimeout(applyTimer);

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
      editor.setMessage(
        models.length === 0
          ? 'Drop a GLTF or FBX file, then generate its colliders.'
          : 'Wait for the models to load, then generate the colliders.',
        true,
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
      editor.setMessage(
        `Fix the composition, then generate the colliders again. ${error.message}`,
        true,
      );
      return;
    }

    composition = text;
    editor.setValue(text);

    const next = apply();
    const index = next?.nodes.findIndex(({ id }) => id === colliders.at(-1).id) ?? -1;

    if (index !== -1) {
      nodeGizmos.select(index);
    }
  };

  const nodeGizmos = createNodeGizmos({
    onSelect: (index) => {
      selectedNode = index;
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
      editor.setValue(text);
      clearTimeout(applyTimer);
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
      editor.setMessage(`Fix the composition, then drop the files again. ${error.message}`, true);
      return;
    }

    composition = text;
    editor.setValue(text);
    clearTimeout(applyTimer);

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
        editor.setMessage(`Export: ${error.message}`, true);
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
            editor.setValue(composition);
            clearTimeout(applyTimer);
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
    clearTimeout(applyTimer);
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
    editor.dispose();
    timeline.dispose();
  });

  Promise.all([renderer.init?.(), restoreEditingState()]).then(() => {
    if (!active) {
      return;
    }

    editor.setValue(composition);
    showValue('scene', activeScene);
    showLook();
    applyRendering(scenes[activeScene].rendering);
    timeline.setSpeed(playbackSpeed);

    if (renderer.isWebGLRenderer || renderer.backend?.isWebGLBackend) {
      editor.setMessage('The simulation needs WebGPU. This browser or renderer uses WebGL.', true);
      getController('export')?.disable();
      return;
    }

    ready = true;
    apply();
    frameId = requestAnimationFrame(animate);
  });
};
