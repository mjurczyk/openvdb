import * as Three from 'three';
import { camera, renderer } from '../main';
import { getController, setGuiFields, setDemoCleanup } from '../utils/gui';
import { setLoading } from '../utils/loading';
import { createSunHemiLights } from '../utils/lights';
import { groundLevel } from '../utils/resources';
import {
  addFileElement,
  colliderElement,
  compose,
  isFileNode,
  listTags,
  nodeAt,
  setColliderElement,
  setCollision,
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
import { colliderIndexOf, createNodeGizmos } from '../creator/gizmos';
import { scenes } from '../creator/scenes';
import {
  MAX_KEPT_FILE_SIZE,
  readEditingState,
  selectKeptFiles,
  writeEditingState,
} from '../creator/storage';
import {
  SimulationVolume,
  MIN_PLAYBACK_SPEED,
  MAX_PLAYBACK_SPEED,
} from '../creator/sim/SimulationVolume';

// NOTE Longest side of the simulation domain in scene units
const displaySize = 100.0;

// NOTE Milliseconds without typing before a changed composition runs
const applyDelay = 500;

// NOTE Shows below the text when the composition has no error
const hint = `Elements: ${listTags()}. Props are EmberGen node params. Click a node in the scene or in the text to transform it. Drop GLTF, FBX or WVDB files onto the window to add them. Generate Colliders makes boxes for the selected model, or for all models. Collision turns the selected collider on or off. The page keeps the editing state, but not files larger than ${MAX_KEPT_FILE_SIZE / (1024 * 1024)} MB.`;

// NOTE Distance between files of one drop, as a fraction of the longest domain side
const dropSpacing = 0.25;

const exportName = 'Export WVDB';

// NOTE Milliseconds without a change before the editing state goes to IndexedDB
const persistDelay = 300;

// NOTE Default id of a <Model> element (composition.js)
const defaultModelId = /^<Model> on line \d+/;

// NOTE Collider id of a model node. Models without an id use the file name, and a number from the second model of a file.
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

// NOTE The composition stays when the user opens another demo and comes back
let activeScene = Object.keys(scenes)[0];
let composition = scenes[activeScene];
let playbackSpeed = 1.0;
// NOTE Value of the Lights field (utils/lights.js)
let lightSetup = 'environment';
// NOTE The saved editing state was read. Before this, a save could remove the saved state.
let restored = false;
let restorePromise = null;

// NOTE Reads the saved editing state one time in each page load. A file dropped in this page stays.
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
        if (typeof state.lightSetup === 'string') lightSetup = state.lightSetup;

        addDroppedFiles(files.filter(({ name }) => !getDroppedFile(name)));
        setNotKeptFiles(state.notKept ?? {});
      }

      restored = true;
    })
    .catch((error) => console.error('Creator: could not read the editing state', error));

  return restorePromise;
};

// NOTE Simulated time as m:ss
const formatTime = (seconds) => {
  const whole = Math.floor(seconds);

  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

// NOTE The graph without node ids, positions, rotations and collider collision. The same structure moves the simulation nodes.
// NOTE The simulation is not built again.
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

// NOTE Shows a value in a GUI field without its onChange
const showValue = (id, value) => {
  const controller = getController(id);

  if (controller && controller.object[id] !== value) {
    controller.object[id] = value;
    controller.updateDisplay();
  }
};

const downloadFile = (bytes, name) => {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const link = document.createElement('a');

  link.href = url;
  link.download = name;
  // NOTE Some browsers start the download only for a link in the document
  document.body.append(link);
  link.click();
  link.remove();
  // NOTE The download reads the URL after the click
  setTimeout(() => URL.revokeObjectURL(url));
};

export const exampleCreator = ({ scene }) => {
  let simulation = null;
  // NOTE Graph document of the simulation, as JSON. The same graph does not build the simulation again.
  let simulationKey = null;
  let simulationStructure = null;
  // NOTE Graph of the simulation that shows, with the newest node transforms. It has no file nodes.
  let simulationGraph = null;
  // NOTE structureOf the graph of the gizmos, with file nodes
  let gizmoStructure = null;
  // NOTE Error of the composition text, or null
  let textError = null;
  // NOTE Graph of the last composition without an error, with file nodes
  let currentGraph = null;
  // NOTE Graph node index of the selected gizmo, or null
  let selectedNode = null;
  // NOTE Stops a running export. null when no export runs.
  let exportAbort = null;
  let applyTimer = null;
  let frameId = null;
  let persistTimer = null;
  let active = true;
  // NOTE The renderer has WebGPU. The simulation can run.
  let ready = false;
  let playName = 'Pause';

  // NOTE Sun and hemisphere light, and the "Lights" field (utils/lights.js)
  const lights = createSunHemiLights(scene);

  // NOTE Files of the composition. Resources (.bin, textures) are kept while the composition has a model.
  const isNeededFile = () => {
    let graph = currentGraph;

    try {
      graph = compose(composition);
    } catch {
      // NOTE The text has a markup error. The last graph without an error is used.
    }

    const nodes = graph?.nodes ?? [];
    const names = new Set(nodes.filter(isFileNode).map(({ params }) => params.file));
    const hasModel = nodes.some(({ type }) => type === 'File: Model');

    return (name) => names.has(name) || (hasModel && !fileTagOf(name));
  };

  // NOTE Giant files are not kept (storage.js). A needed file that is not in this page keeps its message.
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
    writeEditingState({ composition, activeScene, playbackSpeed, lightSetup, notKept }, kept);
  };

  const schedulePersist = () => {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(persist, persistDelay);
  };

  // NOTE The page can close after it is hidden. A change that waits is saved now.
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden' && persistTimer !== null) persist();
  };

  document.addEventListener('visibilitychange', onVisibilityChange);

  // NOTE ?demo=creator opens this demo again after the page closes (main.jsx). A demo change sets the old URL back.
  const previousUrl = window.location.href;
  const creatorUrl = new URL(previousUrl);

  creatorUrl.searchParams.set('demo', 'creator');
  window.history.replaceState(window.history.state, '', creatorUrl);

  // NOTE The domain bottom is on the ground of the environments, its center on the Y axis
  const placeVolume = ({ object, bbox }) => {
    const size = bbox.getSize(new Three.Vector3());
    const center = bbox.getCenter(new Three.Vector3());
    const scale = displaySize / Math.max(size.x, size.y, size.z);

    object.scale.setScalar(scale);
    object.position.set(-center.x * scale, groundLevel - bbox.min.y * scale, -center.z * scale);
  };

  const showPreviewGrid = () => {
    const { outputDimensions, voxelCount } = simulation;

    showValue('preview', `${outputDimensions.join(' × ')} of ${voxelCount.join(' × ')}`);
  };

  // NOTE Longest side of the simulation domain in meters
  const domainSize = () => {
    const size = simulation.bbox.getSize(new Three.Vector3());
    return Math.max(size.x, size.y, size.z);
  };

  // NOTE File errors show below the text when the composition has no error
  const showMessage = () => {
    const errors = fileNodes.errors();

    if (textError) {
      editor.setMessage(textError, true);
    } else {
      editor.setMessage(errors.length > 0 ? errors.join('\n') : hint, errors.length > 0);
    }
  };

  // NOTE Throws on an error. Returns true if the simulation is new.
  const applySimulation = (graph) => {
    const key = JSON.stringify(graph);

    if (key === simulationKey) {
      return false;
    }

    // NOTE Only positions or rotations changed: the simulation goes on with the nodes at their new place
    if (simulation && structureOf(graph) === simulationStructure) {
      simulation.setTransforms(graph);
      simulationKey = key;
      simulationGraph = graph;
      return false;
    }

    const next = new SimulationVolume(graph);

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

    getController('frame')?.max(simulation.state.frameCount);
    showPreviewGrid();

    return true;
  };

  // NOTE A composition with an error keeps the last simulation and files. The error shows below the text.
  // NOTE File nodes do not change the simulation. Returns the graph, or null on an error.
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

    showCollision();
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
    // NOTE The caret in the text of a node selects its gizmo
    onCaret: (offset) => nodeGizmos.select(nodeAt(composition, offset)),
  });

  // NOTE The Collision field shows the collider of the selected node. Without a collider the field is disabled.
  const showCollision = () => {
    const index = colliderIndexOf(currentGraph, selectedNode);
    const controller = getController('collision');

    controller?.enable(index !== null);
    showValue('collision', index === null || !currentGraph.nodes[index].params.ignoreCollisions);
  };

  // NOTE The simulation goes on. The flow goes through a collider without collision.
  const changeCollision = (collides) => {
    const index = colliderIndexOf(currentGraph, selectedNode);

    if (index === null) {
      return;
    }

    let text = null;

    try {
      text = setCollision(composition, index, collides);
    } catch {
      // NOTE The text has a markup error. The text and the simulation stay.
      return;
    }

    if (text === composition) {
      return;
    }

    composition = text;
    editor.setValue(text);
    clearTimeout(applyTimer);
    apply();
  };

  // NOTE Boxes that fill each loaded model: the selected model, else all models. A new collider replaces the old one.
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
        // NOTE A new collider keeps the collision of the old one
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

    // NOTE The last new collider shows its handles and its collision
    const next = apply();
    const index = next?.nodes.findIndex(({ id }) => id === colliders.at(-1).id) ?? -1;

    if (index !== -1) {
      nodeGizmos.select(index);
    }
  };

  // NOTE A gizmo drag writes the node position and rotation to the text, and the simulation follows at once
  const nodeGizmos = createNodeGizmos({
    onSelect: (index) => {
      selectedNode = index;
      showCollision();
    },
    onTransform: (index, type, transform) => {
      let text = null;

      try {
        text = setTransform(composition, index, type, transform);
      } catch {
        // NOTE The text has a markup error. The text and the simulation stay.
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

  // NOTE A loaded file shows its content box. A file that fails shows its error.
  const fileNodes = createFileNodes({
    scene,
    onChange: () => {
      nodeGizmos.setBounds(fileNodes.bounds());
      showMessage();
    },
  });

  // NOTE Where the pointer drops: on the floor of the domain, inside the domain, in simulation space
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

  // NOTE Each GLTF, FBX and WVDB file is a new node at the drop point. Other files are resources of a GLTF or FBX.
  // NOTE The files of one drop stand in a row along the X axis.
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

    // NOTE The last new node shows its move and rotate handles
    const graph = apply();

    if (graph) {
      nodeGizmos.select(graph.nodes.length - 1);
    }
  };

  const fileDrop = createFileDrop({
    text: 'Drop GLTF, FBX or WVDB files',
    onDrop: dropFiles,
  });

  // NOTE The GUI follows the playback
  const updatePlayback = () => {
    const { playing, frame, seekTarget, time } = simulation.state;
    if (playName !== (playing ? 'Pause' : 'Play')) {
      playName = playing ? 'Pause' : 'Play';
      getController('play')?.name(playName);
    }

    showValue('frame', seekTarget ?? frame);
    showValue('time', seekTarget !== null ? 'Simulating...' : formatTime(time));
  };

  // NOTE Exports the frame that shows. The preview pauses on it.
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
      onProgress: (fraction) =>
        button?.name(
          fraction < 1 ? `Exporting... ${Math.floor(fraction * 100)}%` : 'Writing WVDB...',
        ),
    })
      .then((bytes) => downloadFile(bytes, `creator_frame_${String(target).padStart(4, '0')}.wvdb`))
      .catch((error) => {
        // NOTE The demo closed. Its cleanup stopped the export.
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
      updatePlayback();
    }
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
            // NOTE The GUI calls onChange with the default value. That keeps the edited text.
            if (value === activeScene) {
              return;
            }

            activeScene = value;
            composition = scenes[value];
            editor.setValue(composition);
            clearTimeout(applyTimer);
            apply();
          },
        },
      ],
    },
    {
      folder: 'Playback',
      children: [
        {
          id: 'play',
          name: playName,
          onClick: () => {
            if (simulation?.state.playing) {
              simulation.pause();
            } else {
              simulation?.play();
            }
          },
        },
        {
          id: 'frame',
          name: 'Frame',
          defaultValue: 0,
          min: 0,
          max: 1,
          onChange: (value) => simulation?.seek(value),
        },
        {
          id: 'time',
          name: 'Time',
          defaultValue: formatTime(0),
        },
        {
          id: 'speed',
          name: 'Speed',
          defaultValue: playbackSpeed,
          min: MIN_PLAYBACK_SPEED,
          max: MAX_PLAYBACK_SPEED,
          onChange: (value) => {
            playbackSpeed = value;
            simulation?.setPlaybackSpeed(value);
            schedulePersist();
          },
        },
        {
          // NOTE Output voxels of the preview, of the simulation voxels
          id: 'preview',
          name: 'Preview Grid',
          defaultValue: '',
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
        {
          // NOTE Collision of the selected collider, or of the collider of the selected shape
          id: 'collision',
          name: 'Collision',
          defaultValue: true,
          onChange: changeCollision,
        },
      ],
    },
    {
      folder: 'Export',
      children: [
        {
          // NOTE The frame that shows, simulated again at full quality
          id: 'export',
          name: exportName,
          onClick: startExport,
        },
      ],
    },
    {
      folder: 'Scene',
      children: [
        {
          ...lights.lightSetupField,
          defaultValue: lightSetup,
          onChange: (value) => {
            lightSetup = value;
            lights.lightSetupField.onChange(value);
            schedulePersist();
          },
        },
      ],
    },
  ]);

  getController('frame')?.step(1);
  getController('time')?.disable();
  getController('preview')?.disable();
  getController('collision')?.disable();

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
    nodeGizmos.dispose();
    fileDrop.dispose();
    fileNodes.dispose();
    editor.dispose();
  });

  // NOTE The solver runs in WebGPU compute shaders. WebGLRenderer has no init.
  Promise.all([renderer.init?.(), restoreEditingState()]).then(() => {
    // NOTE The user can change the demo before the renderer is ready
    if (!active) {
      return;
    }

    // NOTE The GUI and the text show the saved editing state
    editor.setValue(composition);
    showValue('scene', activeScene);
    showValue('speed', playbackSpeed);

    // NOTE A saved light setup that the field does not have is not used
    if (!Object.values(lights.lightSetupField.options).includes(lightSetup)) {
      lightSetup = lights.lightSetupField.defaultValue;
    }

    if (getController('lightSetup')?.getValue() !== lightSetup) {
      getController('lightSetup')?.setValue(lightSetup);
    }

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
