const MAX_TAG_LENGTH = 60;
const MAX_TAGS_PER_RESULT = 40;

export function normalizeTagName(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/gu, ' ')
    .toLocaleLowerCase('ru-RU');
}

export function cleanTagName(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/^['"`#]+|['"`]+$/gu, '')
    .trim();
}

function collectStrings(value, bucket) {
  if (typeof value === 'string') {
    bucket.push(value);
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item) => collectStrings(item, bucket));
    return;
  }

  if (value && typeof value === 'object') {
    Object.values(value).forEach((item) => collectStrings(item, bucket));
  }
}

export function parseTagText(value, { maxTags = MAX_TAGS_PER_RESULT } = {}) {
  const strings = [];
  collectStrings(value, strings);

  const seen = new Set();
  const result = [];

  for (const raw of strings) {
    for (const candidate of raw.split(/[,;\n\r|]+/u)) {
      const name = cleanTagName(candidate);
      const normalized = normalizeTagName(name);
      if (!normalized || name.length > MAX_TAG_LENGTH || seen.has(normalized)) {
        continue;
      }

      seen.add(normalized);
      result.push(name);
      if (result.length >= maxTags) {
        return result;
      }
    }
  }

  return result;
}

export function getPath(value, path) {
  if (!path) {
    return value;
  }

  return path.split('.').reduce((current, segment) => {
    if (current == null) {
      return undefined;
    }
    return current[segment];
  }, value);
}

export function getJsonPointer(value, pointer) {
  if (!pointer || pointer === '/') {
    return value;
  }
  if (!pointer.startsWith('/')) {
    return getPath(value, pointer);
  }
  return pointer.slice(1).split('/').reduce((current, rawSegment) => {
    if (current == null) {
      return undefined;
    }
    const segment = rawSegment.replace(/~1/gu, '/').replace(/~0/gu, '~');
    return current[segment];
  }, value);
}

export function extractComfyTags(historyPayload, { promptId, outputNodeId, outputField = 'text' }) {
  const history = historyPayload?.[promptId] ?? historyPayload;
  const nodeOutput = history?.outputs?.[outputNodeId];
  if (!nodeOutput) {
    return [];
  }

  return parseTagText(getPath(nodeOutput, outputField));
}
