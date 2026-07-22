import { createHmac, timingSafeEqual } from 'node:crypto';

const COOKIE_NAME = 'photo_tagger_session';

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

function safeEqual(left, right) {
  const leftHash = createHmac('sha256', 'photo-tagger-compare').update(String(left)).digest();
  const rightHash = createHmac('sha256', 'photo-tagger-compare').update(String(right)).digest();
  return timingSafeEqual(leftHash, rightHash);
}

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map((part) => {
    const [name, ...rest] = part.trim().split('=');
    return [name, rest.join('=')];
  }).filter(([name]) => name));
}

export class AuthService {
  constructor({ password, sessionSecret, cookieSecure, ttlSeconds }) {
    this.password = password;
    this.secret = sessionSecret;
    this.cookieSecure = cookieSecure;
    this.ttlSeconds = ttlSeconds;
    this.attempts = new Map();
    this.lastPrune = 0;
  }

  get required() {
    return Boolean(this.password);
  }

  sign(payload) {
    const encoded = base64url(JSON.stringify(payload));
    const signature = createHmac('sha256', this.secret).update(encoded).digest('base64url');
    return `${encoded}.${signature}`;
  }

  verify(token) {
    if (!this.required) {
      return true;
    }
    const [encoded, signature] = String(token ?? '').split('.');
    if (!encoded || !signature) {
      return false;
    }
    const expected = createHmac('sha256', this.secret).update(encoded).digest('base64url');
    if (!safeEqual(signature, expected)) {
      return false;
    }
    try {
      const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
      return payload.exp > Math.floor(Date.now() / 1000);
    } catch {
      return false;
    }
  }

  isAuthenticated(request) {
    return this.verify(parseCookies(request.headers.cookie)[COOKIE_NAME]);
  }

  canAttempt(ip) {
    const timestamp = Date.now();
    if (timestamp - this.lastPrune > 60_000 || this.attempts.size > 10_000) {
      for (const [key, attempts] of this.attempts) {
        const recent = attempts.filter((item) => timestamp - item < 10 * 60 * 1000);
        if (recent.length === 0) this.attempts.delete(key);
        else this.attempts.set(key, recent);
      }
      while (this.attempts.size > 10_000) {
        this.attempts.delete(this.attempts.keys().next().value);
      }
      this.lastPrune = timestamp;
    }
    const current = this.attempts.get(ip) ?? [];
    const recent = current.filter((item) => timestamp - item < 10 * 60 * 1000);
    this.attempts.set(ip, recent);
    return recent.length < 8;
  }

  login(password, ip = 'unknown') {
    if (!this.required) {
      return { ok: true, cookie: this.createCookie() };
    }
    if (!this.canAttempt(ip)) {
      return { ok: false, throttled: true };
    }
    if (!safeEqual(password, this.password)) {
      this.attempts.get(ip).push(Date.now());
      return { ok: false, throttled: false };
    }
    this.attempts.delete(ip);
    return { ok: true, cookie: this.createCookie() };
  }

  createCookie() {
    const token = this.sign({ exp: Math.floor(Date.now() / 1000) + this.ttlSeconds });
    return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${this.ttlSeconds}${this.cookieSecure ? '; Secure' : ''}`;
  }

  clearCookie() {
    return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${this.cookieSecure ? '; Secure' : ''}`;
  }
}
