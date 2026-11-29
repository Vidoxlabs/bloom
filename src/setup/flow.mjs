// The eight-step first-run flow as a state machine over the shipped setup script. The
// autonomy step opens with nothing chosen and accepts only an explicit 1 to 5; the
// validators here never invent an answer. The flow is transport-agnostic: the terminal
// feeds it lines, and the tests feed it a script of lines.
import { BloomError } from '../errors.mjs';

const MULTI_MIN = { 'model-routes': 1, 'context-routes': 0 };

export const IDENTITY_PROMPTS = Object.freeze([
  ['first-agent-name', 'Name your agent'],
  ['first-agent-character', 'Describe its character in your own words'],
  ['first-agent-job', 'What is its job']
]);

/** A template applies only to the first-agent kind the person chose. */
export function matchesFirstAgentTemplate(template, choice) {
  return Boolean(template && choice && choice !== 'blank' && (template.template ?? template.id) === choice);
}

function isMulti(stepId) {
  return Object.hasOwn(MULTI_MIN, stepId);
}

function numberedChoice(index, choice) {
  return `  ${index + 1}) ${choice.label}`;
}

function renderStep(output, step, position, total) {
  output(`${position}/${total} ${step.title}`);
  output(`  ${step.explanation}`);
  output(`  You can change this later at ${step.changeLaterAt}.`);
  for (const [index, choice] of step.choices.entries()) output(numberedChoice(index, choice));
}

/** One question's answer, from a line of input. Returns null to ask again. */
function singleChoice(stepId, step, line, output) {
  const index = Number.parseInt(line ?? '', 10);
  if (!Number.isInteger(index) || index < 1 || index > step.choices.length) {
    if (stepId === 'autonomy') {
      output('  Nothing is preselected. Enter the number of the level you want, 1 to 5.');
    } else {
      output('  Enter the number of your choice.');
    }
    return null;
  }
  return step.choices[index - 1].value;
}

function multiChoice(stepId, step, line, output) {
  const tokens = String(line ?? '').trim().split(/[\s,]+/).filter(Boolean);
  const picks = [];
  for (const token of tokens) {
    const index = Number.parseInt(token, 10);
    if (!Number.isInteger(index) || index < 1 || index > step.choices.length) {
      output('  Enter the numbers of your choices, separated by spaces.');
      return null;
    }
    const value = step.choices[index - 1].value;
    if (!picks.includes(value)) picks.push(value);
  }
  if (picks.length < MULTI_MIN[stepId]) {
    output(stepId === 'model-routes' ? '  Choose at least one route.' : '  Enter the numbers you want, or none.');
    return null;
  }
  return picks;
}

/**
 * Run the whole flow. `input` returns one line at a time (null ends it), `output` renders.
 * `existing` holds earlier answers, so a re-run or a "go back" starts from them as defaults.
 * `template` prefills the first agent's identity and tool scope.
 *
 * @returns {Promise<{ answers: Record<string, any>, identity: { displayName: string, character: string, job: string }, finished: boolean } | null>}
 */
export async function runSetupFlow({ script, input, output, template = null, existing = null }) {
  const answers = { ...(existing ?? {}) };
  const defaults = template
    ? {
        'first-agent-name': template.displayName,
        'first-agent-character': template.character,
        'first-agent-job': template.job
      }
    : {};
  const total = script.steps.length;
  let position = 0;
  for (const step of script.steps) {
    position += 1;
    if (step.id === 'review') {
      // The review screen shows every answer with the setting it can be changed at.
      output(`${position}/${total} ${step.title}`);
      output(`  ${step.explanation}`);
      for (const earlier of script.steps) {
        if (earlier.id === 'review' || earlier.id === 'welcome') continue;
        const value = answers[earlier.id];
        const shown = Array.isArray(value) ? (value.length ? value.join(', ') : 'none') : String(value);
        output(`  ${earlier.title}: ${shown}`);
        output(`    Change later at ${earlier.changeLaterAt}.`);
      }
      for (const [index, choice] of step.choices.entries()) output(numberedChoice(index, choice));
      const pick = await ask(step, () => input(), output);
      if (pick === 'back') {
        return runSetupFlow({ script, input, output, template, existing: answers });
      }
      return { answers, identity: identityFrom(answers, defaults), finished: pick === 'finish' };
    }
    if (step.id === 'welcome') {
      renderStep(output, step, position, total);
      const pick = await ask(step, () => input(), output);
      if (pick === 'look-around') {
        output('  Setup stays unfinished; run bloom setup again when you are ready.');
        return null;
      }
      answers[step.id] = pick;
      continue;
    }
    if (step.id === 'first-agent') {
      renderStep(output, step, position, total);
      const pick = await ask(step, () => input(), output);
      answers[step.id] = pick;
      if (matchesFirstAgentTemplate(template, pick)) {
        // A template prefill: Enter keeps the template's own words.
        for (const [key, prompt] of IDENTITY_PROMPTS) {
          output(`${prompt} (Enter keeps the template's words):`);
          let line = await input();
          if (line === null) throw new BloomError('SETUP_CANCELLED', 'Setup was cancelled before it finished.');
          line = line.trim();
          if (!line) line = defaults[key];
          answers[key] = line;
        }
        continue;
      }
      for (const [key, prompt] of IDENTITY_PROMPTS) {
        output(`${prompt}:`);
        let line = await input();
        if (line === null) throw new BloomError('SETUP_CANCELLED', 'Setup was cancelled before it finished.');
        while (!line.trim()) {
          output('  Write at least a few words.');
          line = await input();
          if (line === null) throw new BloomError('SETUP_CANCELLED', 'Setup was cancelled before it finished.');
        }
        answers[key] = line.trim();
      }
      continue;
    }
    renderStep(output, step, position, total);
    const value = await ask(step, () => input(), output);
    answers[step.id] = value;
  }
  return { answers, identity: identityFrom(answers, defaults), finished: false };
}

async function ask(step, nextLine, output) {
  // The welcome step's "begin" needs no question when it is the default path.
  for (;;) {
    const line = await nextLine();
    if (line === null) throw new BloomError('SETUP_CANCELLED', 'Setup was cancelled before it finished.');
    const value = isMulti(step.id)
      ? multiChoice(step.id, step, line, output)
      : singleChoice(step.id, step, line, output);
    if (value !== null) return value;
  }
}

function identityFrom(answers, defaults) {
  return {
    displayName: answers['first-agent-name'] ?? defaults['first-agent-name'] ?? '',
    character: answers['first-agent-character'] ?? defaults['first-agent-character'] ?? '',
    job: answers['first-agent-job'] ?? defaults['first-agent-job'] ?? ''
  };
}

/** Map the flow's answers to the records' route list: kind and label only. */
export function routesFromAnswers(stepsById, answers) {
  const step = stepsById.get('model-routes');
  const picked = answers['model-routes'] ?? [];
  return picked.map((value) => {
    const choice = step.choices.find((entry) => entry.value === value);
    return { kind: value, label: choice?.label ?? value };
  });
}
