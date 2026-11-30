import { createServiceFromFile } from '../src/service.mjs';

export async function newService() {
  return createServiceFromFile(new URL('../records.json', import.meta.url));
}

export { RinkService } from '../src/service.mjs';
