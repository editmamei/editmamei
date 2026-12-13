/**
 * Every editor tool's real schema, registered the way the server does at runtime: Photoshop's and
 * GIMP's through the server. PhotoCraft has no tools of its own: its verbs run it directly.
 */
import { EditmameiServer } from '@editmamei/core/server.ts';
import type { ToolSpec } from '@editmamei/core/tool-registry.ts';
import type { GimpInstall } from '@editmamei/backends/gimp/detect.ts';

const FAKE_GIMP_INSTALL: GimpInstall = {
  source: 'conventional',
  path: 'C:/Program Files/GIMP 3/bin/gimp-console-3.2.exe',
  launch: { command: 'C:/Program Files/GIMP 3/bin/gimp-console-3.2.exe', args: [] },
};

export function realSpecs(): Map<string, ToolSpec> {
  const server = new EditmameiServer({
    editors: {
      registerPhotoshop: true,
      registerGimp: true,
      gimpInstall: FAKE_GIMP_INSTALL,
      gimpDetectionTimedOut: false,
    },
  }) as unknown as { toolRegistry: { list(): ToolSpec[] } };
  return new Map(server.toolRegistry.list().map((t) => [t.name, t]));
}
