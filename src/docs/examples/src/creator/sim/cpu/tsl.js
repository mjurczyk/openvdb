import { fractalNoiseVec3 } from './noise';

const SIZES = {
  bool: 1,
  float: 1,
  int: 1,
  uint: 1,
  vec2: 2,
  vec3: 3,
  vec4: 4,
  ivec2: 2,
  ivec3: 3,
  bvec2: 2,
  bvec3: 3,
  bvec4: 4,
  mat3: 9,
};
const INTEGER = new Set(['int', 'uint', 'ivec2', 'ivec3']);
const BOOLEAN = new Set(['bool', 'bvec2', 'bvec3', 'bvec4']);
const SWIZZLE = { x: 0, y: 1, z: 2, w: 3 };

const uniforms = [];
const buffers = [];
const helpers = { noise: fractalNoiseVec3 };
let scope = null;

const typeOf = (kind, size) => {
  if (size === 1) return kind === 'int' ? 'int' : kind === 'bool' ? 'bool' : 'float';
  return kind === 'int' ? `ivec${size}` : kind === 'bool' ? `bvec${size}` : `vec${size}`;
};
const kindOf = (type) => (INTEGER.has(type) ? 'int' : BOOLEAN.has(type) ? 'bool' : 'float');

const literal = (n) => (typeof n === 'boolean' ? String(n) : n < 0 ? `(${n})` : String(n));

const emit = (expression) => {
  if (!scope) return `(${expression})`;
  const name = `t${scope.next++}`;
  scope.lines.push(`const ${name} = ${expression};`);
  return name;
};

class Value {
  constructor(type, parts, targets = null) {
    this.type = type;
    this.parts = parts;
    this.targets = targets;
  }

  get size() {
    return SIZES[this.type];
  }

  part(i) {
    return this.parts[this.size === 1 ? 0 : i];
  }

  swizzle(keys) {
    const indices = [...keys].map((key) => SWIZZLE[key]);
    const type = typeOf(kindOf(this.type), indices.length);
    return new Value(
      type,
      indices.map((i) => this.parts[i]),
      this.targets && indices.map((i) => this.targets[i]),
    );
  }

  binary(other, operator) {
    const b = node(other, this.type);
    if (this.type === 'mat3') return this.matrixTimes(b);
    const size = Math.max(this.size, b.size);
    const kind = kindOf(this.type) === 'int' && kindOf(b.type) === 'int' ? 'int' : 'float';
    const parts = Array.from({ length: size }, (_, i) => {
      const x = this.part(i);
      const y = b.part(i);
      if (operator === '/' && kind === 'int') return emit(`Math.trunc(${x} / ${y})`);
      if (operator === '%') {
        return emit(kind === 'int' ? `${x} % ${y}` : `${x} - ${y} * Math.floor(${x} / ${y})`);
      }
      return emit(`${x} ${operator} ${y}`);
    });
    return new Value(typeOf(kind, size), parts);
  }

  matrixTimes(v) {
    const parts = [0, 1, 2].map((row) => {
      const terms = [0, 1, 2].map(
        (column) => `${this.parts[column * 3 + row]} * ${v.part(column)}`,
      );
      return emit(terms.join(' + '));
    });
    return new Value('vec3', parts);
  }

  compare(other, operator) {
    const b = node(other, this.type);
    const size = Math.max(this.size, b.size);
    const parts = Array.from({ length: size }, (_, i) =>
      emit(`${this.part(i)} ${operator} ${b.part(i)}`),
    );
    return new Value(typeOf('bool', size), parts);
  }

  map(f, kind = kindOf(this.type)) {
    return new Value(typeOf(kind, this.size), this.parts.map((part) => emit(f(part))));
  }

  add(other) {
    return this.binary(other, '+');
  }

  sub(other) {
    return this.binary(other, '-');
  }

  mul(other) {
    return this.binary(other, '*');
  }

  div(other) {
    return this.binary(other, '/');
  }

  mod(other) {
    return this.binary(other, '%');
  }

  negate() {
    return this.map((x) => `-${x}`);
  }

  abs() {
    return this.map((x) => `Math.abs(${x})`);
  }

  round() {
    return this.map((x) => `Math.round(${x})`);
  }

  greaterThan(other) {
    return this.compare(other, '>');
  }

  greaterThanEqual(other) {
    return this.compare(other, '>=');
  }

  lessThan(other) {
    return this.compare(other, '<');
  }

  lessThanEqual(other) {
    return this.compare(other, '<=');
  }

  equal(other) {
    return this.compare(other, '===');
  }

  and(other) {
    return this.compare(other, '&&');
  }

  or(other) {
    return this.compare(other, '||');
  }

  not() {
    return this.map((x) => `!${x}`, 'bool');
  }

  all() {
    return new Value('bool', [emit(this.parts.join(' && '))]);
  }

  toVar() {
    const names = this.parts.map((part) => {
      const name = `v${scope.next++}`;
      scope.lines.push(`let ${name} = ${part};`);
      return name;
    });
    return new Value(this.type, names, names);
  }

  write(value, operator = '') {
    const v = node(value, this.type);
    const parts = this.targets.map((_, i) => emit(v.part(i)));
    this.targets.forEach((target, i) => {
      const expression = operator ? `${target} ${operator} ${parts[i]}` : parts[i];
      scope.lines.push(`${target} = ${expression};`);
    });
    return this;
  }

  assign(value) {
    return this.write(value);
  }

  addAssign(value) {
    return this.write(value, '+');
  }

  subAssign(value) {
    return this.write(value, '-');
  }

  mulAssign(value) {
    return this.write(value, '*');
  }
}

['x', 'y', 'z', 'w', 'xy', 'xz', 'xyz'].forEach((keys) =>
  Object.defineProperty(Value.prototype, keys, {
    get() {
      return this.swizzle(keys);
    },
  }),
);

const node = (value, like = 'float') => {
  if (value instanceof Value) return value;
  if (typeof value === 'boolean') return new Value('bool', [literal(value)]);
  if (typeof value === 'number') {
    const kind = kindOf(like) === 'int' && Number.isInteger(value) ? 'int' : 'float';
    return new Value(kind, [literal(value)]);
  }
  throw new Error(`CPU TSL: unsupported value ${value}`);
};

const construct = (kind, size) => (...args) => {
  const parts = args.flatMap((arg) => {
    const v = node(arg);
    return v.parts.map((part) =>
      kind === 'int' && kindOf(v.type) !== 'int' ? emit(`Math.trunc(${part})`) : part,
    );
  });
  if (parts.length === 0) parts.push('0');
  const filled = parts.length === 1 ? Array(size).fill(parts[0]) : parts;
  return new Value(typeOf(kind, size), filled);
};

export const float = construct('float', 1);
export const int = construct('int', 1);
export const uint = construct('int', 1);
export const vec3 = construct('float', 3);
export const vec4 = construct('float', 4);
export const ivec3 = construct('int', 3);

const componentwise = (f) => (...args) => {
  const values = args.map((arg) => node(arg));
  const size = Math.max(...values.map((v) => v.size));
  const kind = values.every((v) => kindOf(v.type) === 'int') ? 'int' : 'float';
  const parts = Array.from({ length: size }, (_, i) => emit(f(...values.map((v) => v.part(i)))));
  return new Value(typeOf(kind, size), parts);
};

export const max = componentwise((a, b) => `Math.max(${a}, ${b})`);
export const min = componentwise((a, b) => `Math.min(${a}, ${b})`);
export const clamp = componentwise((x, a, b) => `Math.min(Math.max(${x}, ${a}), ${b})`);
export const mix = componentwise((a, b, t) => `${a} + (${b} - ${a}) * ${t}`);
export const pow = componentwise((a, b) => `Math.pow(${a}, ${b})`);
export const exp = componentwise((a) => `Math.exp(${a})`);
export const floor = componentwise((a) => `Math.floor(${a})`);
export const mod = (a, b) => node(a).mod(b);
export const smoothstep = (edge0, edge1, x) => {
  const t = clamp(node(x).sub(edge0).div(node(edge1).sub(edge0)), 0, 1);
  return t.mul(t).mul(float(3).sub(t.mul(2)));
};

export const dot = (a, b) => {
  const x = node(a);
  const y = node(b);
  return new Value('float', [emit(x.parts.map((part, i) => `${part} * ${y.part(i)}`).join(' + '))]);
};
export const length = (a) => {
  const x = node(a);
  return new Value('float', [emit(`Math.sqrt(${x.parts.map((p) => `${p} * ${p}`).join(' + ')})`)]);
};
export const cross = (a, b) => {
  const [ax, ay, az] = node(a).parts;
  const [bx, by, bz] = node(b).parts;
  return new Value('vec3', [
    emit(`${ay} * ${bz} - ${az} * ${by}`),
    emit(`${az} * ${bx} - ${ax} * ${bz}`),
    emit(`${ax} * ${by} - ${ay} * ${bx}`),
  ]);
};
export const select = (condition, a, b) => {
  const c = node(condition);
  const x = node(a);
  const y = node(b, x.type);
  const size = Math.max(x.size, y.size);
  const parts = Array.from({ length: size }, (_, i) =>
    emit(`${c.part(i)} ? ${x.part(i)} : ${y.part(i)}`),
  );
  return new Value(size === x.size ? x.type : y.type, parts);
};

export const mx_fractal_noise_vec3 = (p, octaves = 3, lacunarity = 2, diminish = 0.5) => {
  const v = node(p);
  const settings = [octaves, lacunarity, diminish].map((value) => node(value).part(0));
  const args = [...v.parts, ...settings];
  const result = emit(`H.noise(${args.join(', ')})`);
  return new Value('vec3', [0, 1, 2].map((i) => emit(`${result}[${i}]`)));
};

export const instanceIndex = new Value('int', ['i']);

const STRIDES = { float: 1, uint: 1, vec4: 4 };

const createBuffer = (array, stride) => {
  const id = buffers.length;
  const buffer = {
    array,
    stride,
    element(index) {
      const at = emit(`${node(index, 'int').part(0)} * ${stride}`);
      const targets = Array.from({ length: stride }, (_, c) => `B[${id}][${at} + ${c}]`);
      return new Value(stride === 1 ? 'float' : `vec${stride}`, targets, targets);
    },
  };
  buffers.push(buffer);
  return buffer;
};

export const instancedArray = (countOrData, type) => {
  const stride = STRIDES[type];
  const array =
    typeof countOrData === 'number' ? new Float32Array(countOrData * stride) : countOrData;
  return createBuffer(array, stride);
};

export const uniformArray = (values, type) => {
  const stride = STRIDES[type];
  return createBuffer(Float32Array.from(values.flatMap((v) => v.toArray())), stride);
};

export const uniform = (value) => {
  const id = uniforms.length;
  const holder = { value };
  uniforms.push(holder);
  let type = 'float';
  let parts = [`U[${id}].value`];
  if (value?.isVector3) {
    type = 'vec3';
    parts = ['x', 'y', 'z'].map((key) => `U[${id}].value.${key}`);
  } else if (value?.isMatrix3) {
    type = 'mat3';
    parts = Array.from({ length: 9 }, (_, i) => `U[${id}].value.elements[${i}]`);
  }
  const v = new Value(type, parts);
  Object.defineProperty(v, 'value', {
    get: () => holder.value,
    set: (next) => {
      holder.value = next;
    },
  });
  return v;
};

export const If = (condition, body) => {
  scope.lines.push(`if (${node(condition).part(0)}) {`);
  body();
  scope.lines.push('}');
};

export const Loop = (count, body) => {
  const name = `l${scope.next++}`;
  scope.lines.push(`for (let ${name} = 0; ${name} < ${node(count, 'int').part(0)}; ${name}++) {`);
  body({ i: new Value('int', [name]) });
  scope.lines.push('}');
};

const compileKernel = (body, count) => {
  scope = { lines: [], next: 0 };
  try {
    body();
    const source = `for (let i = 0; i < count; i++) {\n${scope.lines.join('\n')}\n}`;
    return { run: new Function('B', 'U', 'H', 'count', source), source };
  } finally {
    scope = null;
  }
};

export const Fn = (body) => () => ({
  compute: (count) => {
    let kernel = null;
    return {
      count,
      run() {
        kernel ??= compileKernel(body, count);
        kernel.run(
          buffers.map((buffer) => buffer.array),
          uniforms,
          helpers,
          count,
        );
      },
      get source() {
        kernel ??= compileKernel(body, count);
        return kernel.source;
      },
      dispose() {},
    };
  },
});
