const files = import.meta.glob('../../../localisation/en/*.json', {
  eager: true,
  import: 'default',
});
const catalog = Object.fromEntries(
  Object.entries(files).map(([file, value]) => [file.split('/').pop().replace(/\.json$/, ''), value]),
);

export function siteText(key, values) {
  const value = key.split('.').reduce((entry, part) => entry?.[part], catalog);
  if (typeof value !== 'string') {
    throw new Error(`Missing site text: ${key}`);
  }
  if (values === undefined) return value;
  return value.replace(/\{\{([A-Za-z][A-Za-z0-9_]*)\}\}/g, (_match, name) => {
    if (!Object.hasOwn(values, name)) {
      throw new Error(`Missing site text value: ${key}.${name}`);
    }
    return values[name];
  });
}
