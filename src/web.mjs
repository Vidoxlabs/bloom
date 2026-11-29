// The web workspace's providers come from the private config file in the data directory, never
// from a command-line option or an environment variable. The same rules as the terminal apply:
// a local provider only, its configured key setting, and the saved model profile for its alias.
import { resolve } from 'node:path';

import { readTerminalProvider, terminalSelection } from './cli/config.mjs';
import { selectProviders } from './cli/providers.mjs';
import { BloomError } from './errors.mjs';
import { Harness } from './harness.mjs';
import { profileKey, readProfile } from './profile-store.mjs';
import { Store } from './store.mjs';
import { setupReadiness } from './setup/readiness.mjs';

export function createWebWorkspace({ dataDirectory, workspace, demo = false, teamModel, env = process.env, fetcher } = {}) {
  let settings = { demo, model: teamModel, env };
  if (!demo) {
    // Check setup readiness first so an incomplete setup (such as an unstored own-key
    // credential) reopens first-run instead of failing on cloud refusal, while a completed
    // setup with a cloud provider still refuses with EGRESS_REFUSED.
    const state = setupReadiness({ dataDirectory });
    const provider = readTerminalProvider(dataDirectory);
    if (!state.complete) {
      const routeOnlyReasons = new Set(['no-runnable-route', 'model-route-not-ready']);
      const isLocal = provider ? provider['local'] : false;
      const localOnlyCloudRefusal =
        Boolean(provider) &&
        !isLocal &&
        state.answers?.review?.finished === true &&
        state.reasons.length > 0 &&
        state.reasons.every(reason => routeOnlyReasons.has(reason.code)) &&
        state.routes.some(route => route.kind === 'local-model' && !route.runnable) &&
        !state.routes.some(route => route.kind !== 'local-model' && !route.runnable);
      if (localOnlyCloudRefusal) {
        throw new BloomError('EGRESS_REFUSED', 'The configured provider is marked cloud, and the web workspace runs local providers only.');
      }
      throw new BloomError('SETUP_INCOMPLETE',
        'Setup is not complete, so the web workspace runs no model turns:\n' +
        state.reasons.map(reason => `- ${reason.code}: ${reason.detail}`).join('\n') +
        '\nRun bloom setup in a terminal first.');
    }
    if (provider && !provider.local) {
      throw new BloomError('EGRESS_REFUSED', 'The configured provider is marked cloud, and the web workspace runs local providers only.');
    }
    if (provider) {
      const selection = terminalSelection(provider);
      const profile = readProfile(dataDirectory, profileKey(provider.name, selection.alias));
      settings = { ...provider, model: teamModel ?? selection.backendModel, env, terminal: true, profile,
        dataDirectory, ...(fetcher ? { fetcher } : {}) };
    }
  }
  const { redact, credential: _credential, ...providers } = selectProviders(settings);
  const store = new Store(dataDirectory, { redact });
  const harness = new Harness({ store, dataDirectory, ...providers, defaultWorkspace: workspace ? resolve(workspace) : '' });
  return { store, harness };
}
