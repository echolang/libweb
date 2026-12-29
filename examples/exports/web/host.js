// A JS module the Echo side imports through #[web::import: "./web/host.js"].
export const shout = (s) => s.toUpperCase() + '!';
export const twice = (n) => n * 2;
export const isEven = (n) => n % 2 === 0;
export const config = () => ({ theme: 'dark', size: 3 });
export const log = (msg) => { (globalThis.hostLog ??= []).push(msg); };
export const parse = (json) => JSON.parse(json);
