// The list of models as the service answers it (GET /v1/models), for the tests that need a signed-in person's models.
import { readMenu, type AccountModel } from '../src/lib/chat/account-models';

const entry = (id: string, more: object) => ({ id, object: 'model', owned_by: 'editmamei', ...more });
export const LIST = {
  object: 'list',
  start: 'haiku',
  data: [
    entry('inkling', { label: 'Inkling', api: 'chat', model: 'editmamei-ai', tools: 'small', max_images: 4 }),
    entry('haiku', { label: 'Claude Haiku', api: 'messages', model: 'claude-haiku-5-5', tools: 'sorted', max_images: 100, effort: 'high', context: 200_000 }),
    entry('luna', { label: 'GPT-6 Luna', api: 'responses', model: 'gpt-6-luna', tools: 'sorted', max_images: 100, effort: 'high' })
  ]
};
export const MENU = readMenu(LIST)!;
export type ListedId = 'inkling' | 'haiku' | 'luna';
export const MODELS = Object.fromEntries(MENU.models.map((m) => [m.id, m])) as Record<ListedId, AccountModel>;
