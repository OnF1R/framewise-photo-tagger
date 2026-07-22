import { AppError } from './errors.mjs';

export function sendJson(response, status, value, headers = {}) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    ...headers
  });
  response.end(body);
}

export async function readBuffer(request, maxBytes) {
  const declared = Number(request.headers['content-length'] ?? 0);
  if (declared > maxBytes) {
    throw new AppError('Файл превышает допустимый размер', { status: 413, code: 'FILE_TOO_LARGE' });
  }

  const buffer = declared > 0 ? Buffer.allocUnsafe(declared) : null;
  const chunks = buffer ? null : [];
  let size = 0;
  for await (const chunk of request) {
    const nextSize = size + chunk.length;
    if (nextSize > maxBytes || (buffer && nextSize > buffer.length)) {
      throw new AppError('Файл превышает допустимый размер', { status: 413, code: 'FILE_TOO_LARGE' });
    }
    if (buffer) chunk.copy(buffer, size);
    else chunks.push(chunk);
    size = nextSize;
  }
  return buffer ? buffer.subarray(0, size) : Buffer.concat(chunks, size);
}

export async function readJson(request, maxBytes = 256 * 1024) {
  const buffer = await readBuffer(request, maxBytes);
  if (buffer.length === 0) {
    return {};
  }
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new AppError('Некорректный JSON', { status: 400, code: 'INVALID_JSON' });
  }
}

export function setSecurityHeaders(response) {
  response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Permissions-Policy', 'camera=(self), geolocation=(), microphone=()');
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
}
