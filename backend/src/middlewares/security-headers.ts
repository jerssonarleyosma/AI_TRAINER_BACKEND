import helmetImport, { type HelmetOptions } from 'helmet';
import type { RequestHandler } from 'express';

type HelmetFactory = (options?: Readonly<HelmetOptions>) => RequestHandler;

function resolveHelmet(
  imported: HelmetFactory | { default: HelmetFactory },
): HelmetFactory {
  // Algunos compiladores resuelven el default de CommonJS como un namespace.
  return typeof imported === 'function' ? imported : imported.default;
}

export function securityHeaders(): RequestHandler {
  return resolveHelmet(helmetImport)();
}
