// libweb runtime types. Generated modules re-export the error classes.

/** The version of the contract between this runtime and generated code. */
export const ABI: number;

/**
 * An Echo `die`, failed assert, runtime check, wasm trap, or a JS exception no
 * Echo code took. The instance is dead after it and every later call throws
 * the same panic. `cause` is the original error of the last two.
 */
export class EchoPanic extends Error {
  readonly code: number;
}

/** A typed failure: the `E` of a `result<T, E>` or `status<E>`, decoded. */
export class EchoError<E = unknown> extends Error {
  readonly value: E;
}

export interface Runtime {
  readonly exports: WebAssembly.Exports & Record<string, any>;
  readonly heap: unknown[];
  /** The panic that killed the instance, or null while it is alive. */
  readonly dead: EchoPanic | null;
  /** JS heap slots held beyond the fixed ones; a leak check. */
  live(): number;
  guard<T>(run: () => T): T;
}

export interface LoadOptions {
  /** More import modules, next to "js" and the wasi shim. */
  imports?: WebAssembly.Imports | ((runtime: Runtime) => WebAssembly.Imports);
  /** Called with the runtime before any Echo code runs. */
  ready?: (runtime: Runtime) => void;
  /** The export to call after `_initialize`, if it exists. Default "start". */
  start?: string | null;
}

export function load(
  source: string | URL | Request | Response | BufferSource | WebAssembly.Module,
  options?: LoadOptions,
): Promise<Runtime>;

export function createRuntime(): Runtime;
