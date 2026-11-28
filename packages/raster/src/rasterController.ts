/*!
 * Copyright (c) 2026 The Teluala Authors
 * SPDX-License-Identifier: MIT
 */
import {
  BoundedCache,
  isRetryableError,
  retryDelay,
  type FrameState,
  type LayerContext,
  type GroundSurface,
  type HeightTile,
  type TiledGroundSurface,
} from 'teluala';

import { selectWebMercatorRasterTiles } from './tileSelector.js';
import { DEFAULT_MAX_CACHE_TILES, abortReason } from './types.js';
import type { WebMercatorRasterSelectorOptions } from './tileSelector.js';
import type {
  RasterLayerController,
  RasterRenderEntry,
  RasterTileCoordinate,
  RasterTileResponse,
  RasterTileSource,
} from './types.js';

export interface RasterControllerOptions extends WebMercatorRasterSelectorOptions {
  readonly source: RasterTileSource;
  /**
   * Heights to drape the imagery onto. `'engine'`: follow the surface the
   * engine passes in `FrameState.groundSurface`, re-attaching heights when
   * its identity changes; a surface without `fetchHeights` counts as none.
   */
  readonly groundSurface?: TiledGroundSurface | 'engine';
  readonly maxCacheTiles?: number;
  readonly fallbackMinZoom?: number;
  readonly retries?: number;
  readonly retryDelay?: (attempt: number, error: unknown) => number;
  readonly shouldRetry?: (error: unknown) => boolean;
  readonly attribution?: readonly string[];
  readonly selectTiles?: (frame: FrameState) => readonly RasterTileCoordinate[];
  readonly onError?: (error: Error) => void;
  /**
   * Hold the previous frame until every selected tile has settled (ready,
   * missing or failed), then publish the new set at once; give up waiting
   * after this many milliseconds and publish what is ready. Omitted: publish
   * on every arrival (progressive).
   */
  readonly holdUntilComplete?: number;
  /**
   * Which selected tiles the hold waits for (default: all). Evaluated at each
   * update, so it may depend on the current view (e.g. tiles fully on screen).
   * Once they have settled, the rest are published as they arrive.
   */
  readonly holdFilter?: (tile: RasterTileCoordinate) => boolean;
}

export interface RasterControllerSnapshot {
  readonly requested: number;
  readonly attempts: number;
  readonly retried: number;
  readonly selected: number;
  readonly fallbacks: number;
  readonly loading: number;
  readonly ready: number;
  readonly missing: number;
  readonly failed: number;
  readonly aborted: number;
  readonly evicted: number;
  /** Entry lists handed to the backend. */
  readonly commits: number;
  /** Updates that kept the previous frame because the selection was incomplete. */
  readonly held: number;
  /** Commits made by the hold timing out. */
  readonly holdTimeouts: number;
  /** Height tiles attached to an already loaded image after a ground surface change. */
  readonly heightReloads: number;
}

/** Options `reconfigure` accepts: those that do not change which images exist. */
export type RasterControllerReconfigurable = Partial<
  Pick<
    RasterControllerOptions,
    | 'minZoom'
    | 'maxZoom'
    | 'tileSize'
    | 'maxTiles'
    | 'fallbackMinZoom'
    | 'retries'
    | 'retryDelay'
    | 'shouldRetry'
    | 'holdUntilComplete'
    | 'holdFilter'
  >
>;

const RECONFIGURABLE = new Set<string>([
  'minZoom',
  'maxZoom',
  'tileSize',
  'maxTiles',
  'fallbackMinZoom',
  'retries',
  'retryDelay',
  'shouldRetry',
  'holdUntilComplete',
  'holdFilter',
]);

export interface RasterController extends RasterLayerController {
  snapshot(): RasterControllerSnapshot;
  /**
   * Fetch the tiles again (all, or those `match` accepts) after the source's
   * content changed without the tile keys changing. A selected tile keeps
   * drawing its previous image until the new one arrives (a failed reload
   * keeps it and reports through `onError`); a tile still loading is started
   * again; a cached tile outside the selection is dropped, to be fetched
   * again when it is selected.
   */
  reloadTiles(match?: (tile: RasterTileCoordinate) => boolean): void;
  /**
   * Replace the ground surface (`null`: flat). Images are kept; each loaded
   * tile keeps drawing as it was until its heights from the new surface
   * arrive, then switches. `null` drops heights at once. Heights still
   * arriving from a replaced surface are ignored; a failed fetch keeps the
   * tile as it was and reports through `onError`. With `groundSurface:
   * 'engine'`, the next change of `FrameState.groundSurface` replaces it again.
   */
  setGroundSurface(surface: TiledGroundSurface | null): void;
  /**
   * Change options in place. Selector options take effect at the next
   * update; loaded images are kept. `source` and `groundSurface` are
   * rejected (use `setSource` / `setGroundSurface`), as is any other key
   * not listed in `RasterControllerReconfigurable` (`maxCacheTiles` included).
   * An option given as `undefined` returns to its default.
   */
  reconfigure(options: RasterControllerReconfigurable): void;
  /**
   * Replace the source and fetch every tile from it, with the same rules as
   * `reloadTiles`: a selected tile keeps drawing its previous image until
   * the new one arrives. Returns the previous source without destroying it,
   * so the caller can reuse it (for example when switching back) or destroy
   * it. The controller destroys only the source it holds when it is destroyed.
   */
  setSource(source: RasterTileSource): RasterTileSource;
}

interface TileRecord {
  readonly tile: RasterTileCoordinate;
  readonly abort: AbortController;
  status: 'loading' | 'ready' | 'missing' | 'error';
  response?: RasterTileResponse;
  height?: HeightTile;
  /** Identifies the latest height fetch for this record; older ones are ignored. */
  heightRequest?: object;
}

function tileKey(tile: RasterTileCoordinate): string {
  return `${tile.z}/${tile.x}/${tile.y}`;
}

function tileBounds(tile: RasterTileCoordinate): RasterRenderEntry['bounds'] {
  const width = 2 ** tile.z;
  const latitude = (y: number) =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / width))) * 180) / Math.PI;
  return {
    west: (tile.x / width) * 360 - 180,
    east: ((tile.x + 1) / width) * 360 - 180,
    north: latitude(tile.y),
    south: latitude(tile.y + 1),
  };
}

function ancestor(tile: RasterTileCoordinate, zoom: number): RasterTileCoordinate {
  const scale = 2 ** (tile.z - zoom);
  return { z: zoom, x: Math.floor(tile.x / scale), y: Math.floor(tile.y / scale) };
}

type ReadyRecord = TileRecord & { readonly response: RasterTileResponse };
function isReady(record: TileRecord | undefined): record is ReadyRecord {
  return record?.status === 'ready' && record.response !== undefined;
}
function children(tile: RasterTileCoordinate): RasterTileCoordinate[] {
  return [0, 1, 2, 3].map((i) => ({
    z: tile.z + 1,
    x: tile.x * 2 + (i & 1),
    y: tile.y * 2 + (i >> 1),
  }));
}

function tileUv(
  tile: RasterTileCoordinate,
  sourceTile: RasterTileCoordinate,
): RasterRenderEntry['uv'] {
  const scale = 2 ** (tile.z - sourceTile.z);
  const offsetX = tile.x - sourceTile.x * scale;
  const offsetY = tile.y - sourceTile.y * scale;
  return {
    west: offsetX / scale,
    north: offsetY / scale,
    east: (offsetX + 1) / scale,
    south: (offsetY + 1) / scale,
  };
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : Boolean(
        error &&
          typeof error === 'object' &&
          'name' in error &&
          (error as { name?: unknown }).name === 'AbortError',
      );
}

/** The current selection and everything derived from it, replaced as one value
 * so the tiles, their coverage ancestors and the change signature cannot drift apart. */
interface Selection {
  readonly tiles: readonly RasterTileCoordinate[];
  readonly coverage: readonly RasterTileCoordinate[];
  /** Everything the publish step may read for these tiles — the tiles, their
   * coverage and every ancestor in between — coarsest first. One definition
   * drives loading, cancellation and eviction, so a fallback the publish step
   * could use is requested early and never thrown away first. */
  readonly wanted: ReadonlyMap<string, RasterTileCoordinate>;
  readonly signature: string;
}

const EMPTY_SELECTION: Selection = { tiles: [], coverage: [], wanted: new Map(), signature: '' };

function resolveSelection(
  tiles: readonly RasterTileCoordinate[],
  signature: string,
  fallbackMinZoom: number,
): Selection {
  const coverage = new Map<string, RasterTileCoordinate>();
  const byZoom = new Map<number, Map<string, RasterTileCoordinate>>();
  const want = (tile: RasterTileCoordinate): void => {
    let level = byZoom.get(tile.z);
    if (!level) byZoom.set(tile.z, (level = new Map()));
    level.set(tileKey(tile), tile);
  };
  for (const tile of tiles) {
    want(tile);
    if (tile.z <= fallbackMinZoom) continue;
    const value = ancestor(tile, fallbackMinZoom);
    coverage.set(tileKey(value), value);
    for (let zoom = fallbackMinZoom; zoom < tile.z; zoom++) want(ancestor(tile, zoom));
  }
  const wanted = new Map<string, RasterTileCoordinate>();
  for (const zoom of [...byZoom.keys()].sort((a, b) => a - b)) {
    for (const [key, tile] of byZoom.get(zoom)!) wanted.set(key, tile);
  }
  return { tiles: [...tiles], coverage: [...coverage.values()], wanted, signature };
}

function waitForRetry(delay: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(abortReason(signal));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      Math.max(0, delay),
    );
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function validateSource(source: RasterTileSource | undefined): asserts source is RasterTileSource {
  if (!source || typeof source.getTile !== 'function') {
    throw new TypeError('raster source.getTile is required');
  }
}

function isTiledGroundSurface(
  surface: GroundSurface | null | undefined,
): surface is TiledGroundSurface {
  const candidate = surface as Partial<TiledGroundSurface> | null | undefined;
  return (
    typeof candidate?.heightAt === 'function' &&
    typeof candidate.fetchHeights === 'function' &&
    typeof candidate.attribution === 'function'
  );
}

function validateGroundSurface(surface: TiledGroundSurface | null | undefined): void {
  if (surface && !isTiledGroundSurface(surface)) {
    throw new TypeError(
      'groundSurface.heightAt, groundSurface.fetchHeights, and groundSurface.attribution are required',
    );
  }
}

/** Options derived from RasterControllerOptions that may change after construction. */
interface ResolvedOptions {
  readonly selector: WebMercatorRasterSelectorOptions;
  readonly fallbackMinZoom: number;
  readonly retries: number;
  readonly retryDelay: RasterControllerOptions['retryDelay'];
  readonly shouldRetry: RasterControllerOptions['shouldRetry'];
  readonly holdUntilComplete: number | undefined;
  readonly holdFilter: RasterControllerOptions['holdFilter'];
}

function resolveOptions(options: RasterControllerOptions, maxCacheTiles: number): ResolvedOptions {
  const maxSelectedTiles = options.maxTiles ?? 160;
  const fallbackMinZoom = options.fallbackMinZoom ?? options.minZoom ?? 2;
  const retries = options.retries ?? 2;
  if (!Number.isInteger(maxCacheTiles) || maxCacheTiles < maxSelectedTiles) {
    throw new RangeError('maxCacheTiles must be an integer not smaller than maxTiles');
  }
  if (!Number.isInteger(fallbackMinZoom) || fallbackMinZoom < 0 || fallbackMinZoom > 30) {
    throw new RangeError('fallbackMinZoom must be an integer within 0..30');
  }
  if (!Number.isInteger(retries) || retries < 0) {
    throw new RangeError('retries must be a non-negative integer');
  }
  if (options.retryDelay !== undefined && typeof options.retryDelay !== 'function') {
    throw new TypeError('retryDelay must be a function');
  }
  if (options.shouldRetry !== undefined && typeof options.shouldRetry !== 'function') {
    throw new TypeError('shouldRetry must be a function');
  }
  return {
    selector: {
      minZoom: options.minZoom,
      maxZoom: options.maxZoom,
      tileSize: options.tileSize,
      maxTiles: options.maxTiles,
    },
    fallbackMinZoom,
    retries,
    retryDelay: options.retryDelay,
    shouldRetry: options.shouldRetry,
    holdUntilComplete: options.holdUntilComplete,
    holdFilter: options.holdFilter,
  };
}

/** Own viewport-driven XYZ requests and ImageBitmap lifetimes. */
export function createRasterController(options: RasterControllerOptions): RasterController {
  validateSource(options?.source);
  const followEngine = options.groundSurface === 'engine';
  const initialSurface = followEngine
    ? null
    : (options.groundSurface as TiledGroundSurface | undefined);
  validateGroundSurface(initialSurface);
  const maxCacheTiles = options.maxCacheTiles ?? DEFAULT_MAX_CACHE_TILES;
  let current: RasterControllerOptions = options;
  let config = resolveOptions(current, maxCacheTiles);
  let source = options.source;
  let surface: TiledGroundSurface | null = initialSurface ?? null;
  /** Bumped on every surface change; heights fetched under an older value are ignored. */
  let surfaceGeneration = 0;
  let engineSurface: GroundSurface | null = null;
  let heightReloads = 0;
  let reselect = false;
  const records = new BoundedCache<string, TileRecord>({ limit: maxCacheTiles });
  let context: LayerContext | null = null;
  let destroyed = false;
  let requested = 0;
  let attempts = 0;
  let retried = 0;
  let failed = 0;
  let aborted = 0;
  let evicted = 0;
  let selection = EMPTY_SELECTION;
  let entriesDirty = true;
  let fallbacks = 0;
  let commits = 0;
  let held = 0;
  let holdTimeouts = 0;
  let selectedAt = 0;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;

  const reloads = new Map<string, AbortController>();

  const release = (record: TileRecord): void => {
    if (record.status === 'loading' && !record.abort.signal.aborted) aborted++;
    record.abort.abort();
    const key = tileKey(record.tile);
    reloads.get(key)?.abort();
    reloads.delete(key);
    record.response?.image.close();
  };

  const start = (tile: RasterTileCoordinate): void => {
    const key = tileKey(tile);
    const record: TileRecord = {
      tile,
      abort: new AbortController(),
      status: 'loading',
    };
    records.set(key, record);
    requested++;
    const load = async (): Promise<RasterTileResponse | undefined> => {
      let attempt = 0;
      while (true) {
        attempt++;
        attempts++;
        try {
          return await source.getTile(tile.z, tile.x, tile.y, {
            signal: record.abort.signal,
          });
        } catch (error) {
          if (record.abort.signal.aborted || isAbort(error)) throw error;
          const retryable = config.shouldRetry?.(error) ?? isRetryableError(error);
          if (attempt > config.retries || !retryable) throw error;
          retried++;
          const delay = config.retryDelay?.(attempt, error) ?? retryDelay(attempt, error);
          await waitForRetry(delay, record.abort.signal);
        }
      }
    };
    const generation = surfaceGeneration;
    const height = surface
      ? surface.fetchHeights(tile.z, tile.x, tile.y).catch((error: unknown) => {
          if (!destroyed && records.peek(key) === record && !isAbort(error)) {
            options.onError?.(error instanceof Error ? error : new Error(String(error)));
          }
          return undefined;
        })
      : Promise.resolve(undefined);
    void Promise.all([load(), height])
      .then(([response, heightTile]) => {
        if (destroyed || records.peek(key) !== record) {
          response?.image.close();
          return;
        }
        record.response = response;
        if (response && generation !== surfaceGeneration && surface) {
          attachHeights(record);
          return;
        }
        record.height = generation === surfaceGeneration ? heightTile : undefined;
        record.status = response ? 'ready' : 'missing';
        entriesDirty = true;
        context?.invalidate();
      })
      .catch((error: unknown) => {
        if (destroyed || records.peek(key) !== record) return;
        if (isAbort(error)) {
          aborted++;
          records.delete(key);
          return;
        }
        record.status = 'error';
        entriesDirty = true;
        failed++;
        options.onError?.(error instanceof Error ? error : new Error(String(error)));
        context?.invalidate();
      });
  };

  /** Fetch heights for a loaded image from the current surface and swap them in on arrival. */
  const attachHeights = (record: TileRecord): void => {
    const target = surface;
    if (!target) return;
    const key = tileKey(record.tile);
    const request = {};
    record.heightRequest = request;
    const isLatest = () =>
      !destroyed && records.peek(key) === record && record.heightRequest === request;
    const settle = (heightTile: HeightTile | undefined, swap: boolean): void => {
      record.heightRequest = undefined;
      if (swap) {
        record.height = heightTile;
        heightReloads++;
      }
      if (record.status === 'loading' && record.response) {
        if (!swap) record.height = undefined;
        record.status = 'ready';
      }
      entriesDirty = true;
      context?.invalidate();
    };
    target.fetchHeights(record.tile.z, record.tile.x, record.tile.y).then(
      (heightTile) => {
        if (isLatest()) settle(heightTile, true);
      },
      (error: unknown) => {
        if (!isLatest()) return;
        if (!isAbort(error)) {
          options.onError?.(error instanceof Error ? error : new Error(String(error)));
        }
        settle(undefined, false);
      },
    );
  };

  const replaceGroundSurface = (next: TiledGroundSurface | null): void => {
    if (next === surface) return;
    surface = next;
    surfaceGeneration++;
    for (const record of records.values()) {
      record.heightRequest = undefined;
      if (!record.response) continue;
      if (next) {
        attachHeights(record);
      } else {
        if (record.status === 'loading') record.status = 'ready';
        if (record.height !== undefined) record.height = undefined;
        entriesDirty = true;
      }
    }
    if (entriesDirty) context?.invalidate();
  };

  const reload = (match?: (tile: RasterTileCoordinate) => boolean): void => {
    for (const [key, record] of [...records.entries()]) {
      if (match && !match(record.tile)) continue;
      if (!selection.wanted.has(key) || record.status !== 'ready') {
        release(record);
        records.delete(key);
        entriesDirty = true;
        if (selection.wanted.has(key)) start(record.tile);
        continue;
      }
      reloads.get(key)?.abort();
      const abort = new AbortController();
      reloads.set(key, abort);
      requested++;
      attempts++;
      source.getTile(record.tile.z, record.tile.x, record.tile.y, { signal: abort.signal }).then(
        (response) => {
          if (reloads.get(key) === abort) reloads.delete(key);
          if (destroyed || abort.signal.aborted || records.peek(key) !== record) {
            response?.image.close();
            return;
          }
          const previous = record.response;
          record.response = response;
          record.status = response ? 'ready' : 'missing';
          previous?.image.close();
          entriesDirty = true;
          context?.invalidate();
        },
        (error: unknown) => {
          if (reloads.get(key) === abort) reloads.delete(key);
          if (destroyed || abort.signal.aborted || isAbort(error)) return;
          failed++;
          options.onError?.(error instanceof Error ? error : new Error(String(error)));
        },
      );
    }
  };

  return {
    init(value): void {
      if (destroyed) throw new Error('raster controller is destroyed');
      if (context) throw new Error('raster controller is already initialized');
      context = value;
    },
    update(frame) {
      if (destroyed) throw new Error('raster controller is destroyed');
      if (!context) throw new Error('raster controller is not initialized');
      if (followEngine && (frame.groundSurface ?? null) !== engineSurface) {
        engineSurface = frame.groundSurface ?? null;
        replaceGroundSurface(isTiledGroundSurface(engineSurface) ? engineSurface : null);
      }
      const nextTiles =
        options.selectTiles?.(frame) ?? selectWebMercatorRasterTiles(frame, config.selector);
      const nextSignature = nextTiles.map(tileKey).join(',');
      if (reselect || nextSignature !== selection.signature) {
        reselect = false;
        selection = resolveSelection(nextTiles, nextSignature, config.fallbackMinZoom);
        entriesDirty = true;
        selectedAt = performance.now();
        for (const [key, record] of records) {
          if (!selection.wanted.has(key) && record.status === 'loading') {
            release(record);
            records.delete(key);
          }
        }
        for (const [key, tile] of selection.wanted) {
          if (!records.get(key)) start(tile);
        }
        for (const [, record] of records.prune((key) => selection.wanted.has(key))) {
          release(record);
          evicted++;
        }
      }
      if (!entriesDirty) return {};
      const holdMs = config.holdUntilComplete;
      if (holdMs !== undefined) {
        const waitFor = config.holdFilter
          ? selection.tiles.filter(config.holdFilter)
          : selection.tiles;
        const pending = waitFor.some((tile) => records.peek(tileKey(tile))?.status === 'loading');
        const waited = performance.now() - selectedAt;
        if (pending && waited < holdMs) {
          held++;
          if (holdTimer === undefined) {
            holdTimer = setTimeout(() => {
              holdTimer = undefined;
              context?.invalidate();
            }, holdMs - waited);
          }
          return {};
        }
        if (pending) holdTimeouts++;
      }
      commits++;
      const entries: RasterRenderEntry[] = [];
      fallbacks = 0;
      const coverageKeys = new Set(selection.coverage.map(tileKey));
      const publish = (
        record: ReadyRecord,
        tile: RasterTileCoordinate,
        selected: RasterTileCoordinate,
      ): void => {
        records.get(tileKey(record.tile));
        entries.push({
          key: tileKey(tile),
          sourceKey: tileKey(record.tile),
          tile,
          sourceTile: record.tile,
          image: record.response.image,
          height: record.height,
          bounds: tileBounds(tile),
          uv: tileUv(tile, record.tile),
        });
        if (record.tile.z !== selected.z) fallbacks++;
      };
      const resolve = (tile: RasterTileCoordinate, selected: RasterTileCoordinate): void => {
        const own = records.peek(tileKey(tile));
        if (isReady(own)) {
          publish(own, tile, selected);
          return;
        }
        const quadrants = children(tile);
        if (quadrants.some((child) => isReady(records.peek(tileKey(child))))) {
          for (const child of quadrants) resolve(child, selected);
          return;
        }
        for (let zoom = tile.z - 1; zoom >= config.fallbackMinZoom; zoom--) {
          const candidateTile = ancestor(tile, zoom);
          if (zoom === config.fallbackMinZoom && coverageKeys.has(tileKey(candidateTile))) {
            fallbacks++;
            return;
          }
          const candidate = records.peek(tileKey(candidateTile));
          if (!isReady(candidate)) continue;
          publish(candidate, tile, selected);
          return;
        }
      };
      for (const tile of selection.tiles) resolve(tile, tile);
      const selectedKeys = new Set(selection.tiles.map(tileKey));
      for (const tile of selection.coverage) {
        const sourceKey = tileKey(tile);
        if (selectedKeys.has(sourceKey)) continue;
        const record = records.peek(sourceKey);
        if (record?.status !== 'ready' || !record.response) continue;
        records.get(sourceKey);
        entries.push({
          key: `coverage:${sourceKey}`,
          sourceKey,
          tile,
          sourceTile: tile,
          image: record.response.image,
          height: record.height,
          bounds: tileBounds(tile),
          uv: tileUv(tile, tile),
        });
      }
      entriesDirty = false;
      return { entries };
    },
    attribution(): readonly string[] {
      return [...new Set([...(options.attribution ?? []), ...(surface?.attribution() ?? [])])];
    },
    reloadTiles(match?: (tile: RasterTileCoordinate) => boolean): void {
      if (destroyed) throw new Error('raster controller is destroyed');
      reload(match);
    },
    setGroundSurface(next: TiledGroundSurface | null): void {
      if (destroyed) throw new Error('raster controller is destroyed');
      validateGroundSurface(next);
      replaceGroundSurface(next ?? null);
    },
    reconfigure(partial: RasterControllerReconfigurable): void {
      if (destroyed) throw new Error('raster controller is destroyed');
      if (!partial || typeof partial !== 'object') {
        throw new TypeError('reconfigure options must be an object');
      }
      for (const key of Object.keys(partial)) {
        if (key === 'source') throw new TypeError('use setSource() to replace the source');
        if (key === 'groundSurface') {
          throw new TypeError('use setGroundSurface() to replace the ground surface');
        }
        if (!RECONFIGURABLE.has(key)) throw new TypeError(`${key} cannot be reconfigured`);
      }
      const { holdUntilComplete, holdFilter } = partial;
      if (
        'holdUntilComplete' in partial &&
        holdUntilComplete !== undefined &&
        (typeof holdUntilComplete !== 'number' ||
          Number.isNaN(holdUntilComplete) ||
          holdUntilComplete < 0)
      ) {
        throw new RangeError('holdUntilComplete must be a non-negative number of milliseconds');
      }
      if ('holdFilter' in partial && holdFilter !== undefined && typeof holdFilter !== 'function') {
        throw new TypeError('holdFilter must be a function');
      }
      const next = { ...current, ...partial };
      const resolved = resolveOptions(next, maxCacheTiles);
      current = next;
      config = resolved;
      if (
        ['minZoom', 'maxZoom', 'tileSize', 'maxTiles', 'fallbackMinZoom'].some(
          (key) => key in partial,
        )
      ) {
        reselect = true;
      }
      if (holdTimer !== undefined && config.holdUntilComplete === undefined) {
        clearTimeout(holdTimer);
        holdTimer = undefined;
      }
      entriesDirty = true;
      context?.invalidate();
    },
    setSource(next: RasterTileSource): RasterTileSource {
      if (destroyed) throw new Error('raster controller is destroyed');
      validateSource(next);
      if (next === source) return source;
      const previous = source;
      source = next;
      reload();
      return previous;
    },
    snapshot(): RasterControllerSnapshot {
      const values = [...records.values()];
      return {
        requested,
        attempts,
        retried,
        selected: selection.tiles.length,
        fallbacks,
        loading: values.filter((record) => record.status === 'loading').length,
        ready: values.filter((record) => record.status === 'ready').length,
        missing: values.filter((record) => record.status === 'missing').length,
        failed,
        aborted,
        evicted,
        commits,
        held,
        holdTimeouts,
        heightReloads,
      };
    },
    destroy(): void {
      if (destroyed) return;
      if (holdTimer !== undefined) clearTimeout(holdTimer);
      destroyed = true;
      for (const record of records.values()) release(record);
      records.clear();
      selection = EMPTY_SELECTION;
      source.destroy?.();
      context = null;
    },
  };
}
