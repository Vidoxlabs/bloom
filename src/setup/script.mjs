// The shipped first-run setup script, byte-identical to the umbrella's canonical copy
// (templates/agent-setup/setup-script.json). The umbrella's check enforces the equality at
// bloom's pin; this module records the digest so an accidental local edit fails the tests.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** sha256 of the shipped copy. The umbrella's canonical file must hash the same. */
export const SETUP_SCRIPT_DIGEST = '5984926d6bfb58a8bef0e16c5233adb1d328ca0684c09f51b5ac9191d026620f';

const MULTI_SELECT_STEPS = new Set(['model-routes', 'context-routes']);

/**
 * Read and validate the shipped setup script.
 * @returns {{
 *   script: { schema: number, title: string, steps: any[] },
 *   digest: string,
 *   stepsById: Map<string, any>
 * }}
 */
export function loadSetupScript() {
  const text = readFileSync(new URL('./setup-script.json', import.meta.url), 'utf8');
  const digest = createHash('sha256').update(text).digest('hex');
  if (digest !== SETUP_SCRIPT_DIGEST) {
    throw new Error('The shipped setup script does not match its recorded digest; restore the umbrella\'s canonical copy.');
  }
  const script = JSON.parse(text);
  if (script.schema !== 1 || !Array.isArray(script.steps) || script.steps.length === 0) {
    throw new Error('The shipped setup script is not a schema 1 script with steps.');
  }
  const stepsById = new Map(script.steps.map((step) => [step.id, step]));
  for (const step of script.steps) {
    if (!step.id || !step.title || !Array.isArray(step.choices) || step.choices.length === 0) {
      throw new Error(`The setup step ${step.id} is missing its id, title, or choices.`);
    }
  }
  const autonomy = stepsById.get('autonomy');
  if (!autonomy || !autonomy.choices.some((choice) => choice.value === 1)) {
    throw new Error('The setup script has no autonomy step with its five levels.');
  }
  return { script, digest, stepsById };
}

/** The steps a person answers with more than one choice, or none at all. */
export function isMultiSelectStep(stepId) {
  return MULTI_SELECT_STEPS.has(stepId);
}

/** The change-later path a step's answer carries, for the review screen's Change links. */
export function changeLaterAt(step) {
  return step.changeLaterAt ?? 'settings.setup.summary';
}
