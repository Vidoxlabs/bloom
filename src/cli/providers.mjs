import { createCodingRuntime } from '../coding-loop.mjs';
import { createChatProvider, demoProvider, unconfiguredProvider } from '../models.mjs';
import { demoAdapter } from '../demo.mjs';
import { endpointRedactor } from '../endpoint-privacy.mjs';
import { lazyCredential, storeTool } from '../setup/credential-store.mjs';
import { allowClass, readPolicy } from '../setup/store.mjs';
import { AUTO_LEVEL } from '../setup/action-class.mjs';

export function selectProviders({
  demo, model, env = process.env, headless = false, profile = null, cloud = false,
  dataDirectory = null, approvePolicy = 'deny', ...configured
}) {
  const defaultModel = model ?? env.BLOOM_MODEL;
  const redact = !demo && configured.baseURL ? endpointRedactor(configured.baseURL) : undefined;
  const keyName = configured.apiKeyEnv ?? (configured.terminal ? undefined : 'BLOOM_API_KEY');
  // The credential is read at call time, only inside the provider adapter: an environment
  // name wins first, then the OS credential store reference. Never at start, never logged.
  const credential = keyName || configured.apiKeyRef
    ? () => lazyCredential({ envName: keyName, env, reference: configured.apiKeyRef, tool: storeTool() })
    : undefined;
  const teamProvider = demo ? demoProvider : configured.baseURL
    ? createChatProvider({ ...configured, defaultModel, apiKey: credential, redact })
    : unconfiguredProvider;
  // The session's autonomy policy is read from the person's data before each gated action,
  // so an "always allow" written mid-run applies to the next one. Demo runs carry none.
  const policy = demo || !dataDirectory ? null : () => readPolicy(dataDirectory);
  const onAllowClass = demo || !dataDirectory ? null : (actionClass) => {
    const level = AUTO_LEVEL[actionClass];
    if (!level) return null;
    try {
      return allowClass({ directory: dataDirectory, actionClass, level });
    } catch {
      return null;
    }
  };
  // A configured endpoint also drives the coding runtime, which a workspace session uses.
  const coding = !demo && configured.baseURL
    ? [createCodingRuntime({
        provider: teamProvider, headless, profile, cloud, policy, onAllowClass,
        headlessApprove: headless ? approvePolicy : 'deny'
      })] : [];
  return { teamProvider, adapters: demo ? [demoAdapter] : coding, redact, credential };
}
