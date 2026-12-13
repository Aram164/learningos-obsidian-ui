import {
  MATERIALS_MANIFEST_PATH,
  decideMaterialLink,
  type MaterialLinkCheckPorts,
} from './material-link-core';

export interface MaterialLinkPorts extends MaterialLinkCheckPorts {
  loadManifestMap(): Promise<ReadonlyMap<string, readonly string[]>>;
  notify(message: string): void;
}

/** Handle one clicked obsidian://learningos-material citation URL. */
export async function openMaterialCitation(
  ports: MaterialLinkPorts,
  params: Readonly<Record<string, unknown>>,
): Promise<boolean> {
  let manifestMap: ReadonlyMap<string, readonly string[]>;
  try {
    manifestMap = await ports.loadManifestMap();
  } catch (_) {
    ports.notify(
      `LearningOS: could not read the materials record (${MATERIALS_MANIFEST_PATH}).`,
    );
    return false;
  }
  const decision = await decideMaterialLink(params, manifestMap, ports);
  if (!decision.ok) {
    ports.notify(decision.message);
    return false;
  }
  return true;
}
