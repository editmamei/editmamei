// The catalog's shape, kept apart from the engine process so a test can feed it fixed questions.

const colon = (label) => {
  const at = label.indexOf(':');
  return at > 0 ? { name: label.slice(0, at), note: label.slice(at + 1).trim() } : { name: label, note: '' };
};

/** The first image file named `<id>-<side>.<png|jpg|jpeg|webp>` among `files`, or undefined. */
export function pictureFor(files, id, side) {
  return files.find((f) => new RegExp(`^${id.replace(/[^a-z0-9_-]/gi, '')}-${side.replace(/[^a-z]/gi, '')}\\.(png|jpe?g|webp)$`, 'i').test(f));
}

/**
 * `questions`: the engine's builder questions. `answersFor(id)`: the built-in's answers. `images`: file names found beside the catalog.
 * Only the eye and light answers are written; the rest of a mindset stays in the engine.
 */
export async function buildCatalog({ questions, answersFor, images = [] }) {
  const eye = questions.find((q) => q.key === 'eye');
  const light = questions.find((q) => q.key === 'light');
  if (!eye?.options?.length || !light?.options?.length) throw new Error('the engine did not return the eye and light questions');
  const mindsets = [];
  for (const o of eye.options) {
    const answers = await answersFor(o.value);
    const lightOpt = light.options.find((x) => x.value === answers?.light);
    const { name, note } = colon(o.label);
    const entry = {
      id: o.value,
      name,
      line: note,
      eye: { name, note },
      light: lightOpt ? colon(lightOpt.label) : { name: '', note: '' }
    };
    const before = pictureFor(images, o.value, 'before');
    const after = pictureFor(images, o.value, 'after');
    if (before && after) Object.assign(entry, { before, after });
    mindsets.push(entry);
  }
  return {
    version: 1,
    eyeQuestion: { ask: eye.ask, options: eye.options.map((o) => ({ value: o.value, name: colon(o.label).name, note: colon(o.label).note })) },
    mindsets
  };
}
