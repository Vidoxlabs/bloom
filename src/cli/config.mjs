import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { modelAlias, modelAliasTable, resolveModel } from '@vidoxlabs/seed';
import { BloomError } from '../errors.mjs';
import { inspectEndpoint } from '../models.mjs';
import { checkKeyReference } from '../setup/credential-store.mjs';

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const invalid = message => new BloomError('CONFIG_INVALID', message, 400);

/** The one closed shape a provider name must fit: it keys the config file, so the name
 * the terminal asks for and the name this reader accepts are the same shape. */
const PROVIDER_NAME = /^[a-z][a-z0-9_-]{0,39}$/;

/** @param {string} name */
export function checkProviderName(name) {
  return typeof name === 'string' && PROVIDER_NAME.test(name);
}

export function readTerminalProvider(directory) {
  let config;
  try {
    config = JSON.parse(readFileSync(join(directory, 'config.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw invalid('Bloom could not read a valid config.json.');
  }
  if (!record(config) || config.version !== 1 || !record(config.providers)) {
    throw invalid('Use version 1 and a providers object in config.json.');
  }
  const entries = Object.entries(config.providers);
  if (entries.length === 0) return null;
  if (entries.length !== 1) throw invalid('Configure one terminal provider for the team shell.');
  const [[name, provider]] = entries;
  if (!checkProviderName(name) || !record(provider) ||
      provider.kind !== 'chat-completions' || typeof provider.baseURL !== 'string' ||
      (provider.locality !== undefined && !['local', 'cloud'].includes(provider.locality)) ||
      (provider.allowInsecureHttp !== undefined && typeof provider.allowInsecureHttp !== 'boolean') ||
      (provider.apiKeyEnv !== undefined &&
        (typeof provider.apiKeyEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(provider.apiKeyEnv))) ||
      (provider.apiKeyRef !== undefined && !checkKeyReference(provider.apiKeyRef))) {
    throw invalid('Check the provider fields in config.json.');
  }
  let endpoint;
  try { endpoint = inspectEndpoint(provider.baseURL, provider); }
  catch { throw invalid('The provider URL does not meet the endpoint rule.'); }
  // The config name keys saved model profiles; it is never an address.
  endpoint.name = name;
  const label = 'provider "' + name + '" (' + endpoint.description + ')';
  const { baseURL, locality, allowInsecureHttp, apiKeyEnv, apiKeyRef } = provider;
  return { baseURL, locality, allowInsecureHttp, apiKeyEnv, ...(apiKeyRef ? { apiKeyRef } : {}), ...endpoint, label, models: config.models };
}

// The alias a run uses and the backend model it names.
export function terminalSelection(provider, requested) {
  if (!record(provider.models) || !Array.isArray(provider.models.aliases)) {
    throw invalid('Configure model aliases in config.json.');
  }
  let table;
  try { table = modelAliasTable(provider.models.aliases.map(entry => modelAlias(entry))); }
  catch { throw invalid('Check the model aliases in config.json.'); }
  const selected = resolveModel(table, requested ?? provider.models.default);
  if (!selected.resolved) throw invalid('Choose a configured model alias with --model or models.default.');
  return { alias: requested ?? provider.models.default, backendModel: selected.backendModel };
}

/**
 * Write the one provider setup configures, merging into an existing config.json. The
 * terminal reads a single provider, so the entry replaces any earlier one by name;
 * everything else in the file is kept. Nothing here writes a key: the reference names
 * where the key lives, and the key itself went to the OS store's own prompt.
 * @param {string} directory the data directory
 * @param {{ name: string, provider: Record<string, unknown>, models?: Record<string, unknown> }} input
 */
export function writeProviderConfig(directory, { name, provider, models }) {
  if (!checkProviderName(name)) {
    throw invalid('Name the provider with lowercase letters, digits, dashes or underscores, starting with a letter.');
  }
  const file = join(directory, 'config.json');
  let config = { version: 1 };
  if (existsSync(file)) {
    try {
      config = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw invalid('Bloom could not read a valid config.json; fix or remove it and run setup again.');
    }
  }
  config.version = 1;
  config.providers = { [name]: provider };
  if (models) config.models = models;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  return { replaced: Object.keys(config.providers ?? {}).length > 0 };
}
