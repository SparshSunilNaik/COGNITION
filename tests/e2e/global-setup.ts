import { ownerApi } from './helpers';

/** Points the disposable instance at the fixture provider and disables real providers. */
export default async function globalSetup() {
  const api = await ownerApi();
  await api.patch('/api/settings', {
    defaultProvider: 'fixture',
    defaultModel: 'fixture-reader',
    providers: { ollama: { enabled: false, baseUrl: 'http://127.0.0.1:11434' }, openaiCompatible: [] },
  });
}
