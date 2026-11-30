// bloom setup: the first-run flow in a terminal. Interactive by default, from an answers
// file for CI, and optionally from a template that passes seed's contract. Nothing is
// written until the review step finishes, and no record ever holds a key or an endpoint.
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';

import { checkAgentTemplate } from '@vidoxlabs/seed';

import { BloomError } from '../errors.mjs';
import { inspectEndpoint } from '../models.mjs';
import { checkProviderName, writeProviderConfig } from './config.mjs';
import { keyPresent, keyReference, storeKeyInteractively, storeTool } from '../setup/credential-store.mjs';
import { loadSetupScript } from '../setup/script.mjs';
import { runSetupFlow, routesFromAnswers } from '../setup/flow.mjs';
import { readAnswersFile } from '../setup/answers.mjs';
import { buildAnswers, buildDefinition, buildPolicy, setupIds, writeSetupRecords } from '../setup/store.mjs';
import { setupReadiness } from '../setup/readiness.mjs';

function readTemplate(file) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new BloomError('TEMPLATE_INVALID', 'The template file is not valid JSON.');
  }
  const { ok, errors } = checkAgentTemplate(parsed);
  if (!ok) {
    throw new BloomError('TEMPLATE_INVALID',
      `The template does not fit seed's agent.template contract: ${errors.join(' ')}`);
  }
  return parsed;
}

async function attachReader(stdin, stdout) {
  const input = createInterface({ input: stdin, output: stdout.isTTY ? stdout : undefined, terminal: Boolean(stdin.isTTY && stdout.isTTY) });
  const iterator = input[Symbol.asyncIterator]();
  return {
    nextLine: async () => (await iterator.next()).value ?? null,
    close: () => input.close()
  };
}

const levelNames = new Map([
  [1, 'Ask me first'], [2, 'Work alongside'], [3, 'Check in'], [4, 'Handle it'], [5, 'Run in the background']
]);

async function readLine(input) {
  const line = await input();
  if (line === null) throw new BloomError('SETUP_CANCELLED', 'Setup was cancelled before it finished.');
  return line.trim();
}

async function askOneOf(input, output, options) {
  for (;;) {
    const line = await readLine(input);
    const index = Number.parseInt(line, 10);
    if (Number.isInteger(index) && index >= 1 && index <= options) return index;
    output(`  Enter a number from 1 to ${options}.`);
  }
}

async function readNonEmpty(input, output, prompt) {
  output(prompt);
  for (;;) {
    const line = await readLine(input);
    if (line) return line;
    output('  Write at least a few characters.');
  }
}

async function readEndpoint(input, output, prompt, { localOnly = false } = {}) {
  output(prompt);
  for (;;) {
    const line = await readLine(input);
    if (!line) {
      output('  Enter the address the endpoint prints.');
      continue;
    }
    try {
      const { local } = inspectEndpoint(line);
      if (localOnly && !local) {
        output('  This workspace keeps to local endpoints. Enter a local address, or re-run with --allow-cloud and a separate --data-dir for terminal-only cloud runs.');
        continue;
      }
      return line;
    } catch {
      output('  Use HTTPS, or HTTP only for a local endpoint.');
    }
  }
}

// The provider name keys the config file and the store account, so it is asked in the
// same closed shape the config reader accepts; a name outside the shape is refused with
// the reason and asked again, and never written or passed to the store.
async function readProviderName(input, output) {
  output('Name this provider (the config file names it by this):');
  for (;;) {
    const line = await readLine(input);
    if (checkProviderName(line)) return line;
    output('  Use lowercase letters, digits, dashes or underscores, starting with a letter, at most 40 characters.');
  }
}

// Where the platform has no credential store adapter, the key comes from an environment
// variable the config names: the provider name chooses it, so the person never has to
// invent one. Closed shape: letters, digits and underscores only. Shared by the terminal
// and the web renderer of the flow.
export function environmentNameFor(providerName) {
  return `BLOOM_${providerName.replace(/-/g, '_').toUpperCase()}_KEY`;
}

/**
 * Configure the first route that needs it: the own-key route stores its key through the
 * operating system's own prompt (the value never passes through bloom), and the local-model
 * route takes the endpoint into the private config file. A subscription route is recorded
 * and needs nothing here. On a platform with no store adapter the own-key route names an
 * environment variable instead and says so plainly.
 * @param {{ answers: Record<string, any>, input: () => Promise<string | null>, output: (text: string) => void,
 *   directory: string, tool?: any }} input
 */
export async function configureRoutes({ answers, input, output, directory, tool = storeTool(), localOnly = false }) {
  const kinds = answers['model-routes'] ?? [];
  const first = kinds.find((kind) => kind === 'api-key' || kind === 'local-model');
  if (!first) return;
  const modelsFor = (backendModel) => ({
    aliases: [{ alias: 'default', backendModel, workload: 'code' }], default: 'default'
  });
  if (first === 'api-key') {
    const hasAdapter = tool && tool.platform !== 'none';
    if (hasAdapter) {
      output('Store the key for your endpoint in this computer\'s credential store now?');
      output('  1) Yes, the store itself will ask you for it');
      output('  2) Later');
      if (await askOneOf(input, output, 2) !== 1) {
        output('  Skipped; bloom setup --status says what is missing until the key is stored.');
        return;
      }
    }
    const name = await readProviderName(input, output);
    const baseURL = await readEndpoint(input, output, 'The endpoint base it serves:', { localOnly });
    const backendModel = await readNonEmpty(input, output, 'The model id it serves:');
    if (!hasAdapter) {
      const envName = environmentNameFor(name);
      writeProviderConfig(directory, {
        name,
        provider: { kind: 'chat-completions', baseURL, apiKeyEnv: envName },
        models: modelsFor(backendModel)
      });
      output(`This platform has no credential store adapter, so the key comes from an environment variable: set ${envName} in your environment before a session. The config file names it.`);
      return;
    }
    const reference = keyReference(name);
    // The store's own prompt takes the value from the person; bloom never sees it.
    const stored = storeKeyInteractively({ tool, service: reference.service, account: reference.account });
    const present = keyPresent({ tool, service: reference.service, account: reference.account });
    writeProviderConfig(directory, {
      name,
      provider: { kind: 'chat-completions', baseURL, apiKeyRef: reference },
      models: modelsFor(backendModel)
    });
    output(stored.ok && present.present
      ? 'The key is in the store and the config file names it.'
      : 'The config file names the key, but the store did not confirm it; run setup again to retry.');
    return;
  }
  const baseURL = await readEndpoint(input, output, 'Where does the local model listen? (the address its server prints):');
  const backendModel = await readNonEmpty(input, output, 'The model id it serves:');
  writeProviderConfig(directory, {
    name: 'first',
    provider: { kind: 'chat-completions', baseURL, locality: 'local' },
    models: modelsFor(backendModel)
  });
  output('The local endpoint is in the config file.');
}

/**
 * @param {string} directory the data directory
 * @param {Record<string, any>} values the parsed flags
 * @param {{ stdin: NodeJS.ReadStream, stdout: NodeJS.WriteStream }} streams
 * @returns {Promise<number>}
 */
export async function setupCommand(directory, values, { stdin, stdout }) {
  const { script, digest, stepsById } = loadSetupScript();
  if (values['own-key']) {
    if (values.status || values.answers || values.template) {
      throw new BloomError('SETUP_INPUT_INVALID', 'Use --own-key on its own to store a model key.');
    }
    const reader = await attachReader(stdin, stdout);
    try {
      await configureRoutes({
        answers: { 'model-routes': ['api-key'] },
        input: reader.nextLine,
        output: (text) => stdout.write(text + '\n'),
        directory,
        localOnly: !values['allow-cloud'],
      });
      if (values['allow-cloud']) {
        stdout.write('Cloud own-key configs run in the terminal only (bloom chat --allow-cloud --workspace <folder>); the web workspace keeps to local models.\n');
      }
    } finally {
      reader.close();
    }
    return 0;
  }
  if (values.status) {
    const state = setupReadiness({ dataDirectory: directory });
    if (values.json) stdout.write(JSON.stringify(state, null, 2) + '\n');
    else {
      stdout.write(state.complete ? 'setup complete\n' : 'setup incomplete\n');
      for (const reason of state.reasons) stdout.write(`  ${reason.code}: ${reason.detail}\n`);
    }
    return state.complete ? 0 : 1;
  }
  const template = values.template ? readTemplate(values.template) : null;
  let answers;
  let identity;
  let finished = false;
  if (values.answers) {
    ({ answers, identity } = readAnswersFile({ script, file: values.answers }));
    finished = true;
  } else {
    const reader = await attachReader(stdin, stdout);
    try {
      const result = await runSetupFlow({
        script,
        input: reader.nextLine,
        output: (text) => stdout.write(text + '\n'),
        template,
        existing: null
      });
      if (!result) return 0;
      ({ answers, identity, finished } = result);
      if (finished) {
        await configureRoutes({
          answers,
          input: reader.nextLine,
          output: (text) => stdout.write(text + '\n'),
          directory
        });
      }
    } finally {
      reader.close();
    }
  }
  if (!finished) return 0;
  const level = answers.autonomy;
  stdout.write(`\nYour agent is set to ${levelNames.get(level)} (level ${level}); change it at settings.autonomy.level.\n`);
  if (values.answers && (answers['model-routes'] ?? []).some((kind) => kind === 'api-key' || kind === 'local-model')) {
    stdout.write('The endpoint and key come from the private config file in the data directory; bloom setup --status says what is missing.\n');
  }
  const { policyId, confirmationId } = setupIds();
  const routes = routesFromAnswers(stepsById, answers);
  const definition = buildDefinition({
    template,
    firstAgentKind: answers['first-agent'],
    identity,
    workflowStyle: answers['workflow-style'],
    autonomy: level,
    routes,
    policyId,
    confirmationId
  });
  const policy = buildPolicy({ level, policyId });
  const record = buildAnswers({ script, digest, answers, definition });
  writeSetupRecords(directory, { answers: record, definition, policy });
  stdout.write('Setup finished. Run bloom doctor to check the install, then bloom chat --workspace <a folder>.\n');
  return 0;
}
