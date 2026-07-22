export class AppError extends Error {
  constructor(message, { status = 500, code = 'INTERNAL_ERROR', expose = status < 500, cause } = {}) {
    super(message, { cause });
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.expose = expose;
  }
}

export function assert(condition, message, options = {}) {
  if (!condition) {
    throw new AppError(message, options);
  }
}
