// The action classes the design brief's table governs, derived from the admitted tool
// faces. Reads are reads; workspace edits are reversible writes; a command is never
// proven reversible, so it classifies upward to external; anything credential-shaped
// classifies to the strictest class, which asks at every level.
export const LEVEL_NAMES = Object.freeze({
  1: 'Ask me first',
  2: 'Work alongside',
  3: 'Check in',
  4: 'Handle it',
  5: 'Run in the background'
});

const CREDENTIAL_SHAPED = /credential|secret|token|passphrase|key/i;

/**
 * The class one tool call belongs to.
 * @param {{ id: string, effect: string }} face the admitted tool face
 * @returns {'read' | 'write' | 'external' | 'spend' | 'credential'}
 */
export function actionClassFor(face) {
  if (CREDENTIAL_SHAPED.test(face.id)) return 'credential';
  if (face.id === 'workspace.shell.execute') return 'external';
  return face.effect === 'read' ? 'read' : 'write';
}

/**
 * The card's first line: the setting that caused the question, and where to change it.
 * @param {{ level: number, override?: string }} policy the session's policy, with the
 *   class's override when one applies
 * @returns {string}
 */
export function settingLine({ level, override }) {
  const name = LEVEL_NAMES[level] ?? `level ${level}`;
  const at = override === undefined
    ? 'settings.autonomy.level'
    : `settings.autonomy.overrides`;
  return `You set this agent to ${name}${override === undefined ? '' : ` for ${override} actions`}. Change: ${at}`;
}

/** The level that makes one class run without asking, for "always allow for this kind". */
export const AUTO_LEVEL = Object.freeze({ read: 2, write: 3, external: 5, spend: 5 });
