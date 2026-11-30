import { agentTemplate, autonomyPolicy } from '@vidoxlabs/seed';
import { createChatProvider } from '../models.mjs';
import { adoptProvider } from '../provider.mjs';

export const starterPolicy = autonomyPolicy({
  kind: 'autonomy.policy', schema: 1, id: 'bloom-starter', origin: 'starter', level: 2,
  overrides: {}, standingRules: [], spendBudget: null,
});

export function guideProvider({ baseURL, model }, fetcher) {
  return createChatProvider({
    baseURL, defaultModel: model, terminal: true, label: 'the model on this computer', fetcher,
  });
}

export const guideTemplate = agentTemplate({
  kind: 'agent.template',
  schema: 1,
  template: 'bloom-guide',
  displayName: 'Guide',
  character: 'Calm, direct and patient.',
  job: 'Help the person start a task, understand the workspace and set up their own assistants when they ask.',
  workflowStyle: 'simple',
  autonomy: 'chosen-in-setup',
  modelRoutes: [],
  toolScope: [],
  instructions: ['Explain what is available. Ask at most one question. Leave setup optional.'],
});

function demoReply(prompt, profile) {
  const label = 'This is a scripted demo.';
  if (profile) {
    return `${label} ${profile.displayName} is set up (${profile.job}). Choose Connect a model to run live replies on this computer.`;
  }
  if (/model|connect/i.test(prompt)) return label + ' Choose Connect a model to use a model running on this computer.';
  if (/set ?up|personaliz|assistant/i.test(prompt)) return label + ' I can show you how to set up your own assistants. You can keep chatting or personalize when you’re ready.';
  return label + ' I can show you around or help you start setting up your assistants. Try asking how to connect a model.';
}

export function createGuideAdapter({ id = 'guide', model, history, fetcher, configuredProvider, identity } = {}) {
  const profile = () => identity?.() ?? null;
  return {
    id,
    get label() { return profile()?.displayName ?? guideTemplate.displayName; },
    async run({ prompt, nativeId, sessionId, signal }, hooks) {
      const current = profile();
      const configured = configuredProvider?.();
      const local = configured ? null : model();
      const modelId = configured?.defaultModel ?? local?.model ?? 'demo/guide';
      hooks.bind({ nativeId: nativeId ?? sessionId, model: modelId, models: [], resumed: Boolean(nativeId) });
      if (!configured && !local) {
        hooks.emit('assistant.delta', { text: demoReply(prompt, current) });
        return { stopReason: 'end_turn' };
      }
      const provider = configured ? adoptProvider(configured) : adoptProvider(guideProvider(local, fetcher));
      const prior = history(sessionId);
      const system = current
        ? [current.character, current.job, 'You have no tools in this chat.'].filter(Boolean).join(' ')
        : [guideTemplate.job, ...guideTemplate.instructions, 'You have no tools in this chat.'].join(' ');
      const result = await provider.generate({
        system,
        prompt: prior.length ? JSON.stringify({ conversation: prior, message: prompt }) : prompt,
        model: modelId,
        signal,
      });
      if (result.text) hooks.emit('assistant.delta', { text: result.text });
      return { stopReason: result.complete ? 'end_turn' : 'malformed' };
    },
  };
}
