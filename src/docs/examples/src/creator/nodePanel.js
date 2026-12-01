import { fieldsOf } from './nodeFields';

const axes = ['X', 'Y', 'Z'];

const closedFolders = new Map();

const nameOf = (key) => key.replace(/([A-Z])/g, ' $1').replace(/^./, (char) => char.toUpperCase());

const addNumber = (folder, label, value, { min, max, step }, onChange) => {
  const controller = folder.add({ [label]: value }, label);

  if (min !== undefined) controller.min(min);
  if (max !== undefined) controller.max(max);
  if (step !== undefined) controller.step(step);

  controller.onFinishChange(onChange);
};

const addField = (folder, field, value, write, context) => {
  const name = nameOf(field.key);

  if (field.kind === 'number') {
    addNumber(folder, name, value, field, write);
  } else if (field.kind === 'boolean') {
    folder.add({ [name]: value }, name).onChange(write);
  } else if (field.kind === 'choice') {
    folder.add({ [name]: value }, name, field.options).onChange(write);
  } else if (field.kind === 'choices') {
    value.forEach((each, axis) =>
      folder
        .add({ [`${name} ${axes[axis]}`]: each }, `${name} ${axes[axis]}`, field.options)
        .onChange((next) => write(value.map((old, index) => (index === axis ? next : old)))),
    );
  } else if (field.kind === 'vector' || field.kind === 'range') {
    const labels = field.kind === 'vector' ? axes : ['Min', 'Max'];

    value.forEach((each, index) =>
      addNumber(
        folder,
        `${name} ${labels[index]}`,
        each,
        { ...field, step: field.steps?.[index] ?? field.step },
        (next) => write(value.map((old, at) => (at === index ? next : old))),
      ),
    );
  } else if (field.kind === 'object') {
    const values = context.params[field.key] ?? {};
    const child = addFolder(folder, name);

    addFields(
      child,
      field.fields,
      values,
      (key, next) => write({ ...values, [key]: next }),
      context,
    );
  }
};

const addFolder = (parent, title) => {
  const folder = parent.addFolder(title);

  if (closedFolders.get(title) ?? true) folder.close();
  folder.onOpenClose((changed) => {
    if (changed === folder) closedFolders.set(title, changed._closed);
  });

  return folder;
};

const addFields = (folder, fields, values, write, context) =>
  fields
    .filter(({ when }) => !when || when(context))
    .forEach((field) => {
      if (field.kind === 'group') {
        addFields(addFolder(folder, field.name), field.fields, values, write, context);
        return;
      }

      addField(
        folder,
        field,
        values[field.key] ?? field.fallback,
        (next) => write(field.key, next),
        context,
      );
    });

export const fillNodeFolder = (folder, node, simulation, onChange) => {
  if (!folder) {
    return;
  }

  [...folder.children].forEach((child) => child.destroy());

  if (!node) {
    return;
  }

  const context = { simulation: simulation?.params ?? {}, params: node.params };

  addFields(
    folder,
    fieldsOf(node),
    node.params,
    (key, value) => onChange({ [key]: value }),
    context,
  );
};
