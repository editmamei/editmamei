/**
 * The PhotoCraft module: connects the engine to PhotoCraft through PhotoCraft's own MCP server
 * (see `backends/photocraft/backend.ts`). Loaded only when `EDITMAMEI_PHOTOCRAFT` is set (`bridge`
 * or `headless`). The verbs run PhotoCraft directly through the connection set here; the module's
 * only tools are PhotoCraft's raw escape hatches (pc_run_steps, pc_list_commands), tier `dev`.
 */
import { KERNEL_ABI, type EditmameiModule, type HostApi } from '../../kernel/host-api.js';
import { EDITION } from '../../edition.js';
import { isToolAllowedInEdition } from '../../core/tool-tiers.js';
import { PhotoCraftBackend, type PhotoCraftConfig } from '../../backends/photocraft/backend.js';
import { setPhotoCraft } from '../../editors/photocraft/connection.js';
import { createPhotoCraftTools } from '../../tools/photocraft-tools.js';

export function createPhotoCraftModule(
  config: PhotoCraftConfig
): EditmameiModule & { backend: PhotoCraftBackend } {
  const backend = new PhotoCraftBackend(config);
  return {
    manifest: { id: 'photocraft', name: 'Editmamei PhotoCraft', abi: KERNEL_ABI },
    backend,
    register(host: HostApi): void {
      setPhotoCraft(backend);
      const defs = createPhotoCraftTools(backend).filter((def) =>
        isToolAllowedInEdition(def.tool.name, EDITION)
      );
      host.registerTools(defs);
    },
  };
}
