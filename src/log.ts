const verbose = process.env.DEBUG === '1' || process.argv.includes('--verbose');

export const log = {
  info: (msg: string) => console.error(`[info] ${msg}`),
  warn: (msg: string) => console.error(`[warn] ${msg}`),
  error: (msg: string) => console.error(`[error] ${msg}`),
  debug: (msg: string) => { if (verbose) console.error(`[debug] ${msg}`); },
};
