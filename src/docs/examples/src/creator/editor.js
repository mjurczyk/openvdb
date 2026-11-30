// NOTE Text panel of the composition markup, on the left side of the page. A demo change removes it (dispose).

const style = `
.creator-editor {
  position: fixed;
  top: 56px;
  left: 8px;
  bottom: 48px;
  width: min(460px, calc(100vw - 16px));
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  background-color: rgba(17, 17, 17, 0.92);
  border-radius: 4px;
  color: #cccccc;
  z-index: 2;
  font-size: 12px;
}

.creator-editor.closed {
  bottom: auto;
}

.creator-editor-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px;
  user-select: none;
}

.creator-editor-header button {
  background: none;
  border: 1px solid #444444;
  border-radius: 3px;
  color: #cccccc;
  font: inherit;
  cursor: pointer;
}

.creator-editor textarea {
  flex: 1;
  min-height: 0;
  margin: 0 6px;
  padding: 8px;
  resize: none;
  background-color: #1f1f1f;
  border: 1px solid #3f3f3f;
  border-radius: 3px;
  color: #e6e6e6;
  font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  tab-size: 2;
  white-space: pre;
  outline: none;
}

.creator-editor.closed textarea,
.creator-editor.closed .creator-editor-message {
  display: none;
}

.creator-editor-message {
  min-height: 1.45em;
  max-height: 30%;
  overflow: auto;
  padding: 6px 10px 8px;
  white-space: pre-wrap;
}

.creator-editor-message.error {
  color: #ff7b7b;
}
`;

// NOTE onCaret gets the caret offset after a click or a key in the text
export const createEditor = ({ value, onInput, onCaret }) => {
  const styleElement = document.createElement('style');
  styleElement.textContent = style;
  document.head.appendChild(styleElement);

  const element = document.createElement('div');
  element.className = 'creator-editor';

  const header = document.createElement('div');
  header.className = 'creator-editor-header';
  header.textContent = 'Composition';

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.textContent = 'Hide';
  toggle.addEventListener('click', () => {
    const closed = element.classList.toggle('closed');
    toggle.textContent = closed ? 'Show' : 'Hide';
  });
  header.appendChild(toggle);

  const textarea = document.createElement('textarea');
  textarea.spellcheck = false;
  textarea.autocomplete = 'off';
  textarea.value = value;
  textarea.addEventListener('input', () => onInput(textarea.value));
  ['click', 'keyup'].forEach((type) =>
    textarea.addEventListener(type, () => onCaret(textarea.selectionStart)),
  );

  // NOTE Tab adds two spaces. Without this, Tab moves the focus out of the text.
  textarea.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || event.shiftKey) {
      return;
    }

    event.preventDefault();
    textarea.setRangeText('  ', textarea.selectionStart, textarea.selectionEnd, 'end');
    onInput(textarea.value);
  });

  const message = document.createElement('div');
  message.className = 'creator-editor-message';

  element.append(header, textarea, message);
  document.body.appendChild(element);

  return {
    // NOTE Keeps the scroll and the caret. A gizmo drag changes the text in each pointer move.
    setValue: (text) => {
      const { scrollTop, selectionStart, selectionEnd } = textarea;
      textarea.value = text;
      textarea.setSelectionRange(selectionStart, selectionEnd);
      textarea.scrollTop = scrollTop;
    },
    // NOTE An error shows in red. null clears the message.
    setMessage: (text, isError = false) => {
      message.textContent = text ?? '';
      message.classList.toggle('error', isError);
    },
    dispose: () => {
      element.remove();
      styleElement.remove();
    },
  };
};
