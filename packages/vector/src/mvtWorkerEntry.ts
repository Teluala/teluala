/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import { handleMvtWorkerRequest, type MvtWorkerRequest } from './mvtDecode.js';

interface MvtWorkerScope {
  onmessage: ((event: MessageEvent<MvtWorkerRequest>) => void) | null;
  postMessage(message: unknown, transfer: Transferable[]): void;
}

const workerScope = globalThis as unknown as MvtWorkerScope;
workerScope.onmessage = (event) => {
  const response = handleMvtWorkerRequest(event.data);
  workerScope.postMessage(response.message, response.transferables);
};
