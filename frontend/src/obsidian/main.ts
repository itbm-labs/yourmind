import { Notice, Plugin, TFolder, normalizePath } from 'obsidian';
import '../index.css';
import './obsidian.css';
import { createEmptyMindMap } from '../state/exportImport';
import { MAP_FILE_SUFFIX } from '../state/schemaVersion';
import { VIEW_TYPE_YOURMIND, YourMindView } from './YourMindView';

export default class YourMindPlugin extends Plugin {
  async onload(): Promise<void> {
    this.registerView(VIEW_TYPE_YOURMIND, (leaf) => new YourMindView(leaf, this));
    this.registerExtensions(['ymind'], VIEW_TYPE_YOURMIND);

    this.addRibbonIcon('git-branch', 'Create new YourMind mind map', () => {
      void this.createNewMindMap();
    });

    this.addCommand({
      id: 'create-new-mind-map',
      name: 'Create new mind map',
      callback: () => {
        void this.createNewMindMap();
      },
    });

    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file) => {
        if (file instanceof TFolder) {
          menu.addItem((item) => {
            item
              .setTitle('New YourMind mind map')
              .setIcon('git-branch')
              .onClick(() => {
                void this.createNewMindMap(file.path);
              });
          });
        }
      }),
    );
  }

  private async createNewMindMap(targetFolderPath?: string): Promise<void> {
    try {
      let folderPath = targetFolderPath ?? '';
      if (!targetFolderPath) {
        const activeFile = this.app.workspace.getActiveFile();
        if (activeFile?.parent) {
          folderPath = activeFile.parent.isRoot() ? '' : activeFile.parent.path;
        }
      }

      const baseTitle = 'Untitled mind map';
      let title = baseTitle;
      let filePath = normalizePath(
        folderPath ? `${folderPath}/${title}${MAP_FILE_SUFFIX}` : `${title}${MAP_FILE_SUFFIX}`,
      );

      for (let i = 2; await this.app.vault.adapter.exists(filePath); i++) {
        title = `${baseTitle} ${i}`;
        filePath = normalizePath(
          folderPath ? `${folderPath}/${title}${MAP_FILE_SUFFIX}` : `${title}${MAP_FILE_SUFFIX}`,
        );
      }

      const doc = createEmptyMindMap(title, this.manifest.version || '0.0.0-dev');
      const content = JSON.stringify(doc, null, 2) + '\n';
      const createdFile = await this.app.vault.create(filePath, content);

      const leaf = this.app.workspace.getLeaf(false);
      await leaf.openFile(createdFile);
    } catch (err) {
      new Notice(
        err instanceof Error ? `YourMind: ${err.message}` : 'YourMind: Could not create mind map',
      );
    }
  }
}
