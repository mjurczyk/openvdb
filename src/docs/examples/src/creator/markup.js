// NOTE Parser of the JSX-like composition markup. It does not run code: attribute values are literals.
// NOTE <Tag name="text" count={1} list={[1, 2]} object={{ key: true }} flag />, children, {/* comments */}

const isNameStart = (char) => /[A-Za-z_$]/.test(char);
const isNameChar = (char) => /[A-Za-z0-9_$.-]/.test(char);

// NOTE Returns the root element: { tag, props, children, line, start, end, propRanges, propsEnd }.
// NOTE start and end are source offsets of the element. propRanges has the [start, end] offsets of each attribute.
// NOTE propsEnd is the offset after the last attribute, or after the tag name.
export const parseMarkup = (source) => {
  let index = 0;

  const fail = (message, at = index) => {
    const before = source.slice(0, at).split('\n');
    throw new Error(
      `Line ${before.length}, column ${before[before.length - 1].length + 1}: ${message}`,
    );
  };

  const peek = (text) => source.startsWith(text, index);

  const expect = (text) => {
    if (!peek(text)) {
      fail(`expected "${text}"`);
    }

    index += text.length;
  };

  const lineAt = (at) => source.slice(0, at).split('\n').length;

  // NOTE Whitespace and JavaScript comments, between attributes and inside values
  const skipSpace = () => {
    for (;;) {
      if (/\s/.test(source[index] ?? '')) {
        index++;
      } else if (peek('//')) {
        const end = source.indexOf('\n', index);
        index = end === -1 ? source.length : end;
      } else if (peek('/*')) {
        const end = source.indexOf('*/', index + 2);

        if (end === -1) {
          fail('the comment has no end "*/"');
        }

        index = end + 2;
      } else {
        return;
      }
    }
  };

  const readName = () => {
    const start = index;

    if (!isNameStart(source[index] ?? '')) {
      fail('expected a name');
    }

    while (index < source.length && isNameChar(source[index])) {
      index++;
    }

    return source.slice(start, index);
  };

  const readString = () => {
    const quote = source[index];
    const start = index;
    index++;

    let value = '';

    while (source[index] !== quote) {
      if (index >= source.length || source[index] === '\n') {
        fail('the text has no end quote', start);
      }

      if (source[index] === '\\') {
        index++;
      }

      value += source[index];
      index++;
    }

    index++;

    return value;
  };

  const readNumber = () => {
    const match = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(source.slice(index));

    if (!match) {
      fail('expected a value');
    }

    index += match[0].length;

    return Number(match[0]);
  };

  // NOTE Literal values: numbers, text, true, false, arrays and objects
  const readValue = () => {
    skipSpace();

    const char = source[index];

    if (char === '"' || char === "'") {
      return readString();
    }

    if (char === '[') {
      index++;

      const values = [];

      for (;;) {
        skipSpace();

        if (peek(']')) {
          index++;
          return values;
        }

        values.push(readValue());
        skipSpace();

        if (!peek(']')) {
          expect(',');
        }
      }
    }

    if (char === '{') {
      index++;

      const object = {};

      for (;;) {
        skipSpace();

        if (peek('}')) {
          index++;
          return object;
        }

        const key = source[index] === '"' || source[index] === "'" ? readString() : readName();
        skipSpace();
        expect(':');
        object[key] = readValue();
        skipSpace();

        if (!peek('}')) {
          expect(',');
        }
      }
    }

    if (isNameStart(char ?? '')) {
      const start = index;
      const name = readName();

      if (name === 'true' || name === 'false') {
        return name === 'true';
      }

      fail(`"${name}" is not a value. Use a number, "text", true, false, [ ] or { }.`, start);
    }

    return readNumber();
  };

  const readAttributeValue = () => {
    if (peek('"') || peek("'")) {
      return readString();
    }

    expect('{');
    const value = readValue();
    skipSpace();
    expect('}');

    return value;
  };

  const readElement = () => {
    const start = index;
    expect('<');
    const tag = readName();
    const props = {};
    const propRanges = {};
    let propsEnd = index;
    const element = (children) => ({
      tag,
      props,
      children,
      line: lineAt(start),
      start,
      end: index,
      propRanges,
      propsEnd,
    });

    for (;;) {
      skipSpace();

      if (peek('/>')) {
        index += 2;
        return element([]);
      }

      if (peek('>')) {
        index++;
        break;
      }

      if (peek('<') || index >= source.length) {
        fail(`<${tag}> has no end ">" or "/>"`, start);
      }

      const nameStart = index;
      const name = readName();
      let end = index;

      if (name in props) {
        fail(`<${tag}> has "${name}" two times`, nameStart);
      }

      skipSpace();

      // NOTE An attribute without a value is true, as in JSX
      if (peek('=')) {
        index++;
        skipSpace();
        props[name] = readAttributeValue();
        end = index;
      } else {
        props[name] = true;
      }

      propRanges[name] = [nameStart, end];
      propsEnd = end;
    }

    const children = [];

    for (;;) {
      while (/\s/.test(source[index] ?? '')) {
        index++;
      }

      if (index >= source.length) {
        fail(`<${tag}> has no closing tag </${tag}>`, start);
      }

      if (peek('</')) {
        index += 2;
        const closeStart = index;
        const closeTag = readName();

        if (closeTag !== tag) {
          fail(`expected </${tag}>, not </${closeTag}>`, closeStart);
        }

        skipSpace();
        expect('>');

        return element(children);
      }

      if (peek('{')) {
        // NOTE {/* comment */} in children, as in JSX
        index++;
        skipSpace();
        expect('}');
      } else if (peek('<')) {
        children.push(readElement());
      } else {
        fail(`text is not allowed in <${tag}>. Use elements only.`);
      }
    }
  };

  skipSpace();

  if (index >= source.length) {
    fail('the composition is empty. Add a <Simulation> element.');
  }

  if (!peek('<')) {
    fail('expected an element, for example <Simulation>');
  }

  const root = readElement();
  skipSpace();

  if (index < source.length) {
    fail('only one root element is allowed');
  }

  return root;
};
