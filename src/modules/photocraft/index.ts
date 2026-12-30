/**
 * The PhotoCraft module: connects the engine to PhotoCraft through PhotoCraft's own MCP server
 * (see `backends/photocraft/backend.ts`). Loaded when PhotoCraft is installed and the `editor` pin
 * allows it, or when `EDITMAMEI_PHOTOCRAFT` switches it on (`auto`, `bridge` or `headless`); `off` leaves it out. The verbs run PhotoCraft directly through the connection set here, and a caller
 * can run PhotoCraft's raw commands through it (editors/photocraft/raw.ts); the module adds no
 * tools of its own.
 */
import { KERNEL_ABI, type EditmameiModule, type HostApi } from '../../kernel/host-api.js';
import { PhotoCraftBackend, type PhotoCraftConfig } from '../../backends/photocraft/backend.js';
import { setPhotoCraft } from '../../editors/photocraft/connection.js';

export function createPhotoCraftModule(
  config: PhotoCraftConfig
): EditmameiModule & { backend: PhotoCraftBackend } {
  const backend = new PhotoCraftBackend(config);
  return {
    manifest: { id: 'photocraft', name: 'Editmamei PhotoCraft', abi: KERNEL_ABI },
    backend,
    register(_host: HostApi): void {
      setPhotoCraft(backend);
    },
  };
}
