// The --answers mode: the whole flow as one file, for CI and scripts. The file still has
// to say a level explicitly; nothing here fills a gap or picks a default.
import { readFileSync } from 'node:fs';

import { BloomError } from '../errors.mjs';
import { isMultiSelectStep } from './script.mjs';
import { IDENTITY_PROMPTS } from './flow.mjs';

/**
 * Read and validate an answers file.
 * @param {import('./script.mjs').loadSetupScript} script the loaded setup script
 * @param {string} file the answers file's path
 * @returns {{ answers: Record<string, any>, identity: { displayName: string, character: string, job: string } }}
 */
export function readAnswersFile({ script, file }) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new BloomError('ANSWERS_INVALID', 'The answers file is not valid JSON.');
  }
  const answers = parsed?.answers;
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
    throw new BloomError('ANSWERS_INVALID', 'The answers file needs an answers object.');
  }
  for (const step of script.steps) {
    if (step.id === 'review' || step.id === 'welcome') continue;
    const value = answers[step.id];
    if (step.id === 'autonomy') {
      if (!Number.isInteger(value) || value < 1 || value > 5) {
        throw new BloomError('ANSWERS_INVALID',
          'The answers file names no autonomy level. Add "autonomy": 1 to 5; setup never chooses one.');
      }
      continue;
    }
    if (isMultiSelectStep(step.id)) {
      if (!Array.isArray(value)) {
        throw new BloomError('ANSWERS_INVALID', `The answers for ${step.id} must be a list of the step's values.`);
      }
      for (const entry of value) {
        if (!step.choices.some((choice) => choice.value === entry)) {
          throw new BloomError('ANSWERS_INVALID', `${entry} is not a choice of the ${step.id} step.`);
        }
      }
      if (step.id === 'model-routes' && value.length === 0) {
        throw new BloomError('ANSWERS_INVALID', 'The model-routes step needs at least one route.');
      }
      continue;
    }
    if (!step.choices.some((choice) => choice.value === value)) {
      throw new BloomError('ANSWERS_INVALID', `The answers file names no ${step.id} choice the setup script offers.`);
    }
  }
  const identity = {};
  for (const [key] of IDENTITY_PROMPTS) {
    const value = answers[key];
    if (typeof value !== 'string' || !value.trim()) {
      throw new BloomError('ANSWERS_INVALID', `The answers file needs a short ${key.replace('first-agent-', '')} for the first agent.`);
    }
    identity[key] = value.trim();
  }
  return {
    answers,
    identity: {
      displayName: identity['first-agent-name'],
      character: identity['first-agent-character'],
      job: identity['first-agent-job']
    }
  };
}
