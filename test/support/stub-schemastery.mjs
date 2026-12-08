/**
 * Chainable stand-in for `@deepseek-ai/schemastery`. The module-level Config
 * export is built at import time, so every builder has to return a schema-like
 * object that accepts any further modifier.
 */

function schema() {
  const api = {
    default: () => api,
    volatile: () => api,
    description: () => api,
    required: () => api,
  }
  return api
}

const z = {
  object: () => schema(),
  string: () => schema(),
  boolean: () => schema(),
  number: () => schema(),
}

export default z
