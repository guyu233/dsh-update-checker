/**
 * Minimal stand-in for `@deepseek-ai/cordis`. The plugin only needs Service as
 * a base class and the ability to read another service from the context.
 */

export class Service {
  constructor(ctx, name) {
    this.ctx = ctx
    this.name = name
  }

  get(name) {
    return this.ctx?.get?.(name)
  }
}
