import * as Three from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clone as cloneModel } from 'three/examples/jsm/utils/SkeletonUtils.js';
import dracoWasmUrl from 'three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url';
import dracoWrapper from 'three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?raw';
import { WVDBAnimationLoader } from 'three-openvdb';
import { fitColliderBoxes, modelTriangles } from './autoCollider';
import { isFileNode } from './composition';
import { FLAME_PROPS } from './sim/SimulationVolume';

// NOTE Dropped files in the scene: GLTF and FBX models (<Model>), WVDB volumes (<Volume>).
// NOTE Each file node shows its own copy of the file. Its content stands with its bottom center on the node origin.

const tagsByExtension = { gltf: 'Model', glb: 'Model', fbx: 'Model', wvdb: 'Volume' };

// NOTE Dropped files by name, also the resources of a .gltf (.bin, textures). They stay when the user opens another demo.
const droppedFiles = new Map();

// NOTE Element tag of a file that can be a node, or null
export const fileTagOf = (name) => tagsByExtension[name.split('.').pop().toLowerCase()] ?? null;

export const addDroppedFiles = (files) =>
  files.forEach((file) => droppedFiles.set(file.name, file));

export const getDroppedFile = (name) => droppedFiles.get(name);

export const listDroppedFiles = () => [...droppedFiles.values()];

// NOTE Files that the page did not keep in IndexedDB (storage.js), by name: the message for the user
let notKeptFiles = {};

export const getNotKeptFiles = () => notKeptFiles;

export const setNotKeptFiles = (reasons) => {
  notKeptFiles = reasons;
};

// NOTE Error of a file that is not dropped in this page
const missingFileError = (name) => notKeptFiles[name] ?? `drop "${name}" onto the window`;

// NOTE Geometries, materials and textures of a loaded model. Copies of the model use the same ones.
const disposeModel = (object) =>
  object.traverse(({ geometry, material }) => {
    geometry?.dispose();
    [material].flat().forEach((each) => {
      if (!each) return;
      Object.values(each).forEach((value) => value?.isTexture && value.dispose());
      each.dispose();
    });
  });

// NOTE onChange runs when a file loads or fails. Then bounds and errors change.
export const createFileNodes = ({ scene, onChange }) => {
  // NOTE In simulation space, placed as the simulation volume
  const group = new Three.Group();
  // NOTE Object URL of each dropped file
  const urls = new Map();
  // NOTE Promise of { object, box } for each model file
  const models = new Map();
  // NOTE { type, name, source, id, index, root, content, box, colliderBoxes, error, disposed, dispose } of each file node
  let entries = [];
  let dracoLoader = null;
  let dracoWrapperUrl = null;

  scene.add(group);

  const urlOf = (file) => {
    if (!urls.has(file)) urls.set(file, URL.createObjectURL(file));
    return urls.get(file);
  };

  // NOTE A .gltf or an FBX asks for its resources by name. They are dropped files.
  const manager = new Three.LoadingManager();
  manager.setURLModifier((url) => {
    if (/^(blob|data):/i.test(url)) return url;

    let name = url.split(/[?#]/)[0].split(/[\\/]/).pop();
    try {
      name = decodeURIComponent(name);
    } catch {
      // NOTE Not an encoded name. It stays as it is.
    }

    const file = droppedFiles.get(name);
    return file ? urlOf(file) : url;
  });

  const parseGLTF = (buffer) => {
    // NOTE The Draco decoder files are in the demo. The dev server changes JS files, so the wrapper is text.
    if (!dracoLoader) {
      dracoWrapperUrl = URL.createObjectURL(new Blob([dracoWrapper], { type: 'text/javascript' }));
      dracoLoader = new DRACOLoader().setDecoderPath({ js: dracoWrapperUrl, wasm: dracoWasmUrl });
    }

    const loader = new GLTFLoader(manager)
      .setDRACOLoader(dracoLoader)
      .setMeshoptDecoder(MeshoptDecoder);

    return new Promise((resolve, reject) => loader.parse(buffer, '', resolve, reject)).then(
      (gltf) => gltf.scene ?? gltf.scenes[0],
    );
  };

  // NOTE GLTF is in meters. FBX UnitScaleFactor is centimeters for each unit.
  const parseModel = async (file) => {
    const buffer = await file.arrayBuffer();
    const object = new Three.Group();

    if (file.name.toLowerCase().endsWith('.fbx')) {
      const fbx = new FBXLoader(manager).parse(buffer, '');
      object.add(fbx);
      object.scale.setScalar((fbx.userData.unitScaleFactor ?? 1) / 100);
    } else {
      object.add(await parseGLTF(buffer));
    }

    object.traverse((child) => {
      if (child.isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    object.updateMatrixWorld(true);

    return { object, box: new Three.Box3().setFromObject(object) };
  };

  const loadModel = (file) => {
    if (!models.has(file)) models.set(file, parseModel(file));
    return models.get(file);
  };

  // NOTE Moves the content so that its bottom center is on the node origin. box is the content box before.
  const standOnOrigin = (entry, object, box) => {
    const offset = box.isEmpty()
      ? new Three.Vector3()
      : new Three.Vector3(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);

    object.position.add(offset);
    entry.box = box.clone().translate(offset);
    entry.content.add(object);
  };

  const fail = (entry, error) => {
    if (entry.disposed) return;

    console.error(`Creator: could not load ${entry.name}`, error);
    entry.error = `could not load "${entry.name}". ${error?.message ?? error}`;
    onChange();
  };

  const loadModelEntry = (entry) => {
    loadModel(entry.source).then(
      ({ object, box }) => {
        if (entry.disposed) return;

        standOnOrigin(entry, cloneModel(object), box);
        onChange();
      },
      (error) => fail(entry, error),
    );
  };

  // NOTE One frame. The flames grid is the emission, with the same values as the simulation preview.
  const loadVolumeEntry = (entry) => {
    const animation = new WVDBAnimationLoader()
      .setOptions({ levelSets: 'surface', emissiveGrid: 'flames' })
      .load(
        [urlOf(entry.source)],
        () => {
          if (entry.disposed) return;

          standOnOrigin(entry, animation, animation.bbox);
          onChange();
        },
        null,
        (error) => fail(entry, error),
      );

    animation.temperatureRange = FLAME_PROPS.temperatureRange;
    animation.emissiveIntensity = FLAME_PROPS.emissiveIntensity;
    // NOTE dispose() also stops the download
    entry.dispose = () => animation.dispose();
  };

  const createEntry = (type, name, source) => {
    const root = new Three.Group();
    const content = new Three.Group();
    const entry = {
      type,
      name,
      source,
      root,
      content,
      box: null,
      // NOTE Collider boxes of a model in content space, made on the first request
      colliderBoxes: null,
      error: source ? null : missingFileError(name),
      disposed: false,
      dispose: () => {},
    };

    root.add(content);
    group.add(root);

    if (source && type === 'File: Model') loadModelEntry(entry);
    if (source && type === 'File: Volume') loadVolumeEntry(entry);

    return entry;
  };

  const disposeEntry = (entry) => {
    entry.disposed = true;
    entry.root.removeFromParent();
    entry.dispose();
  };

  return {
    group,

    // NOTE Scene objects for the file nodes of a graph. A node with the same file keeps its loaded copy.
    update: (graph) => {
      const unused = [...entries];

      entries = graph.nodes.flatMap((node, index) => {
        if (!isFileNode(node)) return [];

        const { file, position = [0, 0, 0], rotation = [0, 0, 0], scale = 1 } = node.params;
        const source = droppedFiles.get(file);
        const reused = unused.findIndex(
          (entry) => entry.type === node.type && entry.name === file && entry.source === source,
        );
        const entry =
          reused === -1 ? createEntry(node.type, file, source) : unused.splice(reused, 1)[0];

        entry.id = node.id;
        entry.index = index;
        entry.root.position.fromArray(position);
        entry.root.rotation.set(
          ...rotation.map((degrees) => Three.MathUtils.degToRad(degrees)),
          'XYZ',
        );
        entry.content.scale.setScalar(scale);

        return [entry];
      });

      unused.forEach(disposeEntry);
    },

    // NOTE Content box of each file node in node space, by graph node index. null while the file loads.
    bounds: () => {
      const bounds = [];

      entries.forEach(({ index, box, content }) => {
        content.updateMatrix();
        bounds[index] = box && !box.isEmpty() ? box.clone().applyMatrix4(content.matrix) : null;
      });

      return bounds;
    },

    // NOTE Approximate collider boxes { center, size } of a model node in node space, by graph node index.
    // NOTE null while the file loads, if it failed, or for a volume node.
    colliderBoxes: (index) => {
      const entry = entries.find((each) => each.index === index);

      if (entry?.type !== 'File: Model' || !entry.box) {
        return null;
      }

      entry.colliderBoxes ??= fitColliderBoxes(modelTriangles(entry.content));

      const scale = entry.content.scale.x;

      return entry.colliderBoxes.map(({ center, size }) => ({
        center: center.clone().multiplyScalar(scale),
        size: size.clone().multiplyScalar(scale),
      }));
    },

    // NOTE A resource of a model (.bin, texture) that was not kept shows while the scene has a model
    errors: () => {
      const hasModel = entries.some(({ type }) => type === 'File: Model');
      const resources = Object.entries(notKeptFiles)
        .filter(([name]) => hasModel && !fileTagOf(name) && !droppedFiles.has(name))
        .map(([, reason]) => `Resource: ${reason}`);

      return [
        ...entries
          .filter(({ error }) => error)
          .map(({ type, id, error }) => `${type} "${id}": ${error}`),
        ...resources,
      ];
    },

    dispose: () => {
      entries.forEach(disposeEntry);
      entries = [];
      models.forEach((model) =>
        model.then(
          ({ object }) => disposeModel(object),
          () => {},
        ),
      );
      models.clear();
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
      dracoLoader?.dispose();
      if (dracoWrapperUrl) URL.revokeObjectURL(dracoWrapperUrl);
      group.removeFromParent();
    },
  };
};
