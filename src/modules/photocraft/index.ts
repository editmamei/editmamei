/**
 * The PhotoCraft module: `pc_*` tools that drive PhotoCraft through PhotoCraft's own MCP
 * server (see `backends/photocraft/backend.ts`). Loaded only when `EDITMAMEI_PHOTOCRAFT` is
 * set (`bridge` or `headless`); the tools are tier `dev`, so only a dev build registers them.
 */
import { KERNEL_ABI, type EditmameiModule, type HostApi } from '../../kernel/host-api.js';
import { EDITION } from '../../edition.js';
import { isToolAllowedInEdition } from '../../core/tool-tiers.js';
import { PhotoCraftBackend, type PhotoCraftConfig } from '../../backends/photocraft/backend.js';
import { createPhotoCraftTools } from '../../tools/photocraft-tools.js';

export function createPhotoCraftModule(
  config: PhotoCraftConfig
): EditmameiModule & { backend: PhotoCraftBackend } {
  const backend = new PhotoCraftBackend(config);
  return {
    manifest: { id: 'photocraft', name: 'Editmamei PhotoCraft Tools', abi: KERNEL_ABI },
    backend,
    register(host: HostApi): void {
      const defs = createPhotoCraftTools(backend).filter((def) =>
        isToolAllowedInEdition(def.tool.name, EDITION)
      );
      host.registerTools(defs);
    },
  };
}
