// The web renderer of the same first-run flow the terminal renders: one flow module
// (runSetupFlow), two renderers. This controller drives the flow one line at a time over
// the local workspace's HTTP surface, batches what the flow rendered since the last
// answer, and when the flow finishes it writes the same records through the same store
// functions the terminal uses. The page never takes a key: an own-key route is handed
// the one terminal command that runs the operating system's own prompt, and the page
// watches readiness until the key is present.
import { BloomError } from '../errors.mjs';
import { loadSetupScript } from './script.mjs';
import { runSetupFlow, routesFromAnswers } from './flow.mjs';
import { checkProviderName, writeProviderConfig } from '../cli/config.mjs';
import { keyReference, storeTool } from './credential-store.mjs';
import { environmentNameFor } from '../cli/setup.mjs';
import { buildAnswers, buildDefinition, buildPolicy, setupIds, writeSetupRecords } from './store.mjs';
import { setupReadiness } from './readiness.mjs';
import { inspectEndpoint } from '../models.mjs';

/**
 * @param {{ dataDirectory: string, tool?: any }} input
 */
export function createSetupFlowController({ dataDirectory, tool = storeTool() }) {
  const { script, digest, stepsById } = loadSetupScript();
  const rendered = [];
  const output = (text) => { rendered.push(text); };

  let inputResolve = null;
  let notify = null;
  let outcome = null;
  let appliedRoute = null;
  let settled;
  const input = () => new Promise((resolve) => {
    inputResolve = resolve;
    if (notify) {
      const fire = notify;
      notify = null;
      fire();
    }
  });

  // The flow either asks for its next line or settles; the controller races the two.
  const startFlow = () => {
    rendered.length = 0;
    notify = null;
    outcome = null;
    settled = runSetupFlow({ script, input, output, template: null, existing: null })
      .then((result) => { outcome = { kind: 'done', result }; }, (error) => { outcome = { kind: 'error', error }; });
  };
  startFlow();

  const configurableRoutes = (routes) => routes.filter(({ kind }) => kind === 'api-key' || kind === 'local-model');

  // The one terminal command that runs the operating system's own prompt, for an
  // own-key route where this platform has a store adapter. The page shows it and never
  // takes a key. Each argument is quoted for the platform's own shell, so a label with
  // spaces or a helper path with spaces copies and pastes as one command.
  const storeCommand = (providerName) => {
    if (!tool || tool.platform === 'none') return null;
    const reference = keyReference(providerName);
    const spec = tool.add(reference.service, reference.account);
    const posix = (value) => /[^A-Za-z0-9_@%+=:,./-]/.test(value) ? `'${value.replace(/'/g, `'\\''`)}'` : value;
    const windows = (value) => /[\s"]/g.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
    const quote = tool.platform === 'win32' ? windows : posix;
    return [spec.command, ...spec.args].map(quote).join(' ');
  };

  /**
   * One answer, one batch. The flow either asks again (the batch is the next step) or
   * finishes (the records are written through the same store functions as the terminal).
   * @param {string | null | undefined} line
   */
  const answer = async (line) => {
    if (outcome) throw new BloomError('SETUP_FINISHED', 'Setup already finished; reload the page.');
    if (!inputResolve) throw new BloomError('SETUP_NOT_ASKING', 'The setup flow is waiting for the server.');
    const firstNewLine = rendered.length;
    const resolveInput = inputResolve;
    inputResolve = null;
    const askedAgain = new Promise((fire) => { notify = fire; });
    resolveInput(line === undefined ? null : line);
    await Promise.race([settled, askedAgain]);
    const batch = rendered.slice(firstNewLine);
    if (!outcome) return { lines: batch, done: false };
    const { kind, result, error } = outcome;
    if (kind === 'error') throw error;
    if (result === null) return { lines: batch, done: true, lookedAround: true };
    if (!result.finished) return { lines: batch, done: false, lookedAround: true };
    const level = result.answers.autonomy;
    const { policyId, confirmationId } = setupIds();
    const routes = routesFromAnswers(stepsById, result.answers);
    const definition = buildDefinition({
      template: null,
      identity: result.identity,
      workflowStyle: result.answers['workflow-style'],
      autonomy: level,
      routes,
      policyId,
      confirmationId
    });
    const policy = buildPolicy({ level, policyId });
    const record = buildAnswers({ script, digest, answers: result.answers, definition });
    writeSetupRecords(dataDirectory, { answers: record, definition, policy });
    return { lines: batch, done: true, routes: configurableRoutes(routes), autonomy: level };
  };

  const recordRoute = (result) => {
    appliedRoute = result;
    return result;
  };

  /**
   * The route fields the page collected, applied through the same config writer the
   * terminal uses. Never a key: an own-key route stores a reference (and the page shows
   * the terminal command), a platform without an adapter stores the environment name.
   * @param {{ kind: string, fields: { name?: string, baseURL?: string, backendModel?: string } }} input
   */
  const applyRoute = ({ kind, fields }) => {
    const backendModel = textField(fields.backendModel, 'The model id it serves');
    const models = { aliases: [{ alias: 'default', backendModel, workload: 'code' }], default: 'default' };
    if (kind === 'local-model') {
      const { baseURL } = endpointField(fields.baseURL);
      writeProviderConfig(dataDirectory, {
        name: 'first',
        provider: { kind: 'chat-completions', baseURL, locality: 'local' },
        models
      });
      return recordRoute({ written: 'local-model' });
    }
    if (kind === 'api-key') {
      const name = typeof fields.name === 'string' ? fields.name.trim() : fields.name;
      if (!checkProviderName(name)) {
        throw new BloomError('SETUP_INPUT_INVALID',
          'Name the provider with lowercase letters, digits, dashes or underscores, starting with a letter.');
      }
      const { baseURL, local } = endpointField(fields.baseURL);
      if (!local) {
        throw new BloomError('SETUP_INPUT_INVALID',
          'The web workspace runs local providers only; use a local endpoint here, or run bloom setup in a terminal for a cloud provider.');
      }
      if (!tool || tool.platform === 'none') {
        const envName = environmentNameFor(name);
        writeProviderConfig(dataDirectory, {
          name,
          provider: { kind: 'chat-completions', baseURL, apiKeyEnv: envName },
          models
        });
        return recordRoute({ written: 'environment', envName });
      }
      const reference = keyReference(name);
      writeProviderConfig(dataDirectory, {
        name,
        provider: { kind: 'chat-completions', baseURL, apiKeyRef: reference },
        models
      });
      return recordRoute({ written: 'store', command: storeCommand(name) });
    }
    throw new BloomError('SETUP_INPUT_INVALID', 'The setup flow names no such route to configure.');
  };

  return {
    /** The flow's first rendered batch (the welcome step). */
    start() {
      // The flow renders its first step before it awaits its first line.
      if (!inputResolve) throw new BloomError('SETUP_FLOW_FAILED', 'The setup flow did not start.');
      return rendered.slice();
    },
    /** What the page needs on any load: the first batch on a fresh flow, or everything
     * rendered so far with the state the flow is in, so a reload mid-flow shows the
     * same conversation instead of an error. */
    page() {
      if (outcome) {
        const { kind, result } = outcome;
        if (kind === 'error') throw outcome.error;
        if (result?.finished) {
          const routes = configurableRoutes(routesFromAnswers(stepsById, result.answers));
          return { lines: rendered, waiting: false, finished: true, routes, appliedRoute };
        }
        startFlow();
      }
      return { lines: rendered, waiting: Boolean(inputResolve) };
    },
    answer,
    applyRoute,
    /** The one terminal command for an own-key route, quoted for the person's shell. */
    storeCommand,
    /** The same typed readiness the terminal's status command reports. */
    readiness() {
      return setupReadiness({ dataDirectory, tool });
    },
    /** Everything the flow has rendered so far, for a page reload. */
    transcript() {
      return rendered;
    }
  };
}

function textField(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new BloomError('SETUP_INPUT_INVALID', label + ' cannot be empty.');
  }
  return value.trim();
}

function endpointField(value) {
  const trimmed = textField(value, 'The endpoint');
  let endpoint;
  try {
    endpoint = inspectEndpoint(trimmed);
  } catch {
    throw new BloomError('SETUP_INPUT_INVALID', 'Use HTTPS, or HTTP only for a local endpoint.');
  }
  return { baseURL: trimmed, local: endpoint.local };
}
