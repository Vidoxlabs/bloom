import { createCodingRuntime } from '../coding-loop.mjs';
import { createChatProvider, demoProvider, unconfiguredProvider } from '../models.mjs';
import { demoAdapter } from '../demo.mjs';
import { endpointRedactor } from '../endpoint-privacy.mjs';
import { lazyCredential, storeTool } from '../setup/credential-store.mjs';

export function selectProviders({
  demo, model, env = process.env, headless = false, profile = null, cloud = false, ...configured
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
  // A configured endpoint also drives the coding runtime, which a workspace session uses.
  const coding = !demo && configured.baseURL
    ? [createCodingRuntime({ provider: teamProvider, headless, profile, cloud })] : [];
  return { teamProvider, adapters: demo ? [demoAdapter] : coding, redact, credential };
}
