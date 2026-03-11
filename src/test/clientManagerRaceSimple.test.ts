import test from 'node:test';
import assert from 'node:assert/strict';

// Simple test to verify the race condition fix logic without vscode dependencies
test('pending operations map prevents race conditions', async () => {
  const pendingStarts = new Map<string, Promise<void>>();
  const clients = new Map<string, string>();
  let callCount = 0;

  // Simulate the startForFolder logic
  async function startForFolder(key: string): Promise<void> {
    // Check if client already exists
    if (clients.has(key)) {
      return;
    }

    // Check if startup is already in progress
    const existingStart = pendingStarts.get(key);
    if (existingStart) {
      return existingStart;
    }

    // Create and store the startup promise
    const startPromise = doStartForFolder(key);
    pendingStarts.set(key, startPromise);

    try {
      await startPromise;
    } finally {
      // Clean up pending operation regardless of success/failure
      pendingStarts.delete(key);
    }
  }

  async function doStartForFolder(key: string): Promise<void> {
    // Double-check if client was created while we were waiting
    if (clients.has(key)) {
      return;
    }

    callCount++;
    // Simulate async work
    await new Promise(resolve => setTimeout(resolve, 50));
    clients.set(key, `client-${key}`);
  }

  // Make concurrent calls to startForFolder
  const promises = [
    startForFolder('folder1'),
    startForFolder('folder1'),
    startForFolder('folder1')
  ];

  await Promise.all(promises);

  // Verify that the actual startup method was only called once
  assert.strictEqual(callCount, 1, 'Startup method should only be called once');
  
  // Verify only one client was created
  assert.strictEqual(clients.size, 1, 'Only one client should be created');
  assert.ok(clients.has('folder1'), 'Client should exist for folder1');
});

test('rapid sequential calls are handled correctly', async () => {
  const pendingStarts = new Map<string, Promise<void>>();
  const clients = new Map<string, string>();
  let callCount = 0;

  async function startForFolder(key: string): Promise<void> {
    if (clients.has(key)) {
      return;
    }

    const existingStart = pendingStarts.get(key);
    if (existingStart) {
      return existingStart;
    }

    const startPromise = doStartForFolder(key);
    pendingStarts.set(key, startPromise);

    try {
      await startPromise;
    } finally {
      pendingStarts.delete(key);
    }
  }

  async function doStartForFolder(key: string): Promise<void> {
    if (clients.has(key)) {
      return;
    }

    callCount++;
    await new Promise(resolve => setTimeout(resolve, 30));
    clients.set(key, `client-${key}`);
  }

  // Make rapid sequential calls
  await startForFolder('folder1');
  await startForFolder('folder1');
  await startForFolder('folder1');

  assert.strictEqual(callCount, 1, 'Startup method should only be called once for sequential calls');
  assert.strictEqual(clients.size, 1, 'Only one client should exist');
});

test('different folders can start concurrently', async () => {
  const pendingStarts = new Map<string, Promise<void>>();
  const clients = new Map<string, string>();
  let callCount = 0;

  async function startForFolder(key: string): Promise<void> {
    if (clients.has(key)) {
      return;
    }

    const existingStart = pendingStarts.get(key);
    if (existingStart) {
      return existingStart;
    }

    const startPromise = doStartForFolder(key);
    pendingStarts.set(key, startPromise);

    try {
      await startPromise;
    } finally {
      pendingStarts.delete(key);
    }
  }

  async function doStartForFolder(key: string): Promise<void> {
    if (clients.has(key)) {
      return;
    }

    callCount++;
    await new Promise(resolve => setTimeout(resolve, 30));
    clients.set(key, `client-${key}`);
  }

  // Start different folders concurrently
  const promises = [
    startForFolder('folder1'),
    startForFolder('folder2'),
    startForFolder('folder1'), // Duplicate
    startForFolder('folder2')  // Duplicate
  ];

  await Promise.all(promises);

  // Should have called startup twice (once for each unique folder)
  assert.strictEqual(callCount, 2, 'Startup method should be called twice for two different folders');
  assert.strictEqual(clients.size, 2, 'Two clients should be created');
  assert.ok(clients.has('folder1'), 'Client should exist for folder1');
  assert.ok(clients.has('folder2'), 'Client should exist for folder2');
});
