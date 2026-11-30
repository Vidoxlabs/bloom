import { resolve } from 'node:path';
import { readTerminalProvider, terminalSelection } from './cli/config.mjs';
import { createCodingRuntime } from './coding-loop.mjs';
import { selectProviders } from './cli/providers.mjs';
import { BloomError } from './errors.mjs';
import { Harness } from './harness.mjs';
import { profileKey, readProfile } from './profile-store.mjs';
import { Store } from './store.mjs';
import { adoptProvider } from './provider.mjs';
import { checkedDeviceModel, detectDeviceModel } from './setup/discover-model.mjs';
import { createGuideAdapter, guideProvider, starterPolicy } from './setup/guide.mjs';
import { setupReadiness } from './setup/readiness.mjs';
import { readAnswers } from './setup/store.mjs';

export function createWebWorkspace({ dataDirectory, workspace, demo = false, teamModel, env = process.env, fetcher, detectedModel } = {}) {
  const defaultWorkspace = workspace ? resolve(workspace) : '';
  const provider = demo ? null : readTerminalProvider(dataDirectory);
  if (provider && !provider['local']) {
    throw new BloomError('EGRESS_REFUSED', 'The configured provider is marked cloud, and the web workspace runs local providers only.');
  }
  let ready = !demo && setupReadiness({ dataDirectory, env }).complete;
  function configuredSettings(config) {
    const selection = terminalSelection(config);
    const profile = readProfile(dataDirectory, profileKey(config.name, selection.alias));
    return { ...config, model: teamModel ?? selection.backendModel, env, terminal: true, profile,
      dataDirectory, ...(fetcher ? { fetcher } : {}) };
  }
  const settings = ready && provider ? configuredSettings(provider) : { demo, model: teamModel, env };
  const { redact, credential: _credential, ...providers } = selectProviders(settings);
  const store = new Store(dataDirectory, { redact });
  const existingGuide = store.listSessions().find(session => session.adapter === 'guide');
  let local = detectedModel ? checkedDeviceModel(detectedModel) : null;
  let starter;
  const configuredProvider = () => (ready && harness.teams.provider?.defaultModel ? harness.teams.provider : null);
  function setLocal(found) {
    local = found;
    if (!local) {
      harness.adapters.delete('starter-coding');
      return;
    }
    const coding = createCodingRuntime({
      provider: guideProvider(local, fetcher), policy: starterPolicy, workspaceOpened: true, label: 'Starter coding',
    });
    harness.adapters.set('starter-coding', {
      ...coding, id: 'starter-coding',
      run: (input, hooks) => coding.run({ ...input, model: null }, hooks),
    });
  }
  if (!demo && (!ready || existingGuide)) {
    const sessionId = store.ensureGuideSession('');
    const guide = createGuideAdapter({ model: () => local, history: id => store.guideHistory(id), fetcher, configuredProvider });
    providers.adapters.push(guide);
    if (!ready) {
      const snapshot = () => ready ? undefined : ({
        sessionId,
        mode: local ? 'local' : 'demo',
        resume: Boolean(readAnswers(dataDirectory)),
        policy: { origin: starterPolicy.origin, level: starterPolicy.level },
      });
      starter = {
        snapshot,
        async discover() {
          const preference = store.guideModelPreference();
          if (local || preference === false) return;
          setLocal(await detectDeviceModel({ bases: [preference, env.BLOOM_LOCAL_MODEL_BASE_URL], fetcher }));
        },
        activateConfigured() {
          if (ready || !setupReadiness({ dataDirectory, env }).complete) return;
          const config = readTerminalProvider(dataDirectory);
          if (!config?.local) return;
          const next = selectProviders(configuredSettings(config));
          store.redact = next.redact;
          harness.teams.provider = adoptProvider(next.teamProvider);
          harness.adapters.delete('starter-coding');
          for (const adapter of next.adapters) harness.adapters.set(adapter.id, adapter);
          ready = true;
        },
        async connect({ enabled, endpoint }) {
          if (enabled === false) {
            store.saveGuideModelPreference(false);
            setLocal(null);
          } else if (typeof endpoint === 'string' && endpoint.length <= 2048) {
            const found = await detectDeviceModel({ bases: [endpoint], fetcher });
            if (!found) throw new BloomError('MODEL_NOT_FOUND', 'No on-device model answered at that address.', 422);
            store.saveGuideModelPreference(found.baseURL);
            setLocal(found);
          } else {
            throw new BloomError('MODEL_ENDPOINT_REQUIRED', 'Enter the address of a model server on this computer.', 422);
          }
          return snapshot();
        },
      };
    }
  }
  const harness = new Harness({ store, dataDirectory, ...providers, defaultWorkspace });
  if (starter && local) setLocal(local);
  return { store, harness, starter };
}
