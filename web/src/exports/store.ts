import { useCallback, useSyncExternalStore } from "react";
import type {
  AirportsFile,
  DominoFile,
  ModelFile,
  NationalFile,
  PaddingFile,
  RouteFile,
  RouteIndex,
  SiteFile,
} from "./types";

export type Loadable<T> =
  | { status: "idle" | "loading"; data?: undefined }
  | { status: "ready"; data: T }
  | { status: "error"; message: string; data?: undefined };

interface Files {
  "site.json": SiteFile;
  "airports.json": AirportsFile;
  "national_rankings.json": NationalFile;
  "domino_chains.json": DominoFile;
  "padding_trends.json": PaddingFile;
  "model_eval.json": ModelFile;
  "route_index.json": RouteIndex;
  [route: `routes/${string}.json`]: RouteFile;
}
export type FileName = keyof Files & string;

const IDLE: Loadable<never> = { status: "idle" };
const LOADING: Loadable<never> = { status: "loading" };
const cache = new Map<string, Loadable<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();
const listeners = new Set<() => void>();

function set(name: string, value: Loadable<unknown>) {
  cache.set(name, value);
  listeners.forEach((listener) => listener());
}

async function getJson(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`The server answered ${response.status} for ${url}.`);
  // A static host can answer a missing file with its HTML page.
  if (!response.headers.get("content-type")?.includes("json")) {
    throw new Error(`${url} is missing. Run "npm run sync-data" and build again.`);
  }
  return response.json();
}

/** Loads a file once. Simultaneous callers share one request; a failure can be retried. */
export function load<Name extends FileName>(name: Name): Promise<Files[Name]> {
  const running = inFlight.get(name);
  if (running) return running as Promise<Files[Name]>;
  set(name, LOADING);
  const base = `${import.meta.env.BASE_URL}data/`;
  const request = (
    name === "site.json"
      ? getJson(`${base}site.json`, { cache: "no-cache" })
      : load("site.json").then((site) => {
          const hash = site.files[name];
          if (!hash) throw new Error(`There is no data file called ${name}.`);
          return getJson(`${base}${name}?v=${hash}`);
        })
  ).then(
    (data) => {
      set(name, { status: "ready", data });
      return data;
    },
    (error: unknown) => {
      inFlight.delete(name);
      set(name, { status: "error", message: error instanceof Error ? error.message : String(error) });
      throw error;
    },
  );
  inFlight.set(name, request);
  return request as Promise<Files[Name]>;
}

/** Subscribes to a file and starts loading it on first use. Pass null to load nothing. */
export function useFile<Name extends FileName>(name: Name | null): Loadable<Files[Name]> {
  const subscribe = useCallback(
    (listener: () => void) => {
      listeners.add(listener);
      if (name && !cache.has(name)) load(name).catch(() => undefined); // the error is in the cache
      return () => listeners.delete(listener);
    },
    [name],
  );
  return useSyncExternalStore(
    subscribe,
    () => (name ? (cache.get(name) ?? IDLE) : IDLE) as Loadable<Files[Name]>,
  );
}

export function retry(name: FileName) {
  load(name).catch(() => undefined);
}
