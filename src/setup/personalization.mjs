import { isAbsolute, resolve } from 'node:path';

import { agentDefinition, checkAgentDefinition, checkAutonomyPolicy } from '@vidoxlabs/seed';

import { BloomError } from '../errors.mjs';
import { routesFromAnswers } from './flow.mjs';
import { loadSetupScript } from './script.mjs';
import {
  buildAnswers, buildDefinition, buildPolicy, readAnswers, readDefinition, readPolicy,
  setupIds, writePersonalizationAnswers, writePolicy,
} from './store.mjs';

const SCHEMA = 1;
const HANDOFF = 'bloom setup --own-key';
const AGENT_DEFAULTS = {
  displayName: 'Assistant',
  character: 'Clear and practical',
  job: 'Help with the tasks you share.',
};
const STATUSES = ['idle', 'active', 'paused', 'deferred', 'complete'];
const ACTIONS = ['start', 'resume', 'answer', 'skip', 'pause', 'skip-all', 'level'];
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const choice = (value, label) => ({ value, label });
const inputError = (message) => new BloomError('PERSONALIZATION_INPUT_INVALID', message, 422);

function questions(stepsById) {
  const fromSetup = (id) => stepsById.get(id).choices.map(({ value, label }) => choice(value, label));
  return [
    { id: 'name', input: 'text', prompt: 'What would you like to call your assistant?' },
    { id: 'role', input: 'text', prompt: 'What would you like your assistant to help with?' },
    { id: 'model-route', input: 'choice', prompt: 'How would you like to connect a model?', choices: fromSetup('model-routes') },
    { id: 'own-key', input: 'choice', prompt: 'Use the terminal to set up your own key through your system’s credential prompt.', choices: [
      choice('terminal', 'Use the terminal'), choice('later', 'Connect later'),
    ] },
    { id: 'autonomy', input: 'choice', prompt: 'How much may your assistant do before it asks you?', choices: [
      choice(1, '1 · Ask before each action'),
      choice(2, '2 · Read allowed files and ask before writes'),
      choice(3, '3 · Read and make reversible changes'),
      choice(4, '4 · Handle routine work and ask before external actions'),
      choice(5, '5 · Follow standing rules and spending limits'),
    ] },
    { id: 'questions', input: 'choice', prompt: 'How would you like to receive questions?', choices: fromSetup('questions') },
    { id: 'data-folder', input: 'text', prompt: 'Which local folder would you like to use for your data? Enter the full folder path.' },
    { id: 'context-routes', input: 'multi-choice', prompt: 'Which context routes would you like to use later?', choices: fromSetup('context-routes') },
    { id: 'finish', input: 'choice', prompt: 'How much would you like to see of your assistant’s work? Choose a view to finish.', choices: [
      choice('simple', 'Finish with a simple view'), choice('advanced', 'Finish with an advanced view'),
    ] },
  ];
}

function ownerPolicy(dataDirectory) {
  const policy = readPolicy(dataDirectory);
  return policy && policy.origin !== 'starter' && checkAutonomyPolicy(policy).ok ? policy : null;
}

function currentDefinition(dataDirectory) {
  const definition = readDefinition(dataDirectory);
  return definition && checkAgentDefinition(definition).ok ? definition : null;
}

function readDraft(saved, steps) {
  const draft = saved?.progress?.personalization;
  if (draft === undefined) return { schema: SCHEMA, status: 'idle', revision: 0, step: null, values: {} };
  const hasQuestion = ['active', 'paused', 'deferred'].includes(draft?.status);
  const validStep = hasQuestion ? steps.some(({ id }) => id === draft.step) : draft?.step === null;
  if (!isRecord(draft) || draft.schema !== SCHEMA || !STATUSES.includes(draft.status) ||
      !Number.isSafeInteger(draft.revision) || draft.revision < 0 || !validStep || !isRecord(draft.values)) {
    throw new BloomError('PERSONALIZATION_INVALID', 'The saved personalization progress could not be read.', 409);
  }
  return draft;
}

function textAnswer(id, value) {
  if (typeof value !== 'string' || value.length > 4096 || !value.trim() || /[\u0000-\u001f\u007f]/.test(value)) {
    throw inputError('Enter one line or skip this question.');
  }
  const text = value.trim();
  if (id === 'data-folder') {
    if (!isAbsolute(text) || /^[\\/]{2}/.test(text) ||
        (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(text))) {
      throw inputError('Enter a full path to a local folder.');
    }
    return resolve(text);
  }
  const field = id === 'name' ? 'displayName' : 'job';
  buildDefinition({
    identity: { ...AGENT_DEFAULTS, [field]: text }, workflowStyle: null, routes: [], agentId: 'agent-check',
  });
  return text;
}

function answerValue(question, value) {
  if (question.input === 'text') {
    try { return textAnswer(question.id, value); } catch (error) {
      if (error.code !== 'SETUP_RECORD_INVALID') throw error;
      throw inputError('Use a short description without credential or endpoint information.');
    }
  }
  const valid = (item) => question.choices.some(({ value: allowed }) => item === allowed);
  if (question.input === 'multi-choice' && Array.isArray(value) && value.length <= question.choices.length &&
      value.every(valid) && new Set(value).size === value.length) {
    return question.choices.map(({ value: item }) => item).filter((item) => value.includes(item));
  }
  if (question.input === 'choice' && valid(value)) return value;
  throw inputError('Choose a listed answer or skip the question.');
}

function startDraft(draft, status, firstStep) {
  const { agentId, confirmationId } = setupIds();
  return { ...draft, status, step: firstStep, agentId, confirmationId, values: {} };
}

function nextQuestion(steps, draft) {
  const index = steps.findIndex(({ id }) => id === draft.step);
  return steps.slice(index + 1).find(({ id }) => id !== 'own-key' || draft.values['model-route'] === 'api-key').id;
}

/** The local guide conversation persists choices and progress in setup.answers. */
export function createPersonalization({ dataDirectory, store }) {
  const { script, digest, stepsById } = loadSetupScript();
  const steps = questions(stepsById);
  const questionFor = (id) => steps.find((step) => step.id === id);

  function view() {
    const saved = readAnswers(dataDirectory);
    const { status, revision, step, values } = readDraft(saved, steps);
    const modelRoute = status === 'complete' ? saved?.answers?.['model-routes']?.[0] : values['model-route'];
    return {
      status, revision, step,
      question: status === 'active' ? structuredClone(questionFor(step)) : null,
      autonomyLevel: ownerPolicy(dataDirectory)?.level ?? null,
      terminalCommand: modelRoute === 'api-key' ? HANDOFF : null,
    };
  }

  function finish(saved, draft, workflowStyle) {
    const previous = currentDefinition(dataDirectory);
    const policy = ownerPolicy(dataDirectory);
    const { values } = draft;
    const identity = {
      displayName: values.name ?? previous?.displayName ?? AGENT_DEFAULTS.displayName,
      character: previous?.character ?? AGENT_DEFAULTS.character,
      job: values.role ?? previous?.job ?? AGENT_DEFAULTS.job,
    };
    const modelRoutes = values['model-route']
      ? routesFromAnswers(stepsById, { 'model-routes': [values['model-route']] })
      : previous?.modelRoutes ?? [];
    const definition = previous
      ? agentDefinition({
        ...previous, ...identity, workflowStyle, modelRoutes,
        autonomy: policy ? { policy: policy.id } : null,
        ownerConfirmation: previous.ownerConfirmation ?? { confirmation: draft.confirmationId },
      })
      : buildDefinition({ identity, workflowStyle, routes: modelRoutes, policyId: policy?.id,
        agentId: draft.agentId, confirmationId: draft.confirmationId });
    const answers = {
      ...saved?.answers,
      'workflow-style': workflowStyle,
      'first-agent-name': identity.displayName,
      'first-agent-character': identity.character,
      'first-agent-job': identity.job,
    };
    if (values['model-route']) answers['model-routes'] = [values['model-route']];
    for (const id of ['own-key', 'questions', 'data-folder', 'context-routes']) {
      if (Object.hasOwn(values, id)) answers[id] = values[id];
    }
    return { definition, fields: buildAnswers({ script, digest, definition, answers }) };
  }

  function apply(request) {
    if (!isRecord(request) || !ACTIONS.includes(request.action) ||
        Object.keys(request).some((key) => !['action', 'revision', 'step', 'value'].includes(key))) {
      throw inputError('Choose a personalization action.');
    }
    const { action, revision, step, value } = request;
    const saved = readAnswers(dataDirectory);
    const current = readDraft(saved, steps);
    if (revision !== current.revision || (['answer', 'skip'].includes(action) && step !== current.step)) {
      throw new BloomError('PERSONALIZATION_STALE', 'The question changed. Get the current question before answering again.', 409);
    }
    let next = { ...current };
    let definition;
    let fields;
    let level;

    if (action === 'start' && ['idle', 'complete'].includes(current.status)) {
      next = startDraft(current, 'active', steps[0].id);
    } else if (action === 'resume' && ['paused', 'deferred'].includes(current.status)) {
      next.status = 'active';
    } else if (action === 'pause' && current.status === 'active') {
      next.status = 'paused';
    } else if (action === 'skip-all' && current.status !== 'complete') {
      next = current.status === 'idle' ? startDraft(current, 'deferred', steps[0].id) : { ...current, status: 'deferred' };
    } else if (action === 'level') {
      level = answerValue(questionFor('autonomy'), value);
      if (current.status === 'active' && current.step === 'autonomy') next.step = nextQuestion(steps, current);
    } else if (['answer', 'skip'].includes(action) && current.status === 'active') {
      if (current.step === 'finish' && action === 'skip') {
        next.status = 'deferred';
      } else if (current.step === 'finish') {
        ({ definition, fields } = finish(saved, current, answerValue(questionFor('finish'), value)));
        next = { ...current, status: 'complete', step: null, values: {} };
      } else {
        if (action === 'answer') {
          const answer = answerValue(questionFor(current.step), value);
          if (current.step === 'autonomy') level = answer;
          else next.values = { ...current.values, [current.step]: answer };
        }
        next.step = nextQuestion(steps, next);
      }
    } else {
      throw new BloomError('PERSONALIZATION_STATE', 'That action is unavailable at this point in the conversation.', 409);
    }

    if (level !== undefined) {
      const previous = ownerPolicy(dataDirectory);
      const policy = writePolicy(dataDirectory, previous
        ? { ...previous, level }
        : buildPolicy({ level, policyId: setupIds().policyId }));
      const agent = currentDefinition(dataDirectory);
      if (agent && agent.autonomy?.policy !== policy.id) {
        definition = agentDefinition({ ...agent, autonomy: { policy: policy.id } });
      }
      fields = { answers: { ...saved?.answers, autonomy: level } };
    }

    writePersonalizationAnswers(dataDirectory, {
      kind: 'setup.answers', schema: 1, script: { version: script.schema, digest }, answers: {},
      ...saved, ...fields,
      progress: {
        ...saved?.progress, personalization: { ...next, revision: current.revision + 1 },
      },
    }, definition);
    return view();
  }

  return {
    view,
    // The workspace store serializes mutations across listeners sharing the data directory.
    apply: (request) => store ? store.transaction(() => apply(request)) : apply(request),
  };
}
