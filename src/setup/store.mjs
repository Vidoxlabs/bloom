// The records first-run setup writes in the person's data directory, never in a repository:
// the answers, the agent definition (seed's CAP-20.1 record), and the autonomy policy
// (seed's CAP-21.1 record). Every record is validated by seed before it is written, and
// none of them ever holds a key, a token, or an endpoint; the validators refuse those.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { agentDefinition, autonomyPolicy, checkAgentDefinition, checkAutonomyPolicy } from '@vidoxlabs/seed';

import { BloomError } from '../errors.mjs';
import { matchesFirstAgentTemplate } from './flow.mjs';

export const ANSWERS_FILE = 'setup.answers.json';
export const POLICY_FILE = 'autonomy.policy.json';
export const AGENTS_DIR = 'agents';
const MODE = { mode: 0o600 };

const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
const shortId = (prefix) => `${prefix}-${randomUUID().replace(/-/g, '').slice(0, 8)}`;

/** Read one JSON record, or null when the file is absent. A corrupt file is an error. */
function readJson(directory, file) {
  const path = join(directory, file);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new BloomError('SETUP_RECORD_INVALID', `The saved ${file} is not valid JSON. Run bloom setup again.`);
  }
}

function writeJson(directory, file, value) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(join(directory, file), JSON.stringify(value, null, 2) + '\n', MODE);
}

/** The answers record a finished setup writes, naming the agent it created. */
export function buildAnswers({ script, digest, answers, definition }) {
  return {
    kind: 'setup.answers',
    schema: 1,
    script: { version: script.schema, digest },
    answers: { ...answers, 'agent-id': definition.id },
    review: { finished: true, changeLaterAt: 'settings.setup.summary' },
    completedAt: new Date().toISOString()
  };
}

/**
 * The agent definition from the person's answers, in seed's closed shape.
 * @param {{ template: any, firstAgentKind?: string, identity: { displayName: string, character: string, job: string },
 *   workflowStyle: string, autonomy: number, routes: Array<{ kind: string, label: string }>,
 *   policyId: string, confirmationId: string }} input
 */
export function buildDefinition({ template, firstAgentKind, identity, workflowStyle, autonomy, routes, policyId, confirmationId }) {
  const source = matchesFirstAgentTemplate(template, firstAgentKind) ? template : null;
  const definition = {
    kind: 'agent.definition',
    schema: 1,
    id: shortId('agent'),
    fromTemplate: source?.template ?? null,
    displayName: identity.displayName,
    character: identity.character,
    job: identity.job,
    workflowStyle,
    autonomy: { policy: policyId },
    modelRoutes: routes,
    toolScope: source?.toolScope ?? [],
    instructions: source?.instructions ?? [],
    ownerConfirmation: { confirmation: confirmationId },
  };
  const { ok, errors } = checkAgentDefinition(definition);
  if (!ok) throw new BloomError('SETUP_RECORD_INVALID', `The agent definition does not fit seed's contract: ${errors.join(' ')}`);
  return agentDefinition(definition);
}

/** The autonomy policy the person's chosen level produces, in seed's closed shape. */
export function buildPolicy({ level, policyId }) {
  const policy = {
    kind: 'autonomy.policy',
    schema: 1,
    id: policyId,
    level,
    overrides: {},
    standingRules: [],
    spendBudget: null,
  };
  const { ok, errors } = checkAutonomyPolicy(policy);
  if (!ok) throw new BloomError('SETUP_RECORD_INVALID', `The autonomy policy does not fit seed's contract: ${errors.join(' ')}`);
  return autonomyPolicy(policy);
}

/** Write every setup record at once. Nothing is written unless every record validates. */
export function writeSetupRecords(directory, { answers, definition, policy }) {
  if (!record(answers) || !record(definition) || !record(policy)) {
    throw new BloomError('SETUP_RECORD_INVALID', 'Setup cannot write its records before they are built.');
  }
  writeJson(directory, ANSWERS_FILE, answers);
  writeJson(join(directory, AGENTS_DIR), `${definition.id}.json`, definition);
  writeJson(directory, POLICY_FILE, policy);
  return { answers: join(directory, ANSWERS_FILE) };
}

/** The saved answers record, or null when setup has not run. */
export function readAnswers(directory) {
  return readJson(directory, ANSWERS_FILE);
}

/** The saved agent definition, or null. The file's shape is checked, not trusted. */
export function readDefinition(directory) {
  const answers = readAnswers(directory);
  if (!answers) return null;
  const saved = readJson(join(directory, AGENTS_DIR), `${answers.answers?.['agent-id']}.json`);
  if (!saved) return null;
  const { ok } = checkAgentDefinition(saved);
  return ok ? agentDefinition(saved) : saved;
}

/** The saved autonomy policy, or null. */
export function readPolicy(directory) {
  const saved = readJson(directory, POLICY_FILE);
  if (!saved) return null;
  const { ok } = checkAutonomyPolicy(saved);
  return ok ? autonomyPolicy(saved) : saved;
}

/** The ids setup generates: one agent, one policy, one confirmation. */
export function setupIds() {
  return { policyId: shortId('policy'), confirmationId: shortId('confirm') };
}

/**
 * "Always allow for this kind": write one per-class override into the saved policy, at the
 * level the table names for that class, and return the updated policy. The credential
 * class never reaches here; it asks at every level and nothing widens it.
 * @param {{ directory: string, actionClass: 'read' | 'write' | 'external' | 'spend', level: number }} input
 */
export function allowClass({ directory, actionClass, level }) {
  const policy = readPolicy(directory);
  if (!policy || !checkAutonomyPolicy(policy).ok) {
    throw new BloomError('POLICY_INVALID', 'The saved autonomy policy cannot be changed; run bloom setup again.');
  }
  const updated = autonomyPolicy({
    ...policy,
    overrides: { ...policy.overrides, [actionClass]: level }
  });
  writeJson(directory, POLICY_FILE, updated);
  return updated;
}

/**
 * Write a policy the person changed in settings (a standing rule they wrote, an override
 * they set): validated by seed before it is written, so a malformed rule never replaces a
 * working policy.
 * @param {string} directory the data directory
 * @param {Record<string, unknown>} policy the new policy record
 */
export function writePolicy(directory, policy) {
  const { ok, errors } = checkAutonomyPolicy(policy);
  if (!ok) throw new BloomError('POLICY_INVALID', `The autonomy policy does not fit seed's contract: ${errors.join(' ')}`);
  const updated = autonomyPolicy(policy);
  writeJson(directory, POLICY_FILE, updated);
  return updated;
}
