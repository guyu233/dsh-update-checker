/**
 * Module hooks for the test process. Only the desktop packages this plugin
 * extends are redirected; everything else resolves normally.
 */

const stubs = new Map([
  ['@deepseek-ai/cordis', new URL('./stub-cordis.mjs', import.meta.url).href],
  ['@deepseek-ai/dsh-tools', new URL('./stub-dsh-tools.mjs', import.meta.url).href],
  ['@deepseek-ai/schemastery', new URL('./stub-schemastery.mjs', import.meta.url).href],
])

export async function resolve(specifier, context, nextResolve) {
  const stub = stubs.get(specifier)
  if (stub !== undefined) return { url: stub, shortCircuit: true }
  return nextResolve(specifier, context)
}
