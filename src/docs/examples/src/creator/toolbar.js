const style = `
.creator-toolbar {
  position: fixed;
  left: 8px;
  right: 8px;
  bottom: calc(var(--creator-timeline-top, 78px) + 8px);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  z-index: 3;
  pointer-events: none;
  font: 12px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif;
}

.creator-toolbar-message {
  max-width: min(640px, 100%);
  padding: 6px 10px;
  background-color: rgba(17, 17, 17, 0.92);
  border-radius: 4px;
  color: #ff7b7b;
  white-space: pre-wrap;
  pointer-events: auto;
}

.creator-toolbar-message:empty {
  display: none;
}

.creator-toolbar-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  pointer-events: auto;
}

.creator-toolbar-button {
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  padding: 0;
  background-color: rgba(42, 42, 42, 0.95);
  border: 1px solid #161616;
  border-radius: 4px;
  color: var(--creator-toolbar-color, #e6e6e6);
  cursor: pointer;
}

.creator-toolbar-button:hover {
  background-color: #3a3a3a;
}

.creator-toolbar-button:active {
  background-color: #4772b3;
}

.creator-toolbar-button:disabled {
  opacity: 0.35;
  cursor: default;
  background-color: rgba(42, 42, 42, 0.95);
}

.creator-toolbar-gap {
  width: 8px;
}
`;

export const createToolbar = (groups) => {
  const styleElement = document.createElement('style');
  styleElement.textContent = style;
  document.head.appendChild(styleElement);

  const element = document.createElement('div');
  element.className = 'creator-toolbar';

  const message = document.createElement('div');
  message.className = 'creator-toolbar-message';

  const row = document.createElement('div');
  row.className = 'creator-toolbar-buttons';

  const buttons = new Map();

  groups.forEach((group, index) => {
    if (index > 0) {
      const gap = document.createElement('div');
      gap.className = 'creator-toolbar-gap';
      row.appendChild(gap);
    }

    group.forEach(({ id, title, icon, color, onClick }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'creator-toolbar-button';
      button.title = title;
      button.innerHTML = icon;
      button.style.setProperty('--creator-toolbar-color', color);
      button.addEventListener('click', onClick);
      row.appendChild(button);
      buttons.set(id, button);
    });
  });

  element.append(message, row);
  document.body.appendChild(element);

  return {
    setEnabled: (id, enabled) => {
      const button = buttons.get(id);

      if (button) button.disabled = !enabled;
    },
    setMessage: (text) => {
      message.textContent = text ?? '';
    },
    dispose: () => {
      element.remove();
      styleElement.remove();
    },
  };
};
