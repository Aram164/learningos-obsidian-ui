/**
 * Minimal host declarations used for offline typechecking.
 *
 * Production builds resolve the real runtime modules from
 * Obsidian, Electron and Node. These declarations intentionally expose only
 * the host surface exercised by the checked source.
 */

interface ObsidianDomElementOptions {
  cls?: string | string[];
  text?: string;
  attr?: Record<string, string>;
}

interface HTMLElement {
  createEl<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    options?: ObsidianDomElementOptions,
  ): HTMLElementTagNameMap[K];

  createDiv(
    options?: ObsidianDomElementOptions,
  ): HTMLDivElement;

  createSpan(
    options?: ObsidianDomElementOptions,
  ): HTMLSpanElement;

  empty(): void;
  addClass(...classNames: string[]): void;
  removeClass(...classNames: string[]): void;
  toggleClass(className: string, value: boolean): void;
  setText(text: string): void;
  setAttr(name: string, value: string): void;
  setAttrs(attributes: Record<string, string>): void;
}

declare module 'obsidian' {
  /** Opaque subscription owned by the host's event lifecycle. */
  export type EventRef = object;

  export interface TAbstractFile {
    readonly path: string;
  }

  export interface PluginManifest {
    readonly version?: string;
    readonly dir?: string;
  }

  export interface WorkspaceView {
    readonly file?: TAbstractFile;

    /* Every leaf view is a View, which owns a scrollable content element. */
    readonly contentEl?: HTMLElement;

    render?(): unknown;
  }

  export interface WorkspaceSplit {
    collapse(): void;
    setSize?(pixels: number): void;
  }

  export interface Workspace {
    readonly leftSplit?: WorkspaceSplit;
    readonly rightSplit?: WorkspaceSplit;

    detachLeavesOfType(
      viewType: string,
    ): void;

    on(
      name: 'active-leaf-change',
      callback: (leaf: WorkspaceLeaf | null) => unknown,
    ): EventRef;

    on(
      name: 'resize' | 'layout-change' | 'file-open',
      callback: () => unknown,
    ): EventRef;

    onLayoutReady(
      callback: () => unknown,
    ): void;

    iterateAllLeaves(
      callback: (
        leaf: WorkspaceLeaf,
      ) => unknown,
    ): void;

    getLeavesOfType(
      viewType: string,
    ): WorkspaceLeaf[];

    getLeaf(
      newLeaf?: boolean | string,
    ): WorkspaceLeaf;

    getLeftLeaf?(
      split?: boolean,
    ): WorkspaceLeaf | null;

    getRightLeaf?(
      split?: boolean,
    ): WorkspaceLeaf | null;

    revealLeaf(
      leaf: WorkspaceLeaf,
    ): void;

    setActiveLeaf?(
      leaf: WorkspaceLeaf,
      options?: {
        focus?: boolean;
      },
    ): void;

    getActiveFile?():
      TAbstractFile | null;
  }

  export interface VaultAdapter {
    getBasePath(): string;

    exists(
      path: string,
    ): Promise<boolean>;

    stat?(
      path: string,
    ): Promise<{ mtime: number; size: number } | null>;

    read(
      path: string,
    ): Promise<string>;

    write(
      path: string,
      data: string,
    ): Promise<void>;

    /** Recursive; a folder that already exists is not an error. */
    mkdir(
      path: string,
    ): Promise<void>;

    /** Atomic read-modify-write of a plaintext file, hidden paths included. */
    process(
      path: string,
      fn: (data: string) => string,
    ): Promise<string>;
  }

  export interface TFile extends TAbstractFile {
    readonly extension: string;
  }

  export interface Vault {
    readonly adapter: VaultAdapter;

    on(name: 'create' | 'modify' | 'delete', callback: (file: TAbstractFile) => unknown): EventRef;
    on(name: 'rename', callback: (file: TAbstractFile, oldPath: string) => unknown): EventRef;

    getAbstractFileByPath(
      path: string,
    ): TAbstractFile | null;

    read(file: TFile): Promise<string>;

    create(path: string, data: string): Promise<TFile>;

    createFolder(path: string): Promise<unknown>;

    process(file: TFile, fn: (data: string) => string): Promise<string>;
  }

  export interface CommandManager {
    executeCommandById?(
      commandId: string,
    ): boolean | void;
    findCommand?(commandId: string): unknown;
    readonly commands?: Readonly<Record<string, unknown>>;
  }

  export interface ChatAgent {
    sendToChat?(
      prompt: string,
    ): Promise<unknown> | unknown;
  }

  export interface PluginRegistry {
    readonly plugins?:
      Record<
        string,
        ChatAgent | undefined
      >;
  }

  export interface App {
    readonly workspace: Workspace;
    readonly vault: Vault;
    readonly commands?: CommandManager;
    readonly plugins?: PluginRegistry;
  }

  export interface Command {
    readonly id: string;
    readonly name: string;
    readonly callback: () => unknown;
  }

  export class Plugin {
    readonly app: App;
    readonly manifest?: PluginManifest;

    constructor(app: App);

    registerMarkdownPostProcessor(
      processor: (element: HTMLElement, context: { sourcePath: string }) => void,
    ): unknown;

    registerView(
      viewType: string,
      viewCreator: (
        leaf: WorkspaceLeaf,
      ) => ItemView,
    ): void;

    registerEvent(event: EventRef): void;
    addStatusBarItem(): HTMLElement;
    registerDomEvent(target: Window, name: 'focus', callback: (event: FocusEvent) => unknown): void;

    addSettingTab(
      tab: PluginSettingTab,
    ): void;

    addRibbonIcon(
      icon: string,
      title: string,
      callback: () => unknown,
    ): HTMLElement;

    addCommand(
      command: Command,
    ): void;

    /** Public protocol API: `obsidian://<action>?…` with string params only. */
    registerObsidianProtocolHandler(
      action: string,
      handler: (params: Record<string, string>) => unknown,
    ): void;

    loadData<T = unknown>():
      Promise<T>;

    saveData<T>(
      data: T,
    ): Promise<void>;
  }

  export interface ToggleComponent {
    setValue(value: boolean): this;
    onChange(
      callback: (value: boolean) => unknown,
    ): this;
  }

  export interface DropdownComponent {
    addOption(value: string, display: string): this;
    setValue(value: string): this;
    onChange(
      callback: (value: string) => unknown,
    ): this;
  }

  export interface TextComponent {
    setValue(value: string): this;
    setPlaceholder(placeholder: string): this;
    onChange(
      callback: (value: string) => unknown,
    ): this;
  }

  export interface ButtonComponent {
    setButtonText(text: string): this;
    setCta(): this;
    onClick(
      callback: () => unknown,
    ): this;
  }

  export class PluginSettingTab {
    readonly app: App;
    readonly plugin: Plugin;
    readonly containerEl: HTMLElement;

    constructor(
      app: App,
      plugin: Plugin,
    );

    display(): void;
  }

  export interface WorkspaceLeaf {
    readonly app: App;
    readonly view?: WorkspaceView;

    getViewState(): {
      type: string;
      state?: Record<string, unknown>;
    };

    setViewState(viewState: {
      type: string;
      active?: boolean;
      state?: Record<string, unknown>;
    }): Promise<void> | void;

    setPinned?(
      pinned: boolean,
    ): void;

    updateHeader?(): void;

    openFile(
      file: TAbstractFile,
      /**
       * Optional view state. `eState.page` positions Obsidian's own PDF view;
       * a view that does not understand the key ignores it, so an unsupported
       * destination still opens the file (audit synthetic-learner-2026-09-12,
       * F07).
       */
      state?: { eState?: Record<string, unknown> },
    ): Promise<void> | void;
  }

  export class ItemView {
    readonly app: App;
    readonly leaf: WorkspaceLeaf;
    readonly contentEl: HTMLElement;

    constructor(leaf: WorkspaceLeaf);
  }

  export class Modal {
    readonly app: App;
    readonly contentEl: HTMLElement;

    constructor(app: App);

    open(): void;
    close(): void;
  }

  export class Notice {
    constructor(message: string, timeout?: number);
  }

  export class Setting {
    constructor(containerEl: HTMLElement);

    setName(name: string): this;
    setDesc(description: string): this;

    addToggle(
      callback: (
        component: ToggleComponent,
      ) => unknown,
    ): this;

    addDropdown(
      callback: (
        component: DropdownComponent,
      ) => unknown,
    ): this;

    addText(
      callback: (
        component: TextComponent,
      ) => unknown,
    ): this;

    addButton(
      callback: (
        component: ButtonComponent,
      ) => unknown,
    ): this;
  }

  export function setIcon(
    element: Element,
    iconId: string,
  ): void;

  export function parseYaml(yaml: string): unknown;

  export interface PdfRenderTask {
    readonly promise: Promise<void>;
    cancel?(): void;
  }

  export interface PdfPageProxy {
    getViewport(params: { scale: number }): { width: number; height: number };
    render(params: {
      canvasContext: CanvasRenderingContext2D;
      viewport: { width: number; height: number };
    }): PdfRenderTask;
  }

  export interface PdfDocumentProxy {
    readonly numPages: number;
    getPage(pageNumber: number): Promise<PdfPageProxy>;
    destroy?(): Promise<void> | void;
  }

  export interface PdfJsModule {
    getDocument(src: { data: Uint8Array }): {
      promise: Promise<PdfDocumentProxy>;
      destroy?(): Promise<void> | void;
    };
  }

  export function loadMathJax(): Promise<void>;
  export function renderMath(source: string, display: boolean): HTMLElement;
  export function finishRenderMath(): Promise<void>;

  export function loadPdfJs(): Promise<PdfJsModule>;
}

declare module 'electron' {
  export const shell: {
    openExternal(url: string): Promise<void> | void;
    openPath(path: string): Promise<string> | string;
  };

  export const webUtils: {
    getPathForFile(file: unknown): string;
  };
}

declare module 'node:child_process' {
  export interface ExecFileOptions {
    cwd?: string;
    timeout?: number;
    maxBuffer?: number;
    env?: Record<string, string | undefined>;
  }

  /** Node closes a writable stream with `end`; `stdin` is null if not piped. */
  export interface WritableChildStream {
    end(chunk: string): void;
  }

  export interface ChildProcess {
    readonly stdin?: WritableChildStream | null;
    once(event: 'exit', listener: (code: number | null, signal: string | null) => void): this;
    once(event: 'error', listener: (error: Error) => void): this;
    once(event: 'close', listener: (code: number | null, signal: string | null) => void): this;
  }

  export type ExecFileCallback = (
    error: Error | null,
    stdout: string,
    stderr: string,
  ) => void;

  export function execFile(
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: ExecFileCallback,
  ): ChildProcess;
}

declare module 'node:fs' {
  export const constants: {
    readonly X_OK: number;
    readonly O_WRONLY: number;
    readonly O_CREAT: number;
    readonly O_EXCL: number;
    readonly O_RDONLY: number;
    readonly O_NOFOLLOW?: number;
  };
  export function accessSync(path: string, mode: number): void;
  export function existsSync(
    path: string,
  ): boolean;

  export function readFileSync(
    path: string,
    encoding: 'utf8',
  ): string;

  export function realpathSync(
    path: string,
  ): string;

  /*
   * Directory reading, for the Library's folder browser.
   *
   * Declared to the shape this app actually calls — the two `readdirSync`
   * overloads it uses and the three `Stats` members it reads — rather than by
   * pulling in @types/node, which would also make every other Node API look
   * available to code that must keep running inside Obsidian's renderer.
   */
  export interface Dirent {
    readonly name: string;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
  }

  export interface Stats {
    readonly dev?: number;
    readonly ino?: number;
    readonly size: number;
    readonly mtimeMs?: number;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }

  export function lstatSync(
    path: string,
  ): Stats;

  export function statSync(
    path: string,
  ): Stats;

  export function lstatSync(
    path: string,
    options: { throwIfNoEntry: false },
  ): Stats | undefined;

  export function mkdirSync(
    path: string,
    options?: { recursive?: boolean; mode?: number },
  ): string | undefined;

  export function appendFileSync(
    path: string,
    data: string,
    encoding: 'utf8',
  ): void;

  export function readdirSync(
    path: string,
  ): string[];

  export interface ReadStream {
    on(event: 'data', listener: (chunk: Uint8Array) => void): this;
    on(event: 'end', listener: () => void): this;
    on(event: 'error', listener: (error: Error) => void): this;
  }

  export function createReadStream(path: string): ReadStream;

  export function readdirSync(
    path: string,
    options: { withFileTypes: true },
  ): Dirent[];
}

declare module 'node:fs/promises' {
  export interface FileHandle {
    writeFile(data: string, encoding: 'utf8'): Promise<void>;
    readFile(encoding: 'utf8'): Promise<string>;
    readFile(): Promise<Uint8Array>;
    stat(): Promise<Stats>;
    sync(): Promise<void>;
    close(): Promise<void>;
  }

  export function open(path: string, flags: number, mode?: number): Promise<FileHandle>;

  export function link(existingPath: string, newPath: string): Promise<void>;
  export function rename(oldPath: string, newPath: string): Promise<void>;
  export function unlink(path: string): Promise<void>;

  export interface Stats {
    readonly dev?: number;
    readonly ino?: number;
    readonly size: number;
    readonly mtimeMs?: number;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }

  export function lstat(path: string): Promise<Stats>;
  export function mkdir(path: string, options?: { recursive?: boolean; mode?: number }): Promise<string | undefined>;
  export function mkdtemp(prefix: string): Promise<string>;
  export function realpath(path: string): Promise<string>;
  export function writeFile(path: string, data: string, options?: { mode?: number }): Promise<void>;
  export function readFile(
    path: string,
  ): Promise<Uint8Array>;
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
}

declare module 'node:crypto' {
  export interface Hash {
    update(data: Uint8Array): Hash;
    digest(encoding: 'hex'): string;
  }

  export function createHash(
    algorithm: string,
  ): Hash;

  export interface RandomBytes {
    toString(encoding: 'hex'): string;
  }

  export function randomBytes(size: number): RandomBytes;
  export function randomUUID(): string;
}

declare module 'node:os' {
  export function tmpdir(): string;
  export function homedir(): string;
}

declare module 'node:path' {
  export const sep: string;

  export function join(
    ...paths: string[]
  ): string;

  export function dirname(
    path: string,
  ): string;

  export function basename(
    path: string,
  ): string;

  export function resolve(
    ...paths: string[]
  ): string;

  export function relative(
    from: string,
    to: string,
  ): string;

  export function isAbsolute(
    path: string,
  ): boolean;

  export function extname(
    path: string,
  ): string;
}

declare module 'node:process' {
  const process: {
    readonly pid: number;
    readonly platform: string;
    readonly env: Record<string, string | undefined>;
  };

  export default process;
}
