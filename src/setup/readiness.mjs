// Setup readiness: what a session needs before it may run. Typed reasons, never a guess:
// no setup, an unfinished setup, no level, no route that can answer, a subscription route
// that cannot run yet. This is the one readiness bloom's commands and the umbrella's doctor
// read; the demo runtime stays exempt.
import { agentReadiness, checkAgentDefinition, checkAutonomyPolicy } from '@vidoxlabs/seed';

import { readAnswers, readDefinition, readPolicy } from './store.mjs';
import { readTerminalProvider } from '../cli/config.mjs';
import { keyPresent, storeTool } from './credential-store.mjs';

/** A route is runnable when the person's own configuration can answer through it. */
function routeVerdict(kind, provider, env, tool) {
  if (kind === 'subscription') return { runnable: false, detail: 'subscription routes are not runnable yet' };
  if (!provider) return { runnable: false, detail: 'no provider is configured in the private config file' };
  const { local } = provider;
  if (kind === 'api-key') {
    if (provider.apiKeyEnv && env[provider.apiKeyEnv]) return { runnable: true, detail: 'the configured key setting is present' };
    if (provider.apiKeyRef) {
      const present = keyPresent({ tool, service: provider.apiKeyRef.service, account: provider.apiKeyRef.account });
      if (present.present) return { runnable: true, detail: 'the key is present in the credential store' };
      return { runnable: false, detail: tool.platform === 'none'
        ? 'this platform has no store adapter; name an environment variable in the config file instead'
        : 'the key is not in the credential store yet' };
    }
    if (provider.apiKeyEnv) return { runnable: false, detail: `the ${provider.apiKeyEnv} setting is empty` };
    return { runnable: false, detail: 'the configured provider names no key setting' };
  }
  if (kind === 'local-model') {
    if (!local) return { runnable: false, detail: 'the configured provider is a cloud one' };
    return { runnable: true, detail: 'a local provider is configured' };
  }
  return { runnable: false, detail: 'an unknown route kind' };
}

/**
 * The state of a data directory: what setup wrote, and what still blocks a session.
 * @param {{ dataDirectory: string, env?: Record<string, string | undefined>, tool?: any }} input
 * @returns {{ complete: boolean, reasons: Array<{ code: string, detail: string }>,
 *   answers: any, definition: any, policy: any, routes: Array<{ kind: string, label: string, runnable: boolean, detail: string }> }}
 */
export function setupReadiness({ dataDirectory, env = process.env, tool = storeTool() }) {
  const reasons = [];
  const answers = readAnswers(dataDirectory);
  if (!answers) {
    return { complete: false, reasons: [{ code: 'setup-not-run', detail: 'run bloom setup' }], answers: null, definition: null, policy: null, routes: [] };
  }
  if (answers.review?.finished !== true) {
    reasons.push({ code: 'setup-incomplete', detail: 'finish the review step to complete setup' });
  }
  const definition = readDefinition(dataDirectory);
  const policy = readPolicy(dataDirectory);
  const definitionErrors = definition && checkAgentDefinition(definition).ok ? [] : checkAgentDefinition(definition ?? {}).errors;
  if (!definition || definitionErrors.length) {
    reasons.push({ code: 'definition-invalid', detail: 'the saved agent definition does not fit seed\'s contract' });
  }
  const policyErrors = policy && checkAutonomyPolicy(policy).ok ? [] : checkAutonomyPolicy(policy ?? {}).errors;
  if (!policy || policyErrors.length) {
    reasons.push({ code: 'policy-invalid', detail: 'the saved autonomy policy does not fit seed\'s contract' });
  } else if (definition && definition.autonomy && policy.id !== definition.autonomy.policy) {
    reasons.push({ code: 'policy-mismatch', detail: 'the definition references another policy' });
  }
  let routes = [];
  if (definition && Array.isArray(definition.modelRoutes)) {
    let provider = null;
    try {
      provider = readTerminalProvider(dataDirectory);
    } catch {
      provider = null; // An unreadable provider configuration is a route detail, not a crash.
    }
    routes = definition.modelRoutes.map((route) => ({ ...route, ...routeVerdict(route.kind, provider, env, tool) }));
    if (definition.modelRoutes.length === 0) {
      reasons.push({ code: 'no-model-route', detail: 'choose at least one model route in settings' });
    } else if (!routes.some((route) => route.runnable)) {
      reasons.push({ code: 'no-runnable-route', detail: routes.map((route) => `${route.kind}: ${route.detail}`).join('; ') });
    }
  }
  if (definition && policy && !reasons.some((reason) => reason.code === 'definition-invalid' || reason.code === 'policy-invalid' || reason.code === 'policy-mismatch')) {
    const facts = {
      autonomyPolicy: { policy: policy.id, verdict: 'verified' },
      ...(routes.find((route) => route.runnable)
        ? { modelRoute: { kind: routes.find((route) => route.runnable).kind, label: routes.find((route) => route.runnable).label, verdict: 'verified' } }
        : {}),
      ownerConfirmation: definition.ownerConfirmation
        ? { confirmation: definition.ownerConfirmation.confirmation, verdict: 'verified' }
        : undefined
    };
    for (const reason of agentReadiness(definition, facts).reasons) {
      reasons.push({ code: reason, detail: 'seed\'s readiness refuses this definition' });
    }
  }
  return { complete: reasons.length === 0, reasons, answers, definition, policy, routes };
}
