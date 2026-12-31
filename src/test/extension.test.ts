import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';

class MockUri {
  constructor(private readonly value: string) {}

  static parse(value: string): MockUri {
    return new MockUri(value);
  }

  static file(value: string): MockUri {
    return new MockUri(`file://${value}`);
  }

  static joinPath(base: MockUri, ...parts: string[]): MockUri {
    return new MockUri(`${base.value}/${parts.join('/')}`);
  }

  get fsPath(): string {
    return this.value.startsWith('file://') ? this.value.slice('file://'.length) : this.value;
  }

  toString(): string {
    return this.value;
  }
}

class MockPosition {
  constructor(
    public readonly line: number,
    public readonly character: number
  ) {}
}

class MockRange {
  constructor(
    public readonly start: MockPosition,
    public readonly end: MockPosition
  ) {}
}

class MockLocation {
  constructor(
    public readonly uri: MockUri,
    public readonly range: MockRange
  ) {}
}

class MockLanguageClient {
  async start(): Promise<void> {}

  async stop(_timeout?: number): Promise<void> {}

  dispose(): void {}

  isRunning(): boolean {
    return false;
  }
}

type JsonPosition = { line: number; character: number };
type JsonRange = { start: JsonPosition; end: JsonPosition };
type JsonLocation = { uri: string; range: JsonRange };

type ShowReferencesHandler = (
  uriString: string,
  pos: JsonPosition,
  locations?: JsonLocation[] | null
) => unknown;

type ExtensionModule = typeof import('../extension');

type ModuleLoad = (request: string, parent: NodeJS.Module | undefined, isMain: boolean) => unknown;

type ModuleLoader = typeof Module & { _load: ModuleLoad };

type MockExtensionContext = {
  subscriptions: Array<{ dispose(): void }>;
  globalStorageUri: { fsPath: string };
  storageUri: { fsPath: string };
};

type ShowTextDocumentCall = {
  uri: MockUri;
  options: { selection?: unknown } | undefined;
};

const FIXTURE_URI = 'file:///tmp/etymon-ext-fixture/Child.php';
const FIXTURE_POSITION: JsonPosition = { line: 3, character: 20 };
const FIXTURE_CALLER: JsonLocation = {
  uri: 'file:///tmp/etymon-ext-fixture/Caller.php',
  range: { start: { line: 3, character: 12 }, end: { line: 3, character: 16 } },
};
const FIXTURE_PARENT: JsonLocation = {
  uri: 'file:///tmp/etymon-ext-fixture/Parent.php',
  range: { start: { line: 1, character: 0 }, end: { line: 1, character: 5 } },
};
const FIXTURE_OTHER: JsonLocation = {
  uri: 'file:///tmp/etymon-ext-fixture/Other.php',
  range: { start: { line: 2, character: 0 }, end: { line: 2, character: 5 } },
};

const shownDocuments: ShowTextDocumentCall[] = [];
const executedCommands: Array<{ command: string; args: unknown[] }> = [];
const registeredCommands = new Map<string, unknown>();
const configValues: Record<string, unknown> = {
  multiRootMode: 'perFolder',
  verbosity: 'normal',
};

const outputChannel = {
  appendLine(_line: string) {},
  dispose() {},
};

const statusBarItem = {
  name: '',
  text: '',
  tooltip: '',
  command: '',
  show() {},
  hide() {},
  dispose() {},
};

const vscodeMock = {
  Uri: MockUri,
  Position: MockPosition,
  Range: MockRange,
  Location: MockLocation,
  StatusBarAlignment: { Left: 1, Right: 2 },
  workspace: {
    workspaceFolders: [],
    getConfiguration: () => ({
      get: (key: string) => configValues[key],
    }),
    onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
    onDidChangeConfiguration: () => ({ dispose() {} }),
  },
  window: {
    activeTextEditor: undefined,
    createOutputChannel: () => outputChannel,
    createStatusBarItem: () => statusBarItem,
    showErrorMessage: async (_message: string) => undefined,
    showInformationMessage: async () => undefined,
    showInputBox: async () => undefined,
    showQuickPick: async () => undefined,
    showTextDocument: async (uri: MockUri, options?: { selection?: unknown }) => {
      shownDocuments.push({ uri, options });
      return {};
    },
  },
  commands: {
    registerCommand: (command: string, handler: unknown) => {
      registeredCommands.set(command, handler);
      return { dispose() {} };
    },
    executeCommand: async (command: string, ...args: unknown[]) => {
      executedCommands.push({ command, args });
      return undefined;
    },
  },
};

const moduleLoader = Module as ModuleLoader;
let savedModuleLoad: ModuleLoad | undefined;
let extensionModule: ExtensionModule | undefined;
let extensionContext: MockExtensionContext | undefined;
let showReferences: ShowReferencesHandler | undefined;

function restoreModuleLoader(): void {
  if (savedModuleLoad) {
    moduleLoader._load = savedModuleLoad;
    savedModuleLoad = undefined;
  }
}

function getShowReferences(): ShowReferencesHandler {
  if (!showReferences) {
    assert.fail('php-etymon.showReferences handler was not registered');
  }
  return showReferences;
}

function assertNoUiSideEffects(): void {
  assert.deepStrictEqual(shownDocuments, [], 'showTextDocument should not be called');
  assert.deepStrictEqual(executedCommands, [], 'executeCommand should not be called');
}

before(async () => {
  const originalLoad = moduleLoader._load;
  savedModuleLoad = originalLoad;
  moduleLoader._load = (request, parent, isMain) => {
    if (request === 'vscode') {
      return vscodeMock;
    }
    if (request === 'vscode-languageclient/node') {
      return { LanguageClient: MockLanguageClient };
    }
    return originalLoad.call(moduleLoader, request, parent, isMain);
  };

  try {
    extensionModule = require('../extension') as ExtensionModule;
  } finally {
    restoreModuleLoader();
  }

  extensionContext = {
    subscriptions: [],
    globalStorageUri: { fsPath: '/tmp/etymon-ext-storage' },
    storageUri: { fsPath: '/tmp/etymon-ext-storage' },
  };

  await extensionModule.activate(
    extensionContext as unknown as Parameters<ExtensionModule['activate']>[0]
  );

  const handler = registeredCommands.get('php-etymon.showReferences');
  assert.strictEqual(
    typeof handler,
    'function',
    'php-etymon.showReferences should be registered by activate'
  );
  showReferences = handler as ShowReferencesHandler;
});

after(async () => {
  try {
    if (extensionModule) {
      await extensionModule.deactivate();
    }
  } finally {
    restoreModuleLoader();
    if (extensionContext) {
      for (const subscription of extensionContext.subscriptions) {
        subscription.dispose();
      }
      extensionContext.subscriptions.length = 0;
    }
    registeredCommands.clear();
    showReferences = undefined;
  }
});

beforeEach(() => {
  shownDocuments.length = 0;
  executedCommands.length = 0;
});

test('null locations are a safe no-op', async () => {
  const handler = getShowReferences();

  await handler(FIXTURE_URI, FIXTURE_POSITION, null);

  assertNoUiSideEffects();
});

test('undefined locations are a safe no-op', async () => {
  const handler = getShowReferences();

  await handler(FIXTURE_URI, FIXTURE_POSITION, undefined);

  assertNoUiSideEffects();
});

test('omitted locations are a safe no-op', async () => {
  const handler = getShowReferences();

  await handler(FIXTURE_URI, FIXTURE_POSITION);

  assertNoUiSideEffects();
});

test('empty locations array is a safe no-op', async () => {
  const handler = getShowReferences();

  await handler(FIXTURE_URI, FIXTURE_POSITION, []);

  assertNoUiSideEffects();
});

test('single location opens the document at the converted range', async () => {
  const handler = getShowReferences();

  await handler(FIXTURE_URI, FIXTURE_POSITION, [FIXTURE_CALLER]);

  assert.strictEqual(shownDocuments.length, 1, 'showTextDocument should be called once');
  assert.deepStrictEqual(executedCommands, [], 'executeCommand should not be called');

  const [call] = shownDocuments;
  assert.ok(call.uri instanceof MockUri, 'showTextDocument uri should be a vscode.Uri');
  assert.strictEqual(call.uri.toString(), FIXTURE_CALLER.uri);

  const selection = call.options?.selection;
  assert.ok(selection instanceof MockRange, 'selection should be a vscode.Range');
  assert.ok(selection.start instanceof MockPosition, 'start should be a vscode.Position');
  assert.ok(selection.end instanceof MockPosition, 'end should be a vscode.Position');
  assert.strictEqual(selection.start.line, FIXTURE_CALLER.range.start.line);
  assert.strictEqual(selection.start.character, FIXTURE_CALLER.range.start.character);
  assert.strictEqual(selection.end.line, FIXTURE_CALLER.range.end.line);
  assert.strictEqual(selection.end.character, FIXTURE_CALLER.range.end.character);
});

test('multiple locations invoke editor.action.showReferences with converted arguments', async () => {
  const handler = getShowReferences();
  const locations = [FIXTURE_PARENT, FIXTURE_OTHER];

  await handler(FIXTURE_URI, FIXTURE_POSITION, locations);

  assert.strictEqual(shownDocuments.length, 0, 'showTextDocument should not be called');
  assert.strictEqual(executedCommands.length, 1, 'executeCommand should be called once');

  const [command] = executedCommands;
  assert.strictEqual(command.command, 'editor.action.showReferences');
  assert.strictEqual(
    command.args.length,
    3,
    'editor.action.showReferences should receive uri, position, and locations'
  );

  const [uriArg, positionArg, locationsArg] = command.args;
  assert.ok(uriArg instanceof MockUri, 'first arg should be a vscode.Uri');
  assert.strictEqual(uriArg.toString(), FIXTURE_URI);
  assert.ok(positionArg instanceof MockPosition, 'second arg should be a vscode.Position');
  assert.strictEqual(positionArg.line, FIXTURE_POSITION.line);
  assert.strictEqual(positionArg.character, FIXTURE_POSITION.character);
  assert.ok(Array.isArray(locationsArg), 'third arg should be an array');

  const actualLocations = locationsArg as unknown[];
  assert.strictEqual(actualLocations.length, locations.length);
  locations.forEach((expected, index) => {
    const actual = actualLocations[index];
    assert.ok(actual instanceof MockLocation, `location ${index} should be a vscode.Location`);
    assert.ok(actual.uri instanceof MockUri, `location ${index} uri should be a vscode.Uri`);
    assert.strictEqual(actual.uri.toString(), expected.uri);
    assert.ok(
      actual.range instanceof MockRange,
      `location ${index} range should be a vscode.Range`
    );
    assert.ok(
      actual.range.start instanceof MockPosition,
      `location ${index} range start should be a vscode.Position`
    );
    assert.ok(
      actual.range.end instanceof MockPosition,
      `location ${index} range end should be a vscode.Position`
    );
    assert.strictEqual(actual.range.start.line, expected.range.start.line);
    assert.strictEqual(actual.range.start.character, expected.range.start.character);
    assert.strictEqual(actual.range.end.line, expected.range.end.line);
    assert.strictEqual(actual.range.end.character, expected.range.end.character);
  });
});
