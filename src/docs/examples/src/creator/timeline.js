const TIMELINE_HEIGHT = 78;

const headerHeight = 28;
const rulerHeight = 22;

const startViewFrames = 250;
const minViewFrames = 10;
const zoomStep = 1.15;

const colors = {
  header: '#2a2a2a',
  ruler: '#151515',
  track: '#292929',
  gridMajor: '#222222',
  gridMinor: '#262626',
  text: '#b8b8b8',
  playhead: '#4772b3',
  playheadText: '#ffffff',
  cache: '#4772b3',
};

const style = `
.creator-timeline {
  position: fixed;
  left: 0;
  right: 0;
  height: ${TIMELINE_HEIGHT}px;
  display: flex;
  flex-direction: column;
  background-color: ${colors.track};
  border-top: 1px solid #161616;
  z-index: 3;
  font: 11px/1 system-ui, -apple-system, 'Segoe UI', sans-serif;
  color: #d6d6d6;
  user-select: none;
}

.creator-timeline-header {
  position: relative;
  flex: 0 0 ${headerHeight}px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  background-color: ${colors.header};
}

.creator-timeline-buttons {
  display: flex;
  gap: 1px;
}

.creator-timeline-button {
  width: 26px;
  height: 20px;
  display: grid;
  place-items: center;
  padding: 0;
  background-color: #545454;
  border: 0;
  color: #e6e6e6;
  cursor: pointer;
}

.creator-timeline-button:first-child {
  border-radius: 4px 0 0 4px;
}

.creator-timeline-button:last-child {
  border-radius: 0 4px 4px 0;
}

.creator-timeline-button:hover {
  background-color: #656565;
}

.creator-timeline-button:active {
  background-color: ${colors.playhead};
}

.creator-timeline-fields {
  position: absolute;
  right: 8px;
  top: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  gap: 6px;
}

.creator-timeline-field {
  display: flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  gap: 6px;
  background-color: #545454;
  border-radius: 4px;
  color: #bdbdbd;
}

.creator-timeline-field input {
  width: 46px;
  padding: 0;
  background: none;
  border: 0;
  outline: none;
  color: #e6e6e6;
  font: inherit;
  text-align: center;
}

.creator-timeline-field:focus-within {
  background-color: #222222;
}

.creator-timeline canvas {
  position: static;
  flex: 1;
  min-height: 0;
  width: 100%;
  height: auto;
  display: block;
  cursor: ew-resize;
}
`;

const icon = (path) =>
  `<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="${path}" fill="currentColor"/></svg>`;

const icons = {
  start: icon('M2 2h2v10H2zM12 2v10L5 7z'),
  back: icon('M3 2h2v10H3zM12 2v10L6 7z'),
  play: icon('M3.5 1.5v11l9-5.5z'),
  pause: icon('M3 2h3v10H3zM8 2h3v10H8z'),
  forward: icon('M9 2h2v10H9zM2 2v10l6-5z'),
  end: icon('M10 2h2v10h-2zM2 2v10l7-5z'),
};

const tickStep = (pixelsPerFrame, minSpacing) => {
  for (let step = 1; ; step *= 10) {
    for (const factor of [1, 2, 5]) {
      if (step * factor * pixelsPerFrame >= minSpacing) return step * factor;
    }
  }
};

export const createTimeline = ({ onPlay, onPause, onSeek, onSpeed, speed, minSpeed, maxSpeed }) => {
  const styleElement = document.createElement('style');
  styleElement.textContent = style;
  document.head.appendChild(styleElement);

  const element = document.createElement('div');
  element.className = 'creator-timeline';

  const header = document.createElement('div');
  header.className = 'creator-timeline-header';

  const buttons = document.createElement('div');
  buttons.className = 'creator-timeline-buttons';
  header.appendChild(buttons);

  let state = { frame: 0, frameCount: 1, playing: false, seekTarget: null };
  let view = { start: 0, end: startViewFrames };
  let drawn = '';

  const shownFrame = () => state.seekTarget ?? state.frame;

  const seek = (frame) => onSeek(Math.round(Math.min(Math.max(frame, 0), state.frameCount)));

  const addButton = (title, svg, onClick) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'creator-timeline-button';
    button.title = title;
    button.innerHTML = svg;
    button.addEventListener('click', onClick);
    buttons.appendChild(button);
    return button;
  };

  addButton('Jump to Start', icons.start, () => seek(0));
  addButton('Previous Frame', icons.back, () => seek(shownFrame() - 1));
  const playButton = addButton('Play', icons.play, () => (state.playing ? onPause() : onPlay()));
  addButton('Next Frame', icons.forward, () => seek(shownFrame() + 1));
  addButton('Jump to End', icons.end, () => seek(state.frameCount));

  const fields = document.createElement('div');
  fields.className = 'creator-timeline-fields';

  const addField = (label, value, onCommit) => {
    const field = document.createElement('label');
    field.className = 'creator-timeline-field';
    field.textContent = label;

    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'decimal';
    input.value = value;
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') input.blur();
      if (event.key === 'Escape') {
        input.dataset.cancel = 'true';
        input.blur();
      }
    });
    input.addEventListener('blur', () => {
      const next = Number(input.value);
      if (!input.dataset.cancel && input.value.trim() !== '' && Number.isFinite(next)) onCommit(next);
      delete input.dataset.cancel;
      drawn = '';
    });
    field.appendChild(input);
    fields.appendChild(field);
    return input;
  };

  const frameInput = addField('Frame', '0', seek);
  const speedInput = addField('Speed', speed.toFixed(2), (value) => {
    const next = Math.min(Math.max(value, minSpeed), maxSpeed);
    speedInput.value = next.toFixed(2);
    onSpeed(next);
  });

  header.appendChild(fields);

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');

  element.append(header, canvas);
  document.body.appendChild(element);

  const bottomTab = document.querySelector('.bottom-tab');
  const place = () => {
    const bottom = bottomTab?.offsetHeight ?? 0;
    element.style.bottom = `${bottom}px`;
    document.body.style.setProperty('--creator-timeline-top', `${bottom + TIMELINE_HEIGHT}px`);
  };
  const resizeObserver = new ResizeObserver(place);
  if (bottomTab) resizeObserver.observe(bottomTab);
  place();

  const frameToX = (frame, width) => ((frame - view.start) / (view.end - view.start)) * width;
  const xToFrame = (x, width) => view.start + (x / width) * (view.end - view.start);

  const draw = () => {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    const frame = shownFrame();
    const key = [width, height, ratio, view.start, view.end, frame, state.frame, state.frameCount].join();

    if (key === drawn) return;
    drawn = key;

    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }

    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.fillStyle = colors.track;
    context.fillRect(0, 0, width, height);
    context.fillStyle = colors.ruler;
    context.fillRect(0, 0, width, rulerHeight);

    const pixelsPerFrame = width / (view.end - view.start);
    const major = tickStep(pixelsPerFrame, 60);
    const minor = major / (major % 5 === 0 ? 5 : 2);

    if (minor >= 1) {
      context.fillStyle = colors.gridMinor;
      for (let f = Math.ceil(view.start / minor) * minor; f <= view.end; f += minor) {
        context.fillRect(Math.round(frameToX(f, width)), rulerHeight, 1, height - rulerHeight);
      }
    }

    context.font = '11px system-ui, -apple-system, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    for (let f = Math.ceil(view.start / major) * major; f <= view.end; f += major) {
      const x = Math.round(frameToX(f, width));
      context.fillStyle = colors.gridMajor;
      context.fillRect(x, rulerHeight, 1, height - rulerHeight);
      context.fillStyle = colors.text;
      context.fillText(String(f), x, rulerHeight / 2 + 1);
    }

    context.fillStyle = colors.cache;
    context.fillRect(0, height - 3, Math.max(0, frameToX(state.frame, width)), 3);

    const endX = frameToX(state.frameCount, width);
    if (endX < width) {
      context.fillStyle = 'rgba(0, 0, 0, 0.25)';
      context.fillRect(endX, rulerHeight, width - endX, height - rulerHeight);
    }

    const x = Math.round(frameToX(frame, width));
    const label = String(frame);
    const boxWidth = Math.max(26, context.measureText(label).width + 10);
    context.fillStyle = colors.playhead;
    context.fillRect(x - 1, rulerHeight, 2, height - rulerHeight);
    context.beginPath();
    context.roundRect(x - boxWidth / 2, 2, boxWidth, rulerHeight - 4, 4);
    context.fill();
    context.fillStyle = colors.playheadText;
    context.fillText(label, x, rulerHeight / 2 + 1);
  };

  const followPlayhead = () => {
    const frame = shownFrame();
    const span = view.end - view.start;

    if (frame < view.start || frame > view.end) {
      view.start = Math.max(0, Math.min(frame - span * 0.1, state.frameCount - span));
      view.end = view.start + span;
    }
  };

  let dragging = false;

  const seekAt = (event) => {
    const rect = canvas.getBoundingClientRect();
    seek(xToFrame(event.clientX - rect.left, rect.width));
  };

  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    dragging = true;
    canvas.setPointerCapture(event.pointerId);
    seekAt(event);
  });
  canvas.addEventListener('pointermove', (event) => dragging && seekAt(event));
  canvas.addEventListener('pointerup', () => {
    dragging = false;
  });

  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const span = view.end - view.start;
      const maxSpan = Math.max(state.frameCount, minViewFrames);

      if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        const delta = ((event.deltaX || event.deltaY) / rect.width) * span;
        view.start = Math.min(Math.max(view.start + delta, 0), Math.max(0, maxSpan - span));
        view.end = view.start + span;
        return;
      }

      const pivot = xToFrame(event.clientX - rect.left, rect.width);
      const nextSpan = Math.min(
        Math.max(span * (event.deltaY > 0 ? zoomStep : 1 / zoomStep), minViewFrames),
        maxSpan,
      );
      const start = pivot - ((pivot - view.start) / span) * nextSpan;
      view.start = Math.min(Math.max(start, 0), Math.max(0, maxSpan - nextSpan));
      view.end = view.start + nextSpan;
    },
    { passive: false },
  );

  return {
    update: (next) => {
      if (next.frameCount !== state.frameCount) {
        view = { start: 0, end: Math.max(Math.min(next.frameCount, startViewFrames), minViewFrames) };
      }

      if (next.playing !== state.playing) {
        playButton.innerHTML = next.playing ? icons.pause : icons.play;
        playButton.title = next.playing ? 'Pause' : 'Play';
      }

      state = { ...next };
      followPlayhead();

      if (document.activeElement !== frameInput) frameInput.value = String(shownFrame());

      draw();
    },
    setSpeed: (value) => {
      speedInput.value = value.toFixed(2);
    },
    dispose: () => {
      resizeObserver.disconnect();
      document.body.style.removeProperty('--creator-timeline-top');
      element.remove();
      styleElement.remove();
    },
  };
};
