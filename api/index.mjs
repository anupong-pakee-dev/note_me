// Vercel's entry point: every /api/* request comes here (see vercel.json).
// server/dist is made by the build command before this file is bundled.
export { default } from '../server/dist/server/src/vercel.js';
