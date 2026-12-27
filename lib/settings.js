import os from 'node:os'
import { call, callAsync, unwrap } from './native.js'

const initial = process.env.DSH_HOME
const home = os.homedir()
const env = () => ({ home, initial, dsh: process.env.DSH_HOME })

export const DEFAULT_SETTINGS = Object.freeze(call('settings.defaults', {
  env: { ...env(), bin: process.env.AGENT_MEMORY_BIN, store: process.env.AGENT_MEMORY_STORE },
}))
export const DEFAULT_DOCS_URL = DEFAULT_SETTINGS.docsUrl

export const settingsFileInfo = () => call('settings.files', { env: env() })
export const settingsDir = () => settingsFileInfo().dir
export const settingsFile = () => settingsFileInfo().settings
export const secretsFile = () => settingsFileInfo().secrets

export const normalizeSettings = (settings, defaults = DEFAULT_SETTINGS) => call('settings.normalize', { settings, defaults })
export const maskKey = key => call('settings.mask', { key: String(key ?? '') })
export const publicKeys = (keys = []) => call('settings.publicKeys', { keys })
export const publicSettings = (settings, keys = []) => call('settings.publicSettings', { settings, keys, base: DEFAULT_SETTINGS })
export const modelSummary = (settings, keys = []) => call('settings.modelSummary', { settings, keys })

async function persist(op, input) {
  return unwrap(await callAsync(`settings.${op}`, { ...input, env: env(), base: DEFAULT_SETTINGS }))
}

export const loadKeys = () => persist('loadKeys')
export async function saveKeys(keys) { await persist('saveKeys', { keys }) }
export const addOpenCodeKey = (key, label = '', expected) => persist('addKey', { key, label, expected })
export const removeOpenCodeKey = (id, expected) => persist('removeKey', { id, expected })
export const loadSettings = (config = {}) => persist('loadSettings', { config })
export const saveSettings = (settings, defaults, expected) => persist('saveSettings', { settings, defaults, expected })
export const buildStatus = (settings, model = null) => callAsync('settings.status', { settings, model, env: env(), path: process.env.PATH })
