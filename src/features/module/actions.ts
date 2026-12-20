import type { ModuleActionsHost } from './ports';
import {
  chip,
  empty,
} from '../../components';
import { VIEW_MODULE } from '../../constants';
import type { ProjectionRecord } from '../../contracts/manifest';
import {
  asString as projectedString,
} from '../../projection/readers';
import {
  type ModuleTab,
  type ModuleRecordView,
  type SourceEntryView,
  readSourceEntries,
} from './model';

export async function selectTab(
  view: ModuleActionsHost,

    tab: ModuleTab,
  ): Promise<void> {
    if (!view.moduleId) {
      return;
    }

    view.tab = tab;

    const { moduleId, componentId } = view;
    await view.plugin.router.remember({
      name: 'module-detail',
      moduleId,
      componentId,
      tab,
    }, view.leaf, () => view.leaf.setViewState({
      type: VIEW_MODULE,
      active: true,
      state: {
        screen: 'detail',
        moduleId,
        componentId,
        tab,
      },
    }));
  }

export async function selectComponent(
  view: ModuleActionsHost,

    componentId: string | null,
  ): Promise<void> {
    if (!view.moduleId) {
      return;
    }

    view.componentId = componentId;

    const tab =
      view.tab
      ?? 'units';

    const { moduleId } = view;
    await view.plugin.router.remember({
      name: 'module-detail',
      moduleId,
      componentId,
      tab,
    }, view.leaf, () => view.leaf.setViewState({
      type: VIEW_MODULE,
      active: true,
      state: {
        screen: 'detail',
        moduleId,
        componentId,
        tab,
      },
    }));
  }

export function renderSources(
  view: ModuleActionsHost,

    root: HTMLElement,
    module: ModuleRecordView,
  ): void {
    const sourceMap =
      view.plugin.store.sourceMap(
        module.id,
      );

    const entries = readSourceEntries(
      sourceMap
        ? sourceMap.sources
        : null,
    );

    if (!entries.length) {
      empty(
        root,
        'No routed module sources yet',
        'Sources remain globally registered.',
      );
      return;
    }

    root.createEl('p', {
      cls: 'los-muted',
      text:
        'Roles in this module — not global quality scores.',
    });

    const groups =
      new Map<string, SourceEntryView[]>();

    for (const entry of entries) {
      const current =
        groups.get(entry.role);

      if (current) {
        current.push(entry);
      } else {
        groups.set(
          entry.role,
          [entry],
        );
      }
    }

    for (
      const [role, roleEntries]
      of groups
    ) {
      const group = root.createDiv({
        cls: 'los-source-role',
      });

      group.createDiv({
        cls: 'los-group-title',
        text:
          role.replaceAll('-', ' '),
      });

      for (const entry of roleEntries) {
        const row = group.createDiv({
          cls: 'los-row',
        });

        const source =
          entry.sourceId
            ? view.plugin.store.get(
              entry.sourceId,
            )
            : null;

        if (source) {
          chip(
            row,
            source,
            (record: ProjectionRecord) => {
              const id =
                projectedString(
                  record.id,
                );

              if (!id) {
                return;
              }

              return view.plugin
                .nav.openLibrary(id);
            },
          );
        }

        row.createEl('p', {
          text: entry.why,
        });

        if (entry.unitRouteCount) {
          const countText = entry.distinctUnitCount > 0 && entry.distinctUnitCount < entry.unitRouteCount
            ? `${entry.distinctUnitCount} unit${entry.distinctUnitCount === 1 ? '' : 's'} · ${entry.unitRouteCount} route${entry.unitRouteCount === 1 ? '' : 's'}`
            : entry.distinctUnitCount > 0
              ? `${entry.distinctUnitCount} unit${entry.distinctUnitCount === 1 ? '' : 's'}`
              : `${entry.unitRouteCount} stage route${entry.unitRouteCount === 1 ? '' : 's'}`;
          row.createDiv({
            cls: 'los-micro',
            text: countText,
          });
        }
      }
    }
  }
