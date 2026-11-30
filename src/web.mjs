import { checkAgentDefinition, checkAutonomyPolicy } from '@vidoxlabs/seed';
import { resolve } from 'node:path';
import { readTerminalProvider, terminalSelection } from './cli/config.mjs';
import { createCodingRuntime } from './coding-loop.mjs';
import { selectProviders } from './cli/providers.mjs';
import { BloomError } from './errors.mjs';
import { Harness } from './harness.mjs';
import { profileKey, readProfile } from './profile-store.mjs';
import { Store } from './store.mjs';
import { adoptProvider } from './provider.mjs';
import { AUTO_LEVEL } from './setup/action-class.mjs';
import { checkedDeviceModel, detectDeviceModel } from './setup/discover-model.mjs';
import { createGuideAdapter, guideProvider, guideTemplate, starterPolicy } from './setup/guide.mjs';
import { createPersonalization } from './setup/personalization.mjs';
import { setupReadiness } from './setup/readiness.mjs';
import { allowClass, readAnswers, readDefinition, readPolicy } from './setup/store.mjs';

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
  const personalization = demo ? undefined : createPersonalization({ dataDirectory, store });
  const configuredProvider = () => (ready && harness.teams.provider?.defaultModel ? harness.teams.provider : null);
  function activePolicy() {
    const saved = readPolicy(dataDirectory);
    return saved && checkAutonomyPolicy(saved).ok ? saved : starterPolicy;
  }
  function setLocal(found) {
    local = found;
    if (!local) {
      harness.adapters.delete('starter-coding');
      return;
    }
    const coding = createCodingRuntime({
      provider: guideProvider(local, fetcher),
      policy: activePolicy,
      workspaceOpened: true,
      label: 'Starter coding',
      onAllowClass: (actionClass) => {
        if (activePolicy().origin === 'starter') return null;
        const level = AUTO_LEVEL[actionClass];
        return level ? allowClass({ directory: dataDirectory, actionClass, level }) : null;
      },
    });
    harness.adapters.set('starter-coding', {
      ...coding, id: 'starter-coding',
      run: (input, hooks) => coding.run({ ...input, model: null }, hooks),
    });
  }
  if (!demo && (!ready || existingGuide)) {
    const sessionId = store.ensureChatSession('guide', guideTemplate.displayName);
    const guide = createGuideAdapter({ model: () => local, history: id => store.guideHistory(id), fetcher, configuredProvider });
    providers.adapters.push(guide);
    if (!ready) {
      const snapshot = () => {
        if (ready) return undefined;
        const policy = activePolicy();
        return {
          sessionId,
          mode: local ? 'local' : 'demo',
          resume: Boolean(readAnswers(dataDirectory)),
          policy: { origin: policy.origin ?? 'owner', level: policy.level },
        };
      };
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
  function syncAssistant() {
    const definition = readDefinition(dataDirectory);
    if (!definition || !checkAgentDefinition(definition).ok) return null;
    const preferences = readAnswers(dataDirectory);
    const wantsOnDevice = !definition.modelRoutes.length || definition.modelRoutes.some(route => route.kind === 'local-model');
    const id = 'personal-assistant';
    const adapter = createGuideAdapter({
      id,
      model: () => (wantsOnDevice ? local : null),
      history: sessionId => store.guideHistory(sessionId),
      fetcher,
      identity: () => readDefinition(dataDirectory) ?? definition,
      configuredProvider,
    });
    if (preferences?.progress?.personalization?.status !== 'complete' &&
        !store.listSessions().some(session => session.adapter === id)) return null;
    harness.adapters.set(id, adapter);
    return store.ensureChatSession(id, definition.displayName);
  }
  if (personalization) syncAssistant();
  return { store, harness, starter, personalization, syncAssistant };
}
