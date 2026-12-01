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

const tagsByExtension = { gltf: 'Model', glb: 'Model', fbx: 'Model', wvdb: 'Volume' };

const droppedFiles = new Map();

export const fileTagOf = (name) => tagsByExtension[name.split('.').pop().toLowerCase()] ?? null;

export const addDroppedFiles = (files) =>
  files.forEach((file) => droppedFiles.set(file.name, file));

export const getDroppedFile = (name) => droppedFiles.get(name);

export const listDroppedFiles = () => [...droppedFiles.values()];

let notKeptFiles = {};

export const getNotKeptFiles = () => notKeptFiles;

export const setNotKeptFiles = (reasons) => {
  notKeptFiles = reasons;
};

const missingFileError = (name) => notKeptFiles[name] ?? `drop "${name}" onto the window`;

const disposeModel = (object) =>
  object.traverse(({ geometry, material }) => {
    geometry?.dispose();
    [material].flat().forEach((each) => {
      if (!each) return;
      Object.values(each).forEach((value) => value?.isTexture && value.dispose());
      each.dispose();
    });
  });

export const createFileNodes = ({ scene, onChange }) => {
  const group = new Three.Group();
  const urls = new Map();
  const models = new Map();
  let entries = [];
  let dracoLoader = null;
  let dracoWrapperUrl = null;

  scene.add(group);

  const urlOf = (file) => {
    if (!urls.has(file)) urls.set(file, URL.createObjectURL(file));
    return urls.get(file);
  };

  const manager = new Three.LoadingManager();
  manager.setURLModifier((url) => {
    if (/^(blob|data):/i.test(url)) return url;

    let name = url.split(/[?#]/)[0].split(/[\\/]/).pop();
    try {
      name = decodeURIComponent(name);
    } catch {
    }

    const file = droppedFiles.get(name);
    return file ? urlOf(file) : url;
  });

  const parseGLTF = (buffer) => {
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

    animation.temperatureRange = [600, 7000];
    animation.emissiveIntensity = 25;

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
    bounds: () => {
      const bounds = [];

      entries.forEach(({ index, box, content }) => {
        content.updateMatrix();
        bounds[index] = box && !box.isEmpty() ? box.clone().applyMatrix4(content.matrix) : null;
      });

      return bounds;
    },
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
