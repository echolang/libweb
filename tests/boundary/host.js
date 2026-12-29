// what the Echo side imports; a test swaps the hooks
export const hooks = { onStart: null, seen: undefined };
export const boom = () => { throw new Error('host threw'); };
export const tryBoom = () => { throw new Error('host threw'); };
export const put = (n, big) => { hooks.seen = [n, big]; };
export const pad = (text, len) => text.padEnd(len, '.');
export const started = () => hooks.onStart?.();
