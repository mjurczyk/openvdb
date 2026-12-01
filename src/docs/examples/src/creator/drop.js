const style = `
.creator-drop {
  position: fixed;
  inset: 0;
  display: none;
  align-items: center;
  justify-content: center;
  border: 3px dashed #ffffff;
  background-color: rgba(17, 17, 17, 0.35);
  color: #ffffff;
  font-size: 20px;
  pointer-events: none;
  z-index: 3;
}

.creator-drop.visible {
  display: flex;
}
`;

const hasFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');

export const createFileDrop = ({ text, onDrop }) => {
  const styleElement = document.createElement('style');
  styleElement.textContent = style;
  document.head.appendChild(styleElement);

  const element = document.createElement('div');
  element.className = 'creator-drop';
  element.textContent = text;
  document.body.appendChild(element);

  const show = (visible) => element.classList.toggle('visible', visible);

  const onDragOver = (event) => {
    if (!hasFiles(event)) return;

    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    show(true);
  };

  const onDragLeave = (event) => {
    if (event.relatedTarget === null) show(false);
  };

  const onWindowDrop = (event) => {
    if (!hasFiles(event)) return;

    event.preventDefault();
    show(false);
    onDrop([...event.dataTransfer.files], event);
  };

  window.addEventListener('dragover', onDragOver);
  window.addEventListener('dragleave', onDragLeave);
  window.addEventListener('drop', onWindowDrop);

  return {
    dispose: () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onWindowDrop);
      element.remove();
      styleElement.remove();
    },
  };
};
