// bloom setup: the first-run flow in a terminal. Interactive by default, from an answers
// file for CI, and optionally from a template that passes seed's contract. Nothing is
// written until the review step finishes, and no record ever holds a key or an endpoint.
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';

import { checkAgentTemplate } from '@vidoxlabs/seed';

import { BloomError } from '../errors.mjs';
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

/**
 * @param {string} directory the data directory
 * @param {Record<string, any>} values the parsed flags
 * @param {{ stdin: NodeJS.ReadStream, stdout: NodeJS.WriteStream }} streams
 * @returns {Promise<number>}
 */
export async function setupCommand(directory, values, { stdin, stdout }) {
  const { script, digest, stepsById } = loadSetupScript();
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
    } finally {
      reader.close();
    }
  }
  if (!finished) return 0;
  const level = answers.autonomy;
  stdout.write(`\nYour agent is set to ${levelNames.get(level)} (level ${level}); change it at settings.autonomy.level.\n`);
  const { policyId, confirmationId } = setupIds();
  const routes = routesFromAnswers(stepsById, answers);
  const useTemplate = template && answers['first-agent'] !== 'blank' ? template : null;
  const definition = buildDefinition({
    template: useTemplate,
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
