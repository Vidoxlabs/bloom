// Completes first-run setup in a test data directory: the three records bloom setup
// writes, with an explicit level (never a default) and the route kinds the test names.
// Real sessions refuse to start without it; the scripted demo is exempt.
import { buildAnswers, buildDefinition, buildPolicy, setupIds, writeSetupRecords } from '../../src/setup/store.mjs';
import { loadSetupScript } from '../../src/setup/script.mjs';
import { routesFromAnswers } from '../../src/setup/flow.mjs';

export function completeSetup(dataDirectory, { level = 2, routes = ['local-model'] } = {}) {
  const { script, digest, stepsById } = loadSetupScript();
  const { policyId, confirmationId } = setupIds();
  const answers = {
    'model-routes': routes,
    'workflow-style': 'simple',
    autonomy: level,
    questions: 'inline',
    'context-routes': [],
    'first-agent': 'blank',
    'first-agent-name': 'Fixture agent',
    'first-agent-character': 'A fixture, plain and simple',
    'first-agent-job': 'Exercising the workspace'
  };
  const definition = buildDefinition({
    template: null,
    identity: {
      displayName: answers['first-agent-name'],
      character: answers['first-agent-character'],
      job: answers['first-agent-job']
    },
    workflowStyle: 'simple',
    autonomy: level,
    routes: routesFromAnswers(stepsById, answers),
    policyId,
    confirmationId
  });
  writeSetupRecords(dataDirectory, {
    answers: buildAnswers({ script, digest, answers, definition }),
    definition,
    policy: buildPolicy({ level, policyId })
  });
  return { level };
}
