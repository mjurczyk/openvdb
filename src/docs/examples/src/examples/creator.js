import * as Three from 'three';
import { renderer } from '../main';
import { getController, setGuiFields, setDemoCleanup } from '../utils/gui';
import { createSunHemiLights } from '../utils/lights';
import { groundLevel } from '../utils/resources';
import { compose, listTags } from '../creator/composition';
import { createEditor } from '../creator/editor';
import { scenes } from '../creator/scenes';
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
const hint = `Elements: ${listTags()}. Props are EmberGen node params.`;

// NOTE The composition stays when the user opens another demo and comes back
let activeScene = Object.keys(scenes)[0];
let composition = scenes[activeScene];
let playbackSpeed = 1.0;

// NOTE Simulated time as m:ss
const formatTime = (seconds) => {
  const whole = Math.floor(seconds);

  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

// NOTE Shows a value in a GUI field without its onChange
const showValue = (id, value) => {
  const controller = getController(id);

  if (controller && controller.object[id] !== value) {
    controller.object[id] = value;
    controller.updateDisplay();
  }
};

export const exampleCreator = ({ scene }) => {
  let simulation = null;
  // NOTE Graph document of the simulation, as JSON. The same graph does not build the simulation again.
  let simulationKey = null;
  let applyTimer = null;
  let frameId = null;
  let active = true;
  // NOTE The renderer has WebGPU. The simulation can run.
  let ready = false;
  let playName = 'Pause';

  // NOTE Sun and hemisphere light, and the "Lights" field (utils/lights.js)
  const lights = createSunHemiLights(scene);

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

  // NOTE A composition with an error keeps the last simulation. The error shows below the text.
  const apply = () => {
    if (!ready) {
      return;
    }

    let graph = null;
    let next = null;

    try {
      graph = compose(composition);
    } catch (error) {
      editor.setMessage(error.message, true);
      return;
    }

    const key = JSON.stringify(graph);

    if (key === simulationKey) {
      editor.setMessage(hint);
      return;
    }

    try {
      next = new SimulationVolume(graph);
    } catch (error) {
      editor.setMessage(error.message, true);
      return;
    }

    if (simulation) {
      scene.remove(simulation.object);
      simulation.dispose();
    }

    simulation = next;
    simulationKey = key;
    simulation.setPlaybackSpeed(playbackSpeed);
    placeVolume(simulation);
    scene.add(simulation.object);

    getController('frame')?.max(simulation.state.frameCount);
    showPreviewGrid();
    editor.setMessage(hint);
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
    },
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
      folder: 'Scene',
      children: [lights.lightSetupField],
    },
  ]);

  getController('frame')?.step(1);
  getController('time')?.disable();
  getController('preview')?.disable();

  setDemoCleanup(() => {
    active = false;
    cancelAnimationFrame(frameId);
    clearTimeout(applyTimer);
    simulation?.dispose();
    simulation = null;
    editor.dispose();
  });

  // NOTE The solver runs in WebGPU compute shaders. WebGLRenderer has no init.
  Promise.resolve(renderer.init?.()).then(() => {
    // NOTE The user can change the demo before the renderer is ready
    if (!active) {
      return;
    }

    if (renderer.isWebGLRenderer || renderer.backend?.isWebGLBackend) {
      editor.setMessage('The simulation needs WebGPU. This browser or renderer uses WebGL.', true);
      return;
    }

    ready = true;
    apply();
    frameId = requestAnimationFrame(animate);
  });
};
