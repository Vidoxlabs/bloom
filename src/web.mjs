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
    const provider = readTerminalProvider(dataDirectory);
    if (provider && !provider.local) {
      throw new BloomError('EGRESS_REFUSED', 'The configured provider is marked cloud, and the web workspace runs local providers only.');
    }
    // The web workspace reads the same completed setup and the same policy as the
    // terminal: without a completed setup it refuses real turns, with the typed reasons.
    const state = setupReadiness({ dataDirectory });
    if (!state.complete) {
      throw new BloomError('SETUP_INCOMPLETE',
        'Setup is not complete, so the web workspace runs no model turns:\n' +
        state.reasons.map(reason => `- ${reason.code}: ${reason.detail}`).join('\n') +
        '\nRun bloom setup in a terminal first.');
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
