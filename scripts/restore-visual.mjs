import { dirname } from 'node:path';
import { restore } from './lib/visual-baselines.mjs';

export default async function setup(config) {
  await restore(dirname(config.configFile));
}
